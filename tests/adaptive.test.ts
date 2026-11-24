import test from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveController, type SystemSample } from '../server/adaptive.js';
import type { AuditOutcome } from '../shared/types.js';

function fixture() {
  const system: SystemSample = { now: 0, cpuPercent: 25, memoryAvailableMb: 12000, memoryTotalMb: 16000, cpuCount: 16, eventLoopLagMs: 20 };
  const controller = new AdaptiveController(() => ({ ...system }));
  const success: AuditOutcome = { status: 'completed', warnings: [], findings: [], durationMs: 100 };
  const finish = (count = 16) => { for (let i = 0; i < count; i++) controller.observe(success); };
  const tick = (change: Partial<SystemSample> = {}) => { system.now += 5000; Object.assign(system, change); return controller.sample(4); };
  controller.sample(0);
  return { controller, system, success, finish, tick };
}

test('idle samples never ramp and successful work ramps only every five seconds', () => {
  const f = fixture();
  assert.equal(f.tick().workers, 4);
  f.finish();
  f.system.now += 1000;
  assert.equal(f.controller.sample(4).workers, 4);
  const status = f.tick();
  assert.equal(status.workers, 5);
  assert.equal(status.intervalMs, 800);
});

test('severe CPU pressure halves workers and recovery needs healthy completed work', () => {
  const f = fixture();
  assert.equal(f.tick({ cpuPercent: 98 }).workers, 2);
  assert.equal(f.tick({ cpuPercent: 25 }).workers, 2);
  f.finish();
  assert.equal(f.tick().workers, 3);
});

test('memory pressure and event loop delay reduce scheduling', () => {
  const f = fixture();
  f.finish();
  const low = f.tick({ memoryAvailableMb: 500 });
  assert.ok(low.workers <= 2);
  assert.match(low.reason, /memory/);
  const lagged = fixture();
  assert.equal(lagged.tick({ eventLoopLagMs: 200 }).workers, 3);
});

test('429, server errors, transient failures and resource crashes back off', () => {
  for (const change of [{ httpStatus: 429 }, { httpStatus: 503 }, { transient: true }, { error: 'browser closed due to resource exhaustion' }]) {
    const f = fixture();
    f.finish();
    f.controller.observe({ ...f.success, status: 'failed', ...change });
    const status = f.tick();
    assert.equal(status.workers, 3);
    assert.equal(status.intervalMs, 1500);
  }
});

test('ordinary inaccessible pages do not count as successful ramp evidence or transient pressure', () => {
  const f = fixture();
  f.controller.observe({ ...f.success, status: 'skipped', httpStatus: 404 });
  assert.equal(f.tick().workers, 4);
});

test('worker count and interval stay bounded during sustained healthy work', () => {
  const f = fixture();
  for (let i = 0; i < 40; i++) { f.finish(); f.tick(); }
  const status = f.controller.sample(2);
  assert.equal(status.workers, 16);
  assert.equal(status.intervalMs, 150);
  f.controller.reset();
  assert.equal(f.controller.sample(0).workers, 4);
  assert.equal(f.controller.sample(0).intervalMs, 1000);
  f.controller.close();
});

test('CPU count and memory headroom cap ramping', () => {
  const f = fixture();
  f.finish();
  assert.equal(f.tick({ cpuCount: 4 }).workers, 4);
  const g = fixture();
  g.finish();
  assert.equal(g.tick({ memoryAvailableMb: 1500 }).workers, 4);
});

test('partial audits with coverage warnings count as execution successes', () => {
  const f = fixture();
  for (let i = 0; i < 8; i++) f.controller.observe({ ...f.success, status: 'partial', warnings: ['Third-party frame unavailable'] });
  assert.equal(f.tick().workers, 5);
});

test('inactive status polling cannot ramp from previously completed work', () => {
  const f = fixture();
  f.finish(); f.system.now += 5000;
  assert.equal(f.controller.sample(0).workers, 4);
});

test('sustained throughput loss combined with slower audits backs off', () => {
  const f = fixture();
  f.finish();
  assert.equal(f.tick().workers, 5);
  for (let window = 0; window < 2; window++) {
    for (let i = 0; i < 5; i++) f.controller.observe({ ...f.success, durationMs: 250 });
    const status = f.tick();
    assert.equal(status.workers, window === 0 ? 5 : 4);
    if (window === 1) assert.match(status.reason, /throughput/);
  }
});

test('one worker at ten second spacing accumulates healthy evidence and recovers', () => {
  const f = fixture();
  for (let i = 0; i < 7; i++) f.tick({ cpuPercent: 98 });
  const slow = f.controller.sample(1);
  assert.equal(slow.workers, 1);
  assert.equal(slow.intervalMs, 10000);
  f.system.cpuPercent = 25;
  for (let i = 0; i < 4; i++) {
    if (i % 2 === 1) f.controller.observe(f.success);
    f.system.now += 5000;
    const status = f.controller.sample(1);
    assert.equal(status.workers, i < 3 ? 1 : 2);
    if (i === 3) assert.equal(status.intervalMs, 8000);
  }
});

test('consumed transient failure does not trigger repeating backoffs', () => {
  const f = fixture();
  f.controller.observe({ ...f.success, transient: true, status: 'failed' });
  assert.equal(f.tick().workers, 3);
  assert.equal(f.tick().workers, 3);
  assert.equal(f.tick().intervalMs, 1500);
});


test('reading system metrics stays fresh without consuming feedback evidence',()=>{
  const f=fixture();f.finish();f.system.now+=5000;
  f.system.cpuPercent=42;f.system.memoryAvailableMb=4321;
  assert.deepEqual(f.controller.metrics(),{cpuPercent:42,memoryAvailableMb:4321});
  assert.equal(f.controller.sample(4).workers,5,'Monitoring must leave successful-check evidence available for tuning');
  f.controller.close();
});
