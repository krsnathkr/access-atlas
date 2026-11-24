import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';
import { DEFAULT_CONFIG } from '../shared/types.js';
import type { AuditOutcome, FindingDraft, Inventory, PageCheck, ScanConfig } from '../shared/types.js';

const directories: string[] = [];
const stores: Store[] = [];
function makeStore(): Store {
  const directory = mkdtempSync(path.join(tmpdir(), 'access-atlas-store-'));
  directories.push(directory);
  const store = new Store(directory);
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function inventory(urls: string[], id = `inventory-${Math.random()}`): Inventory {
  return { id, source: 'https://www.example.edu/sitemap.xml', sourceType: 'url', createdAt: new Date().toISOString(), urls, urlCount: urls.length, duplicatesCount: 0, rejected: [], sitemaps: [], warnings: [] };
}
function config(devices: ScanConfig['devices'] = ['desktop']): ScanConfig {
  return { ...structuredClone(DEFAULT_CONFIG), devices };
}
function draft(ruleId: string, options: Partial<FindingDraft> = {}): FindingDraft {
  return {
    kind: 'violation', category: 'wcag', ruleId, impact: 'serious',
    description: `${ruleId} description`, help: `${ruleId} help`, helpUrl: `https://example.edu/help/${ruleId}`,
    tags: ['wcag2a'], wcag: ['1.1.1'], selector: 'main img', html: '<img src="photo.png">',
    failureSummary: 'Provide a text alternative.', frame: [], guidance: 'Review the image and add an appropriate alternative.',
    ...options
  };
}
function outcome(status: AuditOutcome['status'], findings: FindingDraft[] = [], more: Partial<AuditOutcome> = {}): AuditOutcome {
  return { status, findings, warnings: [], durationMs: 14, ...more };
}
function finish(store: Store, check: PageCheck, result: AuditOutcome): void { store.finishCheck(check, result); }

describe('Store persistence and reports data', () => {
  it('creates one task per URL and device, persists all statuses and findings, and groups by rule, kind, and category', () => {
    const store = makeStore();
    const urls = ['https://www.example.edu/a', 'https://www.example.edu/b', 'https://www.example.edu/c'];
    const inv = inventory(urls);
    store.saveInventory(inv);
    const scan = store.createScan(inv, 'Three page scan', config(['desktop', 'mobile']));
    assert.equal(scan.pageCount, 3);
    assert.equal(scan.checkCount, 6);
    const checks = store.checks(scan.id, { pageSize: 200 }).items;
    assert.equal(checks.length, 6);
    assert.deepEqual(new Set(checks.map(check => check.device)), new Set(['desktop', 'mobile']));
    for (const url of urls) assert.equal(checks.filter(check => check.url === url).length, 2);

    const at = (url: string, device: PageCheck['device']) => checks.find(check => check.url === url && check.device === device)!;
    const wcag = draft('image-alt');
    const practice = draft('link-name', { kind: 'review', category: 'best-practice', impact: 'moderate', wcag: [] });
    finish(store, at(urls[0]!, 'desktop'), outcome('completed', [wcag, practice], { title: 'Page A', httpStatus: 200, contentType: 'text/html' }));
    finish(store, at(urls[0]!, 'mobile'), outcome('completed', [wcag, practice], { title: 'Page A', httpStatus: 200, contentType: 'text/html' }));
    finish(store, at(urls[1]!, 'desktop'), outcome('skipped', [], { httpStatus: 200, contentType: 'application/pdf', error: 'Not an HTML page.' }));
    finish(store, at(urls[1]!, 'mobile'), outcome('failed', [], { httpStatus: 503, error: 'Service unavailable.' }));
    finish(store, at(urls[2]!, 'desktop'), outcome('partial', [wcag], { title: 'Page C', httpStatus: 200, contentType: 'text/html', warnings: ['Some frame content could not be checked.'] }));
    finish(store, at(urls[2]!, 'mobile'), outcome('completed', [], { title: 'Page C', httpStatus: 200, contentType: 'text/html' }));

    const saved = store.getScan(scan.id)!;
    assert.equal(saved.counts.completed, 3);
    assert.equal(saved.counts.partial, 1);
    assert.equal(saved.counts.skipped, 1);
    assert.equal(saved.counts.failed, 1);
    assert.equal(saved.counts.violations, 3);
    assert.equal(saved.counts.reviews, 2);
    assert.equal(saved.counts.affectedPages, 2);
    assert.equal(store.checks(scan.id, { status: 'skipped' }).items[0]!.contentType, 'application/pdf');
    assert.equal(store.checks(scan.id, { status: 'failed' }).items[0]!.httpStatus, 503);

    const groups = store.groups(scan.id);
    assert.equal(groups.length, 2);
    const violationGroup = groups.find(group => group.kind === 'violation')!;
    assert.equal(violationGroup.ruleId, 'image-alt');
    assert.equal(violationGroup.category, 'wcag');
    assert.equal(violationGroup.occurrences, 3);
    assert.equal(violationGroup.pageCount, 2);
    assert.deepEqual(store.findingPages(scan.id, violationGroup.id, { pageSize: 1 }), {
      items: [{ url: urls[0], title: 'Page A', devices: { desktop: 1, mobile: 1 }, occurrences: 2 }],
      total: 2, page: 1, pageSize: 1
    });
    assert.deepEqual(store.findingPages(scan.id, violationGroup.id, { pageSize: 1, page: 2 }).items, [
      { url: urls[2], title: 'Page C', devices: { desktop: 1 }, occurrences: 1 }
    ]);
    assert.equal(store.findingPages(scan.id, violationGroup.id, { search: '/c', impact: 'serious' }).total, 1);
    assert.equal(store.findingPages(scan.id, violationGroup.id, { kind: 'review' }).total, 0);
    assert.equal(store.findings(scan.id, { groupId: violationGroup.id, url: urls[0] }).total, 2);
    assert.equal(store.findings(scan.id, { url: `${urls[0]}/other` }).total, 0);
    const reviewGroup = groups.find(group => group.kind === 'review')!;
    assert.equal(reviewGroup.category, 'best-practice');
    assert.equal(reviewGroup.occurrences, 2);
    assert.equal(store.findings(scan.id, { kind: 'review', category: 'best-practice' }).total, 2);
    assert.equal(store.findings(scan.id, { kind: 'violation', category: 'best-practice' }).total, 0);

    store.close();
    stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(directories[0]!);
    stores.push(reopened);
    assert.equal(reopened.getInventory(inv.id)?.urls.length, 3);
    assert.equal(reopened.getScan(scan.id)?.counts.violations, 3);
    assert.equal(reopened.findings(scan.id, { search: '/c' }).total, 1);
  });

  it('recovers interrupted scans by pausing, requeueing running work, and preserving completed work', () => {
    const store = makeStore();
    const inv = inventory(['https://www.example.edu/a', 'https://www.example.edu/b']);
    const scan = store.createScan(inv, undefined, config());
    store.setStatus(scan.id, 'running');
    const completed = store.claimNext(scan.id)!;
    finish(store, completed, outcome('completed', [draft('image-alt')], { title: 'Saved result' }));
    const interrupted = store.claimNext(scan.id)!;
    assert.equal(interrupted.status, 'running');
    assert.equal(interrupted.attempts, 1);

    store.close();
    stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(directories[0]!);
    stores.push(reopened);
    reopened.recover();
    assert.equal(reopened.getScan(scan.id)?.status, 'paused');
    const checks = reopened.checks(scan.id, { pageSize: 200 }).items;
    assert.equal(checks.filter(check => check.status === 'completed').length, 1);
    assert.equal(checks.filter(check => check.status === 'pending').length, 1);
    assert.equal(checks.filter(check => check.status === 'running').length, 0);
    assert.equal(checks.find(check => check.url === interrupted.url)?.attempts, 0);
    assert.equal(reopened.findingsForCheck(completed.id).length, 1);
  });

  it('marks unavailable, partial, or missing coverage as coverage-changed in comparisons', () => {
    const store = makeStore();
    const urls = Array.from({ length: 5 }, (_, i) => `https://www.example.edu/p${i + 1}`);
    const baseline = store.createScan(inventory(urls, 'baseline'), 'Baseline', config());
    const current = store.createScan(inventory(urls.slice(0, 4), 'current'), 'Current', config());
    const baseChecks = store.checks(baseline.id, { pageSize: 200 }).items;
    const currentChecks = store.checks(current.id, { pageSize: 200 }).items;
    // Pages 1–4 succeeded in both runs, but page 2 is only partial in the current run.
    for (const check of baseChecks) finish(store, check, outcome('completed', [draft(`rule-${new URL(check.url).pathname.slice(2)}`)]));
    const find = (list: PageCheck[], page: number) => list.find(check => check.url.endsWith(`/p${page}`))!;
    finish(store, find(currentChecks, 1), outcome('completed', [draft('rule-1'), draft('new-rule')]));
    finish(store, find(currentChecks, 2), outcome('partial', []));
    finish(store, find(currentChecks, 3), outcome('failed', []));
    finish(store, find(currentChecks, 4), outcome('completed', []));

    const comparison = store.compare(current.id, baseline.id);
    assert.equal(comparison.compatible, true);
    const entry = (ruleId: string) => comparison.entries.find(item => item.ruleId === ruleId)!;
    assert.equal(entry('rule-1').change, 'persistent');
    assert.equal(entry('new-rule').change, 'new');
    assert.equal(entry('rule-2').change, 'coverage-changed');
    assert.equal(entry('rule-3').change, 'coverage-changed');
    assert.equal(entry('rule-4').change, 'no-longer-detected');
    assert.equal(entry('rule-5').change, 'coverage-changed');
    assert.equal(comparison.totals.coverageChanged, 3);
    assert.equal(comparison.totals.noLongerDetected, 1);
  });

  it('shows differences as coverage-changed when scanner versions or settings differ', () => {
    const store = makeStore();
    const inv = inventory(['https://www.example.edu/a']);
    const oldConfig = config();
    oldConfig.versions = { browser: 'old browser', playwright: '1.0', axe: '4.0' };
    const newConfig = config();
    newConfig.versions = { browser: 'new browser', playwright: '1.0', axe: '4.0' };
    const before = store.createScan(inv, 'Old', oldConfig);
    const after = store.createScan(inv, 'New', newConfig);
    finish(store, store.checks(before.id).items[0]!, outcome('completed', [draft('image-alt')]));
    finish(store, store.checks(after.id).items[0]!, outcome('completed', []));
    const comparison = store.compare(after.id, before.id);
    assert.equal(comparison.compatible, false);
    assert.match(comparison.reason ?? '', /settings differ/i);
    assert.equal(comparison.entries[0]!.change, 'coverage-changed');
  });

});

it('automatic and manual scheduling remain comparable with legacy settings',()=>{
  const store=makeStore();const inv=inventory(['https://www.example.edu/a']);
  const old=config();delete old.speedMode;
  const baseline=store.createScan(inv,'Legacy',old);
  const automatic=store.createScan(inv,'Automatic',{...config(),speedMode:'auto',concurrency:12});
  assert.equal(store.compare(automatic.id,baseline.id).compatible,true);
});
