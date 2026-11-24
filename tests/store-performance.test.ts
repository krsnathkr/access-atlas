import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';
import { DEFAULT_CONFIG } from '../shared/types.js';
import type { AuditOutcome, FindingDraft, Inventory, PageCheck } from '../shared/types.js';

const directories: string[] = [];
const stores: Store[] = [];
function makeStore(): Store {
  const directory = mkdtempSync(path.join(tmpdir(), 'access-atlas-store-perf-'));
  directories.push(directory);
  const store = new Store(directory);
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function makeInventory(urls: string[], id: string): Inventory {
  return { id, source: 'https://www.example.edu/sitemap.xml', sourceType: 'url', createdAt: new Date().toISOString(), urls, urlCount: urls.length, duplicatesCount: 0, rejected: [], sitemaps: [], warnings: [] };
}
function finding(index: number, kind: FindingDraft['kind'], html: string): FindingDraft {
  return {
    kind, category: kind === 'violation' ? 'wcag' : 'best-practice', ruleId: `rule-${index % 40}`,
    impact: index % 3 ? 'serious' : 'moderate', description: `Synthetic issue ${index}`, help: 'Review this synthetic result.',
    helpUrl: 'https://www.example.edu/accessibility/help', tags: ['wcag2a'], wcag: ['1.1.1'], selector: `main .item-${index}`,
    html, failureSummary: 'Synthetic long-form diagnostic data for verifying that summary reads do not need finding JSON.',
    frame: [], guidance: 'Review the page content and determine the appropriate change.'
  };
}
function complete(store: Store, check: PageCheck, findings: FindingDraft[]): void {
  const outcome: AuditOutcome = { status: 'completed', title: 'Synthetic page', httpStatus: 200, contentType: 'text/html', findings, warnings: [], durationMs: 123 };
  store.finishCheck(check, outcome);
}
function recordsDigest(db: DatabaseSync): string {
  const hash = createHash('sha256');
  for (const table of ['inventories', 'scans', 'checks', 'findings', 'inspections']) {
    hash.update(table);
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()) hash.update(JSON.stringify(row));
  }
  return hash.digest('hex');
}

describe('Store performance schema and scan summaries', () => {
  it('adds performance indexes when opening an old database without changing stored records', () => {
    const store = makeStore();
    const inv = makeInventory(['https://www.example.edu/one', 'https://www.example.edu/two'], 'old-db-inventory');
    store.saveInventory(inv);
    const scan = store.createScan(inv, 'Legacy scan', { ...structuredClone(DEFAULT_CONFIG), devices: ['desktop'] });
    const checks = store.checks(scan.id, { pageSize: 20 }).items;
    complete(store, checks[0]!, [finding(1, 'violation', '<img src="legacy-photo.png">')]);
    const before = recordsDigest(store.db);
    store.close();
    stores.splice(stores.indexOf(store), 1);

    // Simulate a database created before the covering indexes were introduced.
    const oldDb = new DatabaseSync(path.join(directories.at(-1)!, 'atlas.sqlite'));
    oldDb.exec('DROP INDEX finding_kind_counts; DROP INDEX finding_page_counts; DROP INDEX scan_status;');
    oldDb.exec("CREATE TABLE review(scan_id TEXT NOT NULL,item_id TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(scan_id,item_id)); INSERT INTO review VALUES('legacy-scan','keyboard','{}');");
    oldDb.close();

    const upgraded = new Store(directories.at(-1)!);
    stores.push(upgraded);
    assert.equal(recordsDigest(upgraded.db), before, 'migration must preserve every inventory, scan, check, finding, and inspection row');
    const indexNames = new Set((upgraded.db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[]).map(row => row.name));
    assert.ok(indexNames.has('finding_kind_counts'));
    assert.ok(indexNames.has('finding_page_counts'));
    assert.ok(indexNames.has('scan_status'));
    assert.equal((upgraded.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='review'").get() as { name: string }|undefined),undefined,'legacy manual-review storage is removed when opening an existing database');
    assert.equal(upgraded.checks(scan.id, { pageSize: 20 }).total, 2);
    assert.equal(upgraded.findings(scan.id).total, 1);
  });

  it('computes correct summaries over thousands of large findings using covering indexes', () => {
    const store = makeStore();
    const urls = Array.from({ length: 12 }, (_, i) => `https://www.example.edu/page-${i + 1}`);
    const inv = makeInventory(urls, 'large-inventory');
    const scan = store.createScan(inv, 'Large synthetic summary', { ...structuredClone(DEFAULT_CONFIG), devices: ['desktop'] });
    const html = `<main>${'<section class="result"><h2>Sample heading</h2><img src="illustration.webp"><p>Representative persisted HTML payload.</p></section>'.repeat(16)}</main>`;
    for (const check of store.checks(scan.id, { pageSize: 50 }).items) {
      const findings = Array.from({ length: 250 }, (_, i) => finding(i, i < 200 ? 'violation' : 'review', html));
      complete(store, check, findings);
    }

    const summary = store.getScan(scan.id)!;
    assert.equal(summary.counts.completed, 12);
    assert.equal(summary.counts.violations, 2400);
    assert.equal(summary.counts.reviews, 600);
    assert.equal(summary.counts.affectedPages, 12);
    assert.equal(store.findings(scan.id, { pageSize: 1 }).total, 3000);

    const kindPlan = (store.db.prepare('EXPLAIN QUERY PLAN SELECT kind,COUNT(*) AS n FROM findings WHERE scan_id=? GROUP BY kind').all(scan.id) as { detail: string }[]).map(row => row.detail).join('\n');
    const urlPlan = (store.db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(DISTINCT url) AS n FROM findings WHERE scan_id=?').all(scan.id) as { detail: string }[]).map(row => row.detail).join('\n');
    assert.match(kindPlan, /COVERING INDEX finding_kind_counts/i, kindPlan);
    assert.match(urlPlan, /COVERING INDEX finding_page_counts/i, urlPlan);
    assert.doesNotMatch(kindPlan, /USE TEMP B-TREE/i, kindPlan);
    assert.doesNotMatch(urlPlan, /USE TEMP B-TREE/i, urlPlan);
  });

  it('keeps queue status lookups lightweight and accurate', () => {
    const store = makeStore();
    const inv = makeInventory(['https://www.example.edu/one', 'https://www.example.edu/two'], 'queue-state-inventory');
    const running = store.createScan(inv, 'Running scan', { ...structuredClone(DEFAULT_CONFIG), devices: ['desktop'] });
    const other = store.createScan(makeInventory(['https://www.example.edu/three'], 'other-inventory'), 'Draft scan', { ...structuredClone(DEFAULT_CONFIG), devices: ['desktop'] });
    store.setStatus(running.id, 'running');
    assert.equal(store.getScanState(running.id)?.status, 'running');
    assert.deepEqual(store.getRunningScan()?.id, running.id);
    assert.deepEqual(store.runningScanIds(), [running.id]);
    assert.equal(store.hasUnfinishedChecks(running.id), true);
    assert.equal(store.hasUnfinishedChecks(other.id), true);
    assert.ok(store.getScanState(running.id)?.config);
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(directories.at(-1)!);
    stores.push(reopened);
    reopened.setStatus(running.id, 'completed');
    for (const check of reopened.checks(running.id, { pageSize: 20 }).items) {
      check.status = 'completed';
      reopened.updateCheck(check);
    }
    assert.equal(reopened.hasUnfinishedChecks(running.id), false);
    assert.equal(reopened.getRunningScan(), undefined);
  });
});
