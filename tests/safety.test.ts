import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { resolveSafeDestination, safeFetch } from '../server/safety.js';

const originalLocalFlag = process.env.ALLOW_LOCAL_TESTS;
const content = Buffer.from('<urlset><url><loc>https://example.com/one</loc></url></urlset>');
let baseUrl = '';
const server = http.createServer((request, response) => {
  if (request.url === '/redirect') { response.writeHead(302, { location: '/ok#fragment' }); response.end(); return; }
  if (request.url === '/unsafe') { response.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); response.end(); return; }
  if (request.url === '/loop') { response.writeHead(302, { location: '/loop' }); response.end(); return; }
  if (request.url === '/slow') return;
  if (request.url === '/large-declared') { response.writeHead(200, { 'content-length': '10000' }); response.write('x'); return; }
  if (request.url === '/large-chunked') { response.writeHead(200); response.write('x'.repeat(128)); return; }
  if (request.url === '/compressed-bomb') { response.writeHead(200, { 'content-encoding': 'gzip' }); response.end(gzipSync(Buffer.from('x'.repeat(4096)))); return; }
  if (request.url === '/compressed') { response.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/xml' }); response.end(gzipSync(content)); return; }
  response.writeHead(200, { 'content-type': 'application/xml', 'x-fixture': 'pinned-fetch' }); response.end(content);
});
before(async () => {
  process.env.ALLOW_LOCAL_TESTS = '1';
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (originalLocalFlag === undefined) delete process.env.ALLOW_LOCAL_TESTS; else process.env.ALLOW_LOCAL_TESTS = originalLocalFlag;
});

test('connection lookup stays pinned to the validated DNS answer even if later DNS changes', async () => {
  let resolutions = 0;
  const initial = [{ address: '93.184.216.34', family: 4 }];
  const destination = await resolveSafeDestination('https://public.example.test/sitemap.xml', async () => {
    resolutions++;
    return resolutions === 1 ? initial : [{ address: '127.0.0.1', family: 4 }];
  });
  initial[0].address = '127.0.0.1'; // A retained mutable resolver result must not mutate the connection's pin.
  const lookup = (all: boolean) => new Promise<string | LookupAddress[]>((resolve, reject) => {
    destination.lookup('public.example.test', { all } as LookupOptions, (error, addresses) => error ? reject(error) : resolve(addresses));
  });
  assert.equal(await lookup(false), '93.184.216.34');
  assert.deepEqual(await lookup(true), [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(resolutions, 1, 'The actual socket lookup must not perform a second DNS resolution.');
});

test('rejects any private address in a DNS answer rather than selecting only a public one', async () => {
  await assert.rejects(resolveSafeDestination('https://mixed.example.test/', async () => [
    { address: '93.184.216.34', family: 4 }, { address: '10.1.2.3', family: 4 }
  ]), /private|reserved/i);
});

test('fetches actual HTTP bytes, follows safe redirects, removes fragments, and decodes content encoding', async () => {
  const redirected = await safeFetch(baseUrl + '/redirect');
  assert.equal(redirected.finalUrl, baseUrl + '/ok');
  assert.equal(redirected.response.status, 200);
  assert.equal(redirected.response.headers.get('x-fixture'), 'pinned-fetch');
  assert.deepEqual(redirected.bytes, content);
  assert.deepEqual((await safeFetch(baseUrl + '/compressed')).bytes, content);
  assert.equal((await safeFetch(baseUrl + '/compressed', { method: 'HEAD' })).bytes.length, 0);
});

test('every redirect destination is validated and redirect loops are bounded', async () => {
  await assert.rejects(safeFetch(baseUrl + '/unsafe'), /private|reserved/i);
  await assert.rejects(safeFetch(baseUrl + '/loop'), /too many redirects/i);
});

test('bounds declared, chunked and decompressed response sizes and aborts slow requests', async () => {
  for (const route of ['/large-declared', '/large-chunked', '/compressed-bomb']) {
    await assert.rejects(safeFetch(baseUrl + route, {}, 64), /limit/i);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30);
  const started = Date.now();
  try { await assert.rejects(safeFetch(baseUrl + '/slow', { signal: controller.signal }), /abort/i); }
  finally { clearTimeout(timer); }
  assert(Date.now() - started < 2000);
});
