import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../server/store.js';
import { ScanQueue } from '../server/queue.js';
import type { PageAuditor } from '../server/scanner.js';
import { DEFAULT_CONFIG, type AuditOutcome, type Inventory } from '../shared/types.js';

const versions = { browser: 'queue-perf-fixture', playwright: 'fixture', axe: 'fixture' };
class ControlledAuditor {
  calls = 0;
  pending = new Set<() => void>();
  async metadata() { return versions; }
  async close() {}
  async audit(_check: unknown, _config: unknown, signal: AbortSignal): Promise<AuditOutcome> {
    this.calls++;
    return new Promise((resolve, reject) => {
      const finish = () => {
        this.pending.delete(finish); signal.removeEventListener('abort', abort);
        resolve({ status: 'completed', findings: [], warnings: [], durationMs: 1 });
      };
      const abort = () => { this.pending.delete(finish); reject(new Error('Audit cancelled')); };
      this.pending.add(finish);
      if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    });
  }
}
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 2500;
  while (!predicate()) { if (Date.now() > deadline) throw new Error('Queue fixture timed out'); await delay(1); }
}
function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'atlas-queue-perf-'));
  const store = new Store(directory);
  const inventory: Inventory = { id: 'inventory', source: 'performance fixture', sourceType: 'upload', createdAt: new Date().toISOString(),
    urls: Array.from({ length: 4 }, (_, i) => `https://example.com/${i}`), urlCount: 4, duplicatesCount: 0, rejected: [], sitemaps: [], warnings: [] };
  store.saveInventory(inventory);
  const scan = store.createScan(inventory, 'Queue performance', { ...structuredClone(DEFAULT_CONFIG),speedMode:'manual' as const, concurrency: 2, minIntervalMs: 0 });
  const auditor = new ControlledAuditor();
  const queue = new ScanQueue(store, auditor as unknown as PageAuditor); queue.boot();
  const counts = { getScan: 0, listScans: 0 };
  const getScan = store.getScan.bind(store), listScans = store.listScans.bind(store);
  store.getScan = id => { counts.getScan++; return getScan(id); };
  store.listScans = () => { counts.listScans++; return listScans(); };
  const tick = () => (queue as unknown as { tick(): void }).tick();
  const reset = () => { counts.getScan = 0; counts.listScans = 0; };
  return { store, scan, auditor, queue, counts, tick, reset, async cleanup() {
    await queue.close(); store.close(); rmSync(directory, { recursive: true, force: true });
  } };
}

test('busy ticks and completed tasks never enumerate scan summaries or aggregate findings', async () => {
  const f = fixture();
  try {
    await f.queue.start(f.scan.id);
    assert.equal(f.auditor.calls, 2);
    f.reset();
    for (let i = 0; i < 100; i++) f.tick();
    assert.deepEqual(f.counts, { getScan: 0, listScans: 0 }, 'Busy timer ticks must use lightweight state only.');
    f.auditor.pending.values().next().value!();
    await until(() => f.auditor.calls === 3);
    assert.deepEqual(f.counts, { getScan: 0, listScans: 0 }, 'Saving a page and dispatching its replacement must not calculate finding summaries.');
    while (f.store.getScanState(f.scan.id)?.status !== 'completed') {
      for (const finish of [...f.auditor.pending]) finish();
      await delay(1);
    }
    assert.equal(f.auditor.calls, 8, 'All URL/device checks still execute.');
    assert.equal(f.counts.listScans, 0);
    assert(f.counts.getScan <= 1, 'Only the final public setStatus return may calculate a scan summary.');
    f.reset();
    for (let i = 0; i < 100; i++) f.tick();
    assert.deepEqual(f.counts, { getScan: 0, listScans: 0 }, 'Idle ticks must not calculate summaries of historical scans.');
  } finally { await f.cleanup(); }
});

test('start, pause, cancellation and shutdown use lightweight state outside public status returns', async () => {
  const f = fixture();
  try {
    await f.queue.start(f.scan.id);
    assert.equal(f.counts.listScans, 0);
    assert(f.counts.getScan <= 1, 'Starting may summarize only its public status mutation.');
    f.reset();
    f.queue.pause(f.scan.id);
    assert.equal(f.counts.listScans, 0);
    assert(f.counts.getScan <= 1);
    f.reset();
    await f.queue.start(f.scan.id);
    assert.equal(f.counts.listScans, 0);
    assert(f.counts.getScan <= 1);
    f.reset();
    f.queue.cancel(f.scan.id);
    await until(() => f.auditor.pending.size === 0);
    assert.equal(f.store.getScanState(f.scan.id)?.status, 'cancelled');
    assert.equal(f.counts.listScans, 0);
    assert(f.counts.getScan <= 1, 'Cancelling and processing aborted tasks may summarize only the public status mutation.');
    f.reset();
    await f.queue.close();
    assert.deepEqual(f.counts, { getScan: 0, listScans: 0 });
  } finally { await f.cleanup(); }
});
