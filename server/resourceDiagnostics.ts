import type { Request } from 'playwright';

type RequestDetails = Pick<Request, 'url' | 'method' | 'resourceType' | 'isNavigationRequest' | 'headers'>;

const spotifyPixelConfig = /^\/v1\/config\/[a-f0-9]{32}$/;
const snapPixelConfig = /^\/config\/edu\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.js$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const googleFramePolicyReport = /^\/csp\/frame-ancestors\/[a-f0-9]{32}$/;
const rokuEventConfig = /^\/ust\/ust_[A-Za-z0-9]{12}\.config\.json$/;
const pixelScripts = new Map([
  ['analytics.tiktok.com', '/i18n/pixel/events.js'],
  ['connect.facebook.net', '/en_US/fbevents.js'],
]);
const visitAnalyticsHosts = new Set(['d741.webanalytics.safetyhandler.com', 'd942.webanalytics.safetyhandler.com']);

export function isSnapchatCookieMatchRequest(request: RequestDetails, includePartnerMatch = false): boolean {
  if (!request.isNavigationRequest() || request.method() !== 'GET' || request.resourceType() !== 'document') return false;
  const url = URL.parse(request.url());
  if (!url || url.origin !== 'https://tr.snapchat.com' || url.username || url.password) return false;

  const params = url.searchParams;
  if (url.pathname === '/cm/p') {
    return includePartnerMatch && params.size === 3
      && /^\d{13}$/.test(params.get('rand') ?? '')
      && /^\d{3}$/.test(params.get('pnid') ?? '')
      && uuid.test(params.get('pcid') ?? '');
  }
  if (!['u_scsid', 'u_sclid'].every(key => uuid.test(params.get(key) ?? ''))) return false;
  if (url.pathname === '/cm/i') return params.size === 3 && uuid.test(params.get('pid') ?? '');

  return includePartnerMatch && url.pathname === '/cm/s' && params.size === 5
    && /^[a-f0-9]{8}$/i.test(params.get('bt') ?? '')
    && /^\d{3}$/.test(params.get('pnid') ?? '')
    && /^\d{13}$/.test(params.get('cb') ?? '');
}

/** Identifies confirmed telemetry by endpoint and the browser's request metadata. */
export function isTelemetryRequest(request: RequestDetails, includeAdditionalTelemetry = false): boolean {
  if (request.isNavigationRequest()) return false;
  const url = URL.parse(request.url());
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return false;

  const method = request.method();
  const type = request.resourceType();
  if (url.hostname === 'pixels.spotify.com') {
    return method === 'GET' && type === 'fetch' && spotifyPixelConfig.test(url.pathname);
  }
  if (url.hostname === 'tr.snapchat.com' && method === 'GET') {
    if (type === 'script') return snapPixelConfig.test(url.pathname);
    // Snap sends PAGE_VIEW events as tracking images, separate from rendered page assets.
    if (includeAdditionalTelemetry && type === 'image' && url.pathname === '/p') {
      const events = url.searchParams.getAll('ev');
      const pixelIds = url.searchParams.getAll('pid');
      return events.length === 1 && events[0] === 'PAGE_VIEW' && pixelIds.length === 1 && uuid.test(pixelIds[0]);
    }
    return false;
  }
  if (includeAdditionalTelemetry && url.hostname === 'analytics.google.com' && url.pathname === '/g/collect'
    && method === 'POST' && type === 'fetch') {
    const versions = url.searchParams.getAll('v');
    const measurementIds = url.searchParams.getAll('tid');
    const events = url.searchParams.getAll('en');
    return versions.length === 1 && versions[0] === '2'
      && measurementIds.length === 1 && /^G-[A-Z0-9]+$/.test(measurementIds[0])
      && events.length === 1 && events[0] === 'page_view';
  }
  if (includeAdditionalTelemetry) {
    if (method === 'GET' && type === 'script' && pixelScripts.get(url.hostname) === url.pathname) return true;
    // Roku's collector and the event configuration used by its tracking SDK.
    if (url.hostname === 'tags.w55c.net') {
      return method === 'POST' && type === 'xhr' && url.pathname === '/ust' && !url.search;
    }
    if (url.hostname === 'cdn.ravm.tv') {
      return method === 'GET' && type === 'xhr' && rokuEventConfig.test(url.pathname) && !url.search;
    }
  }
  if (visitAnalyticsHosts.has(url.hostname)) {
    return method === 'POST' && type === 'xhr' && url.pathname === '/siteanalytics/track7/visit';
  }
  // Chromium can label a CSP report as "other". The reporting content type identifies it.
  return url.hostname === 'csp.withgoogle.com' && googleFramePolicyReport.test(url.pathname)
    && method === 'POST' && (type === 'cspreport' || type === 'other')
    && request.headers()['content-type'] === 'application/csp-report';
}
