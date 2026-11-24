import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { importSitemap } from '../server/sitemap.js';
import { assertSafeUrl, isPublicAddress } from '../server/safety.js';
import { startFixtureServer, type FixtureServer } from './fixtures.js';

let fixture: FixtureServer;
const previousLocalFlag = process.env.ALLOW_LOCAL_TESTS;

before(async () => {
  process.env.ALLOW_LOCAL_TESTS = '1';
  fixture = await startFixtureServer();
});

after(async () => {
  await fixture?.close();
  if (previousLocalFlag === undefined) delete process.env.ALLOW_LOCAL_TESTS;
  else process.env.ALLOW_LOCAL_TESTS = previousLocalFlag;
});

describe('sitemap inventory import', () => {
  it('parses urlsets, removes fragments and exact duplicate documents, and preserves queries', async () => {
    const result = await importSitemap({ url: `${fixture.baseUrl}/maps/site.xml` });
    assert.equal(result.sourceType, 'url');
    assert.equal(result.source, `${fixture.baseUrl}/maps/site.xml`);
    assert.deepEqual(result.urls, [
      `${fixture.baseUrl}/pages/good`,
      `${fixture.baseUrl}/pages/bad?campaign=a&mode=full`
    ]);
    assert.equal(result.urlCount, 2);
    assert.equal(result.duplicatesCount, 2);
    assert.equal(result.rejected.length, 1);
    assert.match(result.rejected[0]!.reason, /private|address|network|unsafe/i);
  });

  it('follows sitemap indexes once, warning on repeats and cycles', async () => {
    const result = await importSitemap({ url: `${fixture.baseUrl}/maps/index.xml` });
    assert.deepEqual(result.urls, [`${fixture.baseUrl}/pages/good?from=child`]);
    assert.equal(result.urlCount, 1);
    assert.ok(result.sitemaps.includes(`${fixture.baseUrl}/maps/child.xml`));
    assert.ok(result.warnings.length >= 1);
  });

  it('accepts gzip sitemap downloads', async () => {
    const result = await importSitemap({ url: `${fixture.baseUrl}/maps/gzip.xml.gz` });
    assert.equal(result.urlCount, 2);
    assert.ok(result.urls.some(value => value.includes('campaign=a&mode=full')));
  });

  it('records upload source and filename for XML uploads', async () => {
    const xml = `<urlset><url><loc>https://www.example.edu/a?x=one&amp;y=two</loc></url></urlset>`;
    const result = await importSitemap({ xml, filename: 'campus sitemap.xml' });
    assert.equal(result.sourceType, 'upload');
    assert.equal(result.source, 'campus sitemap.xml');
    assert.deepEqual(result.urls, ['https://www.example.edu/a?x=one&y=two']);
    assert.equal(result.urlCount, 1);
  });

  it('fails the whole import for a broken child sitemap rather than returning a partial inventory', async () => {
    await assert.rejects(importSitemap({ url: `${fixture.baseUrl}/maps/broken.xml` }));
  });

  it('fails closed on malformed XML, DTDs, and external entities', async () => {
    await assert.rejects(importSitemap({ url: `${fixture.baseUrl}/maps/malformed.xml` }));
    await assert.rejects(importSitemap({ url: `${fixture.baseUrl}/maps/dtd.xml` }));
    await assert.rejects(importSitemap({
      xml: '<!DOCTYPE urlset [<!ENTITY x SYSTEM "file:///etc/passwd">]><urlset><url><loc>&x;</loc></url></urlset>',
      filename: 'hostile.xml'
    }));
  });

  it('rejects unsafe source URL schemes and credentials before fetching', async () => {
    await assert.rejects(importSitemap({ url: 'file:///etc/passwd' }));
    await assert.rejects(importSitemap({ url: 'https://user:secret@example.com/sitemap.xml' }));
  });

  it('rejects private or non-web destination addresses', async () => {
    assert.equal(isPublicAddress('127.0.0.1'), false);
    assert.equal(isPublicAddress('10.0.0.1'), false);
    assert.equal(isPublicAddress('::1'), false);
    assert.equal(isPublicAddress('169.254.169.254'), false);
    assert.equal(isPublicAddress('8.8.8.8'), true);
    const localFlag = process.env.ALLOW_LOCAL_TESTS;
    delete process.env.ALLOW_LOCAL_TESTS;
    try { await assert.rejects(assertSafeUrl('http://127.0.0.1/admin')); }
    finally { if (localFlag !== undefined) process.env.ALLOW_LOCAL_TESTS = localFlag; }
    await assert.rejects(assertSafeUrl('http://user:pass@example.com/'));
  });
});
