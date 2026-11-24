import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { AuditOutcome, SpeedStatus } from '../shared/types.js';

export interface SystemSample {
  now: number;
  cpuPercent: number;
  memoryAvailableMb: number;
  memoryTotalMb: number;
  cpuCount: number;
  eventLoopLagMs: number;
}
export type SystemSampler = () => SystemSample;

/** Samples whole-machine CPU deltas; the browser runs outside the Node process. */
function nativeSampler(): { sample: SystemSampler; close: () => void } {
  let previous = os.cpus();
  let cached: SystemSample | undefined;
  const recent: { cpuPercent: number; eventLoopLagMs: number }[] = [];
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  return {
    sample: () => {
      const now = Date.now();
      if (cached && now - cached.now < 1000) return cached;
      const current = os.cpus();
      let idle = 0, total = 0;
      current.forEach((cpu, index) => {
        const before = previous[index];
        if (!before) return;
        idle += cpu.times.idle - before.times.idle;
        total += Object.keys(cpu.times).reduce((sum, key) => sum + cpu.times[key as keyof typeof cpu.times] - before.times[key as keyof typeof before.times], 0);
      });
      previous = current;
      // Node reports usable process headroom, including reclaimable memory and OS limits.
      // Raw freemem alone understates usable RAM on systems with large filesystem caches.
      const processAvailable = typeof process.availableMemory === 'function' ? process.availableMemory() : os.freemem();
      const memory = Number.isFinite(processAvailable) && processAvailable > 0 ? processAvailable : os.freemem();
      // Batch audits save full raw results; occasional save bursts should not dominate tuning.
      const eventLoopLagMs = Number.isFinite(lag.mean) ? lag.mean / 1e6 : 0;
      lag.reset();
      recent.push({ cpuPercent: total > 0 ? 100 * (1 - idle / total) : 0, eventLoopLagMs });
      if (recent.length > 5) recent.shift();
      // Tune from sustained load, rather than a single browser launch or UI burst.
      const meanCpu = recent.reduce((sum, sample) => sum + sample.cpuPercent, 0) / recent.length;
      const meanLag = recent.reduce((sum, sample) => sum + sample.eventLoopLagMs, 0) / recent.length;
      cached = { now, cpuPercent: meanCpu,
        memoryAvailableMb: memory / 1048576, memoryTotalMb: os.totalmem() / 1048576,
        cpuCount: os.availableParallelism(), eventLoopLagMs: meanLag };
      return cached;
    },
    close: () => lag.disable()
  };
}

/** Conservative feedback control changes scheduling only, never audit coverage. */
export class AdaptiveController {
  private readonly sampler: SystemSampler;
  private readonly dispose: () => void;
  private workers = 4;
  private intervalMs = 1000;
  private lastDecision: number | undefined;
  private successes = 0;
  private evidenceStarted: number | undefined;
  private failures = 0;
  private throttled = false;
  private durationTotal = 0;
  private throughputBaseline?: { rate: number; duration: number };
  private regressionWindows = 0;
  private reason = 'Starting conservatively at four workers.';

