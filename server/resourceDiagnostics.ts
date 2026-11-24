import type { Request } from 'playwright';

type RequestDetails = Pick<Request, 'url' | 'method' | 'resourceType' | 'isNavigationRequest' | 'headers'>;

const spotifyPixelConfig = /^\/v1\/config\/[a-f0-9]{32}$/;
const snapPixelConfig = /^\/config\/edu\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.js$/;
const googleFramePolicyReport = /^\/csp\/frame-ancestors\/[a-f0-9]{32}$/;
const visitAnalyticsHosts = new Set(['d741.webanalytics.safetyhandler.com', 'd942.webanalytics.safetyhandler.com']);

/** Identifies confirmed telemetry by endpoint and the browser's request metadata. */
export function isTelemetryRequest(request: RequestDetails): boolean {
  if (request.isNavigationRequest()) return false;
  const url = URL.parse(request.url());
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return false;

  const method = request.method();
  const type = request.resourceType();
  if (url.hostname === 'pixels.spotify.com') {
    return method === 'GET' && type === 'fetch' && spotifyPixelConfig.test(url.pathname);
  }
  if (url.hostname === 'tr.snapchat.com') {
    return method === 'GET' && type === 'script' && snapPixelConfig.test(url.pathname);
  }
  if (visitAnalyticsHosts.has(url.hostname)) {
    return method === 'POST' && type === 'xhr' && url.pathname === '/siteanalytics/track7/visit';
  }
  // Chromium can label a CSP report as "other". The reporting content type identifies it.
  return url.hostname === 'csp.withgoogle.com' && googleFramePolicyReport.test(url.pathname)
    && method === 'POST' && (type === 'cspreport' || type === 'other')
    && request.headers()['content-type'] === 'application/csp-report';
}
