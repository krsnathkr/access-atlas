import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../server/store.js';
import { CURRENT_AUDIT_POLICY, DEFAULT_CONFIG, type Inventory, type PageCheck } from '../shared/types.js';

function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'atlas-recheck-'));
  const store = new Store(directory);
  const inventory: Inventory = { id: 'source', source: 'fixture', sourceType: 'upload', createdAt: new Date().toISOString(),
    urls: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'], urlCount: 3,
    duplicatesCount: 0, rejected: [], sitemaps: [], warnings: [] };
  store.saveInventory(inventory);
  const config = { ...structuredClone(DEFAULT_CONFIG), policyVersion: '1' };
  const scan = store.createScan(inventory, 'Original', config);
  const checks = [...store.iterateChecks(scan.id)];
  const at = (page: string, device: PageCheck['device']) => checks.find(check => check.url.endsWith(`/${page}`) && check.device === device)!;
  const close = () => { store.close(); rmSync(directory, { recursive: true, force: true }); };
  return { store, directory, inventory, config, scan, checks, at, close };
}

function snapshot(store: Store) {
  return ['inventories', 'scans', 'checks', 'findings'].map(table => store.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
}

test('exact rechecks preserve asymmetric URL/device selections, counts and saved settings', () => {
  const f = fixture();
  try {
    const selected = [f.at('a', 'desktop'), f.at('a', 'mobile'), f.at('b', 'mobile')];
    const result = f.store.createRecheck(f.scan.id, { checkIds: [...selected.map(check => check.id), selected[2].id], exactChecks: true });
    assert.equal(result.name, 'Original — recheck');
    assert.equal(result.status, 'draft');
    assert.equal(result.pageCount, 2);
    assert.equal(result.checkCount, 3);
    assert.equal(result.counts.pending, 3);
    assert.deepEqual(result.config, { ...f.config, policyVersion: CURRENT_AUDIT_POLICY });
    assert.deepEqual(f.store.getInventory(result.inventoryId)?.urls, [f.at('a', 'desktop').url, f.at('b', 'mobile').url]);
    const actual = [...f.store.iterateChecks(result.id)];
    assert.deepEqual(actual.map(({ url, device }) => ({ url, device })), selected.map(({ url, device }) => ({ url, device })));
    assert(actual.every(check => check.attempts === 0 && check.status === 'pending' && !f.checks.some(old => old.id === check.id)));
    // Rechecking a sparse scan without exact selection remains a URL-scoped action.
    const allPages = f.store.createRecheck(result.id);
    assert.equal(allPages.pageCount, 2);
    assert.equal(allPages.checkCount, 4);
  } finally { f.close(); }
});

test('default rechecks retain URL scope for table/folder selections and all source pages', () => {
  const f = fixture();
  try {
    const selected = f.store.createRecheck(f.scan.id, { checkIds: [f.at('b', 'mobile').id] });
    assert.equal(selected.pageCount, 1);
    assert.equal(selected.checkCount, 2);
    assert.deepEqual([...f.store.iterateChecks(selected.id)].map(check => check.device), ['desktop', 'mobile']);
    const full = f.store.createRecheck(f.scan.id);
    assert.equal(full.pageCount, 3);
    assert.equal(full.checkCount, 6);
    assert.deepEqual(f.store.getInventory(full.inventoryId)?.urls, f.inventory.urls);
  } finally { f.close(); }
});

test('HTTP 404 rechecks include every matching page and device from saved results', () => {
  const f = fixture();
  try {
    const urls = Array.from({ length: 203 }, (_, index) => `https://example.com/${index}`);
    const source = { ...f.inventory, id: '404-source', urls, urlCount: urls.length };
    f.store.saveInventory(source);
    const scan = f.store.createScan(source, 'Missing pages', f.config);
    const missing = [];
    for (const [index, check] of [...f.store.iterateChecks(scan.id)].entries()) {
      const notFound = check.device === (Math.floor(index / 2) % 2 ? 'mobile' : 'desktop');
      if (notFound) missing.push({ url: check.url, device: check.device });
      const httpStatus = notFound ? 404 : index % 3 === 0 ? 403 : 200;
      const status = httpStatus === 200 ? 'partial' : 'skipped';
      f.store.updateCheck({ ...check, status, httpStatus,
        warnings: status === 'partial' ? ['Resource request failed: image.png (HTTP 404)'] : [] });
    }
    f.store.setStatus(scan.id, 'completed');
    const before = [...f.store.iterateChecks(scan.id)];
    assert.equal(f.store.getScan(scan.id)?.http404CheckCount, 203);
    const recheck = f.store.createRecheck(scan.id, { httpStatus: 404 });
    assert.equal(recheck.name, 'Missing pages — HTTP 404 recheck');
    assert.equal(recheck.checkCount, 203);
    assert.equal(recheck.pageCount, 203);
    assert.equal(recheck.http404CheckCount, 0);
    assert.deepEqual(recheck.config, { ...f.config, policyVersion: CURRENT_AUDIT_POLICY });
    assert.deepEqual([...f.store.iterateChecks(recheck.id)].map(({ url, device }) => ({ url, device })), missing);
    assert.deepEqual([...f.store.iterateChecks(scan.id)], before);
  } finally { f.close(); }
});

test('invalid or empty HTTP 404 selections cannot create a recheck', () => {
  const f = fixture();
  try {
    const before = snapshot(f.store);
    assert.throws(() => f.store.createRecheck(f.scan.id, { httpStatus: 404 }), /Finish the scan/);
    assert.throws(() => f.store.createRecheck(f.scan.id, { httpStatus: '404' }), /Only HTTP 404/);
    assert.throws(() => f.store.createRecheck(f.scan.id, { httpStatus: 403 }), /Only HTTP 404/);
    assert.throws(() => f.store.createRecheck(f.scan.id, { httpStatus: 404, checkIds: [f.checks[0].id] }), /Choose either/);
    assert.deepEqual(snapshot(f.store), before);
    f.store.setStatus(f.scan.id, 'completed');
    const finished = snapshot(f.store);
    assert.throws(() => f.store.createRecheck(f.scan.id, { httpStatus: 404 }), /no HTTP 404/);
    assert.deepEqual(snapshot(f.store), finished);
  } finally { f.close(); }
});

test('failed exact rechecks cannot overwrite original partial findings or raw results', () => {
  const f = fixture();
  try {
    const original = f.at('a', 'mobile');
    f.store.finishCheck(original, { status: 'partial', warnings: ['Frame unavailable'], durationMs: 10, raw: { original: true }, findings: [{
      kind: 'violation', category: 'wcag', ruleId: 'image-alt', impact: 'serious', description: 'Image needs an alternative',
      help: 'Provide an alternative', helpUrl: 'https://example.com/help', tags: ['wcag2a'], wcag: ['1.1.1'], selector: 'img',
      html: '<img>', failureSummary: 'Missing text alternative', frame: [], guidance: 'Add alt text'
    }] });
    f.store.setStatus(f.scan.id, 'completed');
    const before = snapshot(f.store);
    const savedRaw = readFileSync(path.join(f.directory, f.store.getCheck(original.id)!.rawPath!));
    const replay = f.store.createRecheck(f.scan.id, { checkIds: [original.id], exactChecks: true });
    assert.equal(replay.checkCount, 1);
    f.store.finishCheck(f.store.claimNext(replay.id)!, { status: 'failed', findings: [], warnings: [], error: 'Timed out', durationMs: 1 });
    const after = snapshot(f.store);
    for (let table = 0; table < before.length; table++) {
      assert.deepEqual(after[table].filter(row => before[table].some(old => old.id === row.id)), before[table]);
    }
    assert.deepEqual(readFileSync(path.join(f.directory, f.store.getCheck(original.id)!.rawPath!)), savedRaw);
    assert.equal(f.store.findingsForCheck(original.id).length, 1);
    assert.equal(f.store.getScan(replay.id)?.counts.failed, 1);
  } finally { f.close(); }
});

test('invalid exact selections leave inventories, scans, checks and findings untouched', () => {
  const f = fixture();
  try {
    const other = f.store.createScan(f.inventory, 'Other');
    const otherId = f.store.checks(other.id).items[0].id;
    const before = snapshot(f.store);
    for (const options of [
      { exactChecks: true }, { checkIds: [], exactChecks: true }, { checkIds: 'bad', exactChecks: true },
      { checkIds: [f.at('a', 'desktop').id], exactChecks: 'true' },
      { checkIds: [f.at('a', 'desktop').id, otherId], exactChecks: true },
      { checkIds: ['missing'], exactChecks: true }, { checkIds: [42], exactChecks: true }
    ]) assert.throws(() => f.store.createRecheck(f.scan.id, options));
    assert.throws(() => f.store.createRecheck('missing', { checkIds: [f.at('a', 'desktop').id], exactChecks: true }), /Scan not found/);
    assert.deepEqual(snapshot(f.store), before);
  } finally { f.close(); }
});

test('a check insertion failure rolls back the new recheck inventory and scan', () => {
  const f = fixture();
  try {
    const before = snapshot(f.store);
    f.store.db.exec("CREATE TRIGGER reject_recheck BEFORE INSERT ON checks BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END");
    assert.throws(() => f.store.createRecheck(f.scan.id, { checkIds: [f.at('a', 'desktop').id], exactChecks: true }), /fixture write failed/);
    assert.deepEqual(snapshot(f.store), before);
  } finally { f.close(); }
});
