import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../server/store.js';
import { ScanQueue } from '../server/queue.js';
import type { PageAuditor } from '../server/scanner.js';
import { DEFAULT_CONFIG, type AuditOutcome, type Inventory, type PageCheck } from '../shared/types.js';

const versions = { browser: 'retry-fixture', playwright: 'retry-fixture', axe: 'retry-fixture' };
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 6500;
  while (!predicate()) { if (Date.now() > deadline) throw new Error('Queue fixture timed out'); await delay(10); }
}
function fixture(maxRetries: number) {
  const directory = mkdtempSync(path.join(tmpdir(), 'atlas-retry-'));
  const store = new Store(directory);
  const inventory: Inventory = { id: 'inventory', source: 'retry fixture', sourceType: 'upload', createdAt: new Date().toISOString(),
    urls: ['https://example.com/one'], urlCount: 1, duplicatesCount: 0, rejected: [], sitemaps: [], warnings: [] };
  store.saveInventory(inventory);
  const scan = store.createScan(inventory, 'Retry fixture', { ...structuredClone(DEFAULT_CONFIG),speedMode:'manual' as const, minIntervalMs: 80, concurrency: 2, maxRetries });
  const starts: number[] = []; let limitedAt = 0;
  const fake = { metadata: async () => versions, close: async () => {},
    audit: async (_check: PageCheck): Promise<AuditOutcome> => {
      starts.push(Date.now());
      if (starts.length === 1) {
        // The second task is already waiting for its 80 ms origin slot when this 429 arrives.
        await delay(20); limitedAt = Date.now();
        return { status: 'failed', httpStatus: 429, retryAfterMs: 3000, transient: true, error: 'Rate limited', findings: [], warnings: [], durationMs: 20 };
      }
      return { status: 'completed', findings: [], warnings: [], durationMs: 0 };
    }
  };
  const queue = new ScanQueue(store, fake as unknown as PageAuditor); queue.boot();
  return { store, scan, queue, starts, limitedAt: () => limitedAt, fake,
    cleanup: async () => { await queue.close(); store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('Retry-After postpones tasks already sleeping for the same origin and preserves retries', async () => {
  const f = fixture(1);
  try {
    await f.queue.start(f.scan.id);
    await until(() => f.store.getScan(f.scan.id)?.status === 'completed');
    assert.equal(f.starts.length, 3);
    assert(f.starts[1] - f.limitedAt() >= 2950, `A waiting task started ${f.starts[1] - f.limitedAt()} ms after the 429.`);
    assert(f.starts[2] - f.starts[1] >= 65, 'Tasks waking from a shared cooldown must still respect the normal origin interval.');
    assert.equal(f.store.getScan(f.scan.id)?.counts.completed, 2);
  } finally { await f.cleanup(); }
});

test('Retry-After still protects the origin after the limited check exhausts its retries', async () => {
  const f = fixture(0);
  try {
    await f.queue.start(f.scan.id);
    await until(() => f.store.getScan(f.scan.id)?.status === 'completed');
    assert.equal(f.starts.length, 2);
    assert(f.starts[1] - f.limitedAt() >= 2950);
    assert.equal(f.store.getScan(f.scan.id)?.counts.failed, 1);
    assert.equal(f.store.getScan(f.scan.id)?.counts.completed, 1);
  } finally { await f.cleanup(); }
});

test('cancelling a scan while browser metadata starts cannot resurrect it', async () => {
  const f = fixture(0);
  let ready: () => void = () => {};
  f.fake.metadata = () => new Promise(resolve => { ready = () => resolve(versions); });
  try {
    const starting = f.queue.start(f.scan.id);
    f.queue.cancel(f.scan.id); ready();
    await assert.rejects(starting, /cancelled|no longer start/i);
    assert.equal(f.store.getScan(f.scan.id)?.status, 'cancelled');
    assert.equal(f.starts.length, 0);
  } finally { await f.cleanup(); }
});

test('automatic pacing still honors Retry-After before starting another same-origin check',async()=>{
  const f=fixture(0);
  try{
    f.queue.setSpeedMode(f.scan.id,'auto');await f.queue.start(f.scan.id);
    await until(()=>f.store.getScanState(f.scan.id)?.status==='completed');
    assert.equal(f.starts.length,2);
    assert(f.starts[1]-f.limitedAt()>=2950,'Auto pacing must not bypass the server cooldown.');
    assert.equal(f.store.getScan(f.scan.id)!.counts.failed,1);
    assert.equal(f.store.getScan(f.scan.id)!.counts.completed,1);
  }finally{await f.cleanup();}
});
