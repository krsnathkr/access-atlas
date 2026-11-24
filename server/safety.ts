import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';
import ipaddr from 'ipaddr.js';

const cache = new Map<string, { expires: number; addresses: LookupAddress[] }>();
export function isPublicAddress(address: string): boolean {
  try { return ipaddr.process(address.replace(/^\[|\]$/g, '')).range() === 'unicast'; }
  catch { return false; }
}
function parseSafeUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Enter a complete http:// or https:// URL.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS URLs can be scanned.');
  if (url.username || url.password) throw new Error('URLs containing usernames or passwords are not supported.');
  url.hash = '';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (process.env.ALLOW_LOCAL_TESTS === '1' && (host === 'localhost' || host === '127.0.0.1' || host === '::1')) return url;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || !host.includes('.') && !isIP(host)) {
    throw new Error('Private, local and internal network URLs are excluded.');
  }
  if (isIP(host) && !isPublicAddress(host)) throw new Error('Private or reserved IP addresses are excluded.');
  return url;
}
function validateAddresses(host: string, addresses: LookupAddress[]): void {
  const localFixture = process.env.ALLOW_LOCAL_TESTS === '1' && ['localhost', '127.0.0.1', '::1'].includes(host);
  if (addresses.some(({ address }) => !isPublicAddress(address) && !(localFixture && ['127.0.0.1', '::1'].includes(address)))) {
    throw new Error(`Private or reserved network destination excluded: ${host}.`);
  }
}
export type AddressResolver = (hostname: string) => Promise<LookupAddress[]>;
const resolveAddresses: AddressResolver = hostname => lookup(hostname, { all: true });

export class DestinationResolutionError extends Error {
  constructor(host: string, code: string, cause?: unknown) {
    super(`DNS lookup failed for ${host} (${code}).`, { cause });
  }
}

async function lookupAddresses(host: string, resolver: AddressResolver): Promise<LookupAddress[]> {
  let records: LookupAddress[];
  try {
    records = await resolver(host);
  } catch (error) {
    throw new DestinationResolutionError(host, (error as NodeJS.ErrnoException)?.code ?? 'lookup error', error);
  }
  if (!records.length) throw new DestinationResolutionError(host, 'no addresses');
  validateAddresses(host, records);
  return records;
}
/** Resolve once and pin the validated addresses into the actual connection lookup.
 * The optional resolver supports deterministic regression tests; normal callers use OS DNS.
 */
export async function resolveSafeDestination(value: string, resolver: AddressResolver = resolveAddresses): Promise<{ url: URL; lookup: LookupFunction }> {
  const url = parseSafeUrl(value);
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const records = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookupAddresses(host, resolver);
  const addresses = records.map(record => ({ address: record.address, family: record.family }));
  return { url, lookup: (_hostname, options, callback) => {
    if (options.all) callback(null, addresses.map(record => ({ ...record })));
    else {
      const first = addresses.find(record => !options.family || record.family === options.family) ?? addresses[0];
      callback(null, first.address, first.family);
    }
  } };
}
export async function assertSafeUrl(value: string): Promise<URL> {
  const url = parseSafeUrl(value);
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(host)) return url;
  let entry = cache.get(host);
  if (!entry || entry.expires < Date.now()) {
    entry = { addresses: await lookupAddresses(host, resolveAddresses), expires: Date.now() + 30_000 };
    cache.set(host, entry);
  }
  validateAddresses(host, entry.addresses);
  return url;
}
async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason ?? new Error('Request aborted.'));
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort); }
}

export async function safeFetch(value: string, init: RequestInit = {}, maxBytes = 52_428_800): Promise<{ response: Response; bytes: Buffer; finalUrl: string }> {
  const method = (init.method ?? 'GET').toUpperCase();
  if (!['GET', 'HEAD'].includes(method) || init.body != null) throw new Error('Sitemap downloads support GET or HEAD requests without a body.');
  const headers = new Headers(init.headers);
  if (!headers.has('user-agent')) headers.set('user-agent', 'AccessAtlas/1.0 (sitemap accessibility audit)');
  const timeout = AbortSignal.timeout(30_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  let next = value;
  for (let hops = 0; hops <= 8; hops++) {
    // This fresh resolution is also the lookup used by http.request; there is no second DNS lookup.
    const destination = await abortable(resolveSafeDestination(next), signal);
    const { url } = destination;
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      signal.throwIfAborted();
      const request = (url.protocol === 'https:' ? https : http).request(url, {
        method, headers: Object.fromEntries(headers), lookup: destination.lookup, signal, agent: false
      }, resolve);
      request.on('error', reject);
      request.end();
    });
    const status = incoming.statusCode ?? 502;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = incoming.headers.location;
      incoming.destroy();
      if (!location) throw new Error(`Redirect without a destination: ${url}`);
      next = new URL(location, url).href;
      continue;
    }
    if (status < 200 || status >= 300) { incoming.destroy(); throw new Error(`Could not load ${url}: HTTP ${status}.`); }
    if (Number(incoming.headers['content-length']) > maxBytes) { incoming.destroy(); throw new Error('Sitemap exceeds the 50 MB limit.'); }
    let stream: Readable = incoming;
    try {
      // Match browser/fetch content decoding while bounding the resulting uncompressed bytes.
      const encodings = String(method === 'HEAD' ? '' : incoming.headers['content-encoding'] ?? '').split(',').map(value => value.trim().toLowerCase()).filter(value => value && value !== 'identity').reverse();
      for (const encoding of encodings) {
        const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : undefined;
        if (!decoder) throw new Error(`Unsupported sitemap content encoding: ${encoding}.`);
        const source = stream;
        source.on('error', error => decoder.destroy(error));
        stream = source.pipe(decoder);
      }
      const abort = () => { incoming.destroy(); if (stream !== incoming) stream.destroy(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      const chunks: Buffer[] = []; let size = 0;
      try {
        signal.throwIfAborted();
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > maxBytes) throw new Error('Sitemap exceeds the 50 MB limit.');
          chunks.push(Buffer.from(chunk));
        }
        signal.throwIfAborted();
      } finally { signal.removeEventListener('abort', abort); }
      const bytes = Buffer.concat(chunks);
      const responseHeaders = new Headers();
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
      const response = new Response(method === 'HEAD' || [204, 205].includes(status) ? null : bytes, { status, statusText: incoming.statusMessage, headers: responseHeaders });
      Object.defineProperty(response, 'url', { value: url.href });
      return { response, bytes, finalUrl: url.href };
    } finally { if (stream !== incoming) stream.destroy(); incoming.destroy(); }
  }
  throw new Error('Too many redirects while loading sitemap.');
}