  constructor(sampler?: SystemSampler) {
    const native = sampler ? undefined : nativeSampler();
    this.sampler = sampler ?? native!.sample;
    this.dispose = native?.close ?? (() => {});
  }
  /** Read current system load without advancing scheduling feedback. */
  metrics(): Pick<SpeedStatus, 'cpuPercent' | 'memoryAvailableMb'> {
    const system = this.sampler();
    return { cpuPercent: Math.round(system.cpuPercent * 10) / 10,
      memoryAvailableMb: Math.round(system.memoryAvailableMb) };
  }
  close(): void { this.dispose(); }
  reset(): void {
    this.workers = 4; this.intervalMs = 1000; this.lastDecision = undefined; this.evidenceStarted = undefined;
    this.successes = 0; this.failures = 0; this.throttled = false;
    this.durationTotal = 0; this.throughputBaseline = undefined; this.regressionWindows = 0;
    this.reason = 'Starting conservatively at four workers.';
  }
  observe(outcome: AuditOutcome): void {
    const resourceError = /out of memory|ENOMEM|resource|browser.*(?:closed|crash)|target.*closed/i.test(outcome.error ?? '');
    if (outcome.transient || outcome.httpStatus === 429 || (outcome.httpStatus ?? 0) >= 500 || resourceError) {
      this.failures++;
      this.throttled ||= outcome.httpStatus === 429;
    } else if ((outcome.status === 'completed' || outcome.status === 'partial') && (outcome.httpStatus ?? 200) < 400) {
      // Coverage warnings do not imply execution or server pressure.
      this.successes++; this.durationTotal += Math.max(0, outcome.durationMs);
    }
  }
  sample(active: number): SpeedStatus {
    const s = this.sampler();
    const reserve = Math.max(512, s.memoryTotalMb * 0.08);
    // Budget 384MB per additional browser worker above the system reserve.
    const memoryCap = Math.max(1, Math.floor((s.memoryAvailableMb - reserve) / 384) + Math.max(0, active));
    const cap = Math.max(1, Math.min(16, Math.max(1, s.cpuCount), memoryCap));
    if (this.lastDecision === undefined) {
      this.lastDecision = s.now;
      this.evidenceStarted = s.now;
      this.workers = Math.min(this.workers, cap);
    } else if (s.now - this.lastDecision >= 5000) {
      const previousWorkers = this.workers, previousInterval = this.intervalMs;
      let consumeEvidence = false;
      const rate = this.successes / (Math.max(1, s.now - (this.evidenceStarted ?? this.lastDecision)) / 1000);
      const duration = this.successes ? this.durationTotal / this.successes : 0;
      const enough = this.successes >= Math.max(2, this.workers);
      const regression = active > 0 && enough && this.throughputBaseline &&
        rate < this.throughputBaseline.rate * 0.75 && duration > this.throughputBaseline.duration * 1.5;
      this.regressionWindows = regression ? this.regressionWindows + 1 : 0;
      const saturation = this.regressionWindows >= 2;
      const lowMemory = s.memoryAvailableMb < reserve;
      const pressure = s.cpuPercent > 85 || lowMemory || s.eventLoopLagMs > 150;
      if (pressure || this.failures > 0 || saturation) {
        consumeEvidence = true;
        const severe = s.cpuPercent > 95 || s.memoryAvailableMb < reserve / 2 || s.eventLoopLagMs > 500;
        this.workers = Math.max(1, Math.min(cap, severe ? Math.floor(this.workers / 2) : this.workers - 1));
        this.intervalMs = Math.min(10000, Math.max(1000, Math.ceil(this.intervalMs * 1.5)));
        this.reason = lowMemory ? 'Slowing down: low available memory.' : s.cpuPercent > 85 ? 'Slowing down: high system CPU.' : s.eventLoopLagMs > 150 ? 'Slowing down: event loop delay.' : saturation ? 'Slowing down: sustained throughput loss and longer audits.' : this.throttled ? 'Slowing down: server rate limiting (HTTP 429).' : 'Slowing down: transient or resource failures.';
        this.throughputBaseline = undefined; this.regressionWindows = 0;
      } else if (!regression && active > 0 && s.cpuPercent < 70 && s.eventLoopLagMs < 80 && s.memoryAvailableMb >= reserve + 768 && this.successes >= Math.max(2, this.workers)) {
        if (!this.throughputBaseline || rate > this.throughputBaseline.rate) this.throughputBaseline = { rate, duration };
        this.workers = Math.min(cap, this.workers + 1);
        this.intervalMs = Math.max(150, Math.round(this.intervalMs * 0.8));
        this.reason = this.workers >= cap ? 'Healthy checks; worker resource limit reached.' : 'Healthy checks and resource headroom; increasing speed.';
      } else {
        this.workers = Math.min(this.workers, cap);
        this.reason = this.successes < Math.max(2, this.workers) ? 'Holding speed while collecting successful checks.' : 'Holding speed for resource headroom.';
      }
      this.lastDecision = s.now;
      // Slow scheduling may produce fewer than two checks in five seconds.
      // Retain healthy evidence across holds so even the slowest profile can recover.
      if (consumeEvidence || previousWorkers !== this.workers || previousInterval !== this.intervalMs) {
        this.successes = 0; this.durationTotal = 0; this.evidenceStarted = s.now;
      }
      this.failures = 0; this.throttled = false;
    }
    return { mode: 'auto', workers: this.workers, active, intervalMs: this.intervalMs,
      cpuPercent: Math.round(s.cpuPercent * 10) / 10, memoryAvailableMb: Math.round(s.memoryAvailableMb), reason: this.reason };
  }
}
