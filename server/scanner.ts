import { chromium, type Browser, type BrowserContext, type Frame, type Request, type Response } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import type { CrossTreeSelector } from 'axe-core';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import type { AuditOutcome, FindingDraft, PageCheck, ScanConfig } from '../shared/types.js';
import { CURRENT_AUDIT_POLICY } from '../shared/types.js';
import { assertSafeUrl, DestinationResolutionError, resolveSafeDestination, type AddressResolver } from './safety.js';
import { captureFinding, type FindingPreviewCapture } from './findingPreview.js';
import { guidanceFor } from './guidance.js';
import { isSnapchatCookieMatchRequest, isTelemetryRequest } from './resourceDiagnostics.js';
import { auditEmbeddedSvgObject } from './embeddedSvg.js';

const require = createRequire(import.meta.url);
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const WCAG_TAGS = new Set(TAGS.filter(tag => tag !== 'best-practice'));
const TRANSIENT_BROWSER_ERROR = /timeout|ERR_(?:CONNECTION|NETWORK|NAME_NOT_RESOLVED|TIMED_OUT|INTERNET_DISCONNECTED|EMPTY_RESPONSE|TUNNEL_CONNECTION_FAILED)|browser has been closed|Target closed/i;
const HTML_CONTENT_TYPE = /^(text\/html|application\/xhtml\+xml)(?:;|$)/i;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const retryAfter = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) ? Math.max(0, Math.min(milliseconds, 24 * 60 * 60 * 1000)) : undefined;
};

function isBackgroundRequest(request: Request, reason: string, includeMetaLogger: boolean): boolean {
  if (request.resourceType() === 'ping') return true;
  const url = request.url();
  if (includeMetaLogger && /^https:\/\/connect\.facebook\.net\/\/log\/error(?:\?|$)/.test(url)
    && !request.isNavigationRequest()) return true;
  if (url === 'https://pixels.spotify.com/v1/ingest' && ['POST', 'OPTIONS'].includes(request.method())
    && !request.isNavigationRequest()) return true;
  // A retired Marin advertising tag redirects its script request to an HTML homepage.
  // Require the observed redirect and Chromium rejection before treating it as telemetry.
  return reason === 'net::ERR_BLOCKED_BY_ORB' && request.resourceType() === 'script'
    && url === 'https://www.marinsoftware.com/'
    && /^https:\/\/tag\.marinsm\.com\/serve\/[0-9a-f]+\.js$/i.test(request.redirectedFrom()?.url() ?? '');
}

async function isHiddenChildFrame(request: Request): Promise<boolean> {
  try {
    const frame = request.frame();
    if (!frame.parentFrame() || frame.isDetached()) return false;
    const element = await frame.frameElement();
    try {
      return await element.evaluate(node => node instanceof HTMLIFrameElement
        && node.getAttribute('aria-hidden') === 'true' && !node.checkVisibility({ visibilityProperty: true }));
    } finally {
      await element.dispose();
    }
  } catch {
    return false;
  }
}

const VIMEO_FRAME_EXCLUSION = 'data-access-atlas-vimeo-excluded';
const VIMEO_SKIP = 'Vimeo URL excluded by scan policy.';
const FRAME_READINESS_TIMEOUT = 2500;
const RECAPTCHA_FRAME = /^https:\/\/www\.google\.com\/recaptcha\/(?:api2|enterprise)\/(?:bframe(?:[?#]|$)|anchor\?(?:[^#]*&)?size=invisible(?:[&#]|$))/;
function isVimeoUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const target = new URL(url);
  const host = target.hostname.replace(/\.$/, '');
  return ['http:', 'https:', 'ws:', 'wss:'].includes(target.protocol)
    && ['vimeo.com', 'vimeocdn.com'].some(domain => host === domain || host.endsWith('.' + domain));
}

async function inspectFrame(frame: Frame, improvedCoverage: boolean, waitForReadiness: boolean, scanEmbeddedSvg: boolean, omittedVimeo?: Set<string>, vimeoNavigation?: string): Promise<{ gap?: string; background?: string; svgObject?: Frame }> {
  try {
    const element = await frame.frameElement();
    try {
      const { source, absoluteSource, hidden, requestedLazyFrame, isObject } = await element.evaluate((node, recover) => {
        if (!(node instanceof Element)) return { source: null, hidden: false, requestedLazyFrame: false };
        const source = node.getAttribute('src');
        const absoluteSource = source && !node.hasAttribute('srcdoc') && URL.canParse(source, node.baseURI)
          ? new URL(source, node.baseURI).href : '';
        const hidden = recover.improvedCoverage && !node.checkVisibility({ visibilityProperty: true });
        const requestedLazyFrame = recover.pending && recover.improvedCoverage && !hidden && node instanceof HTMLIFrameElement
          && node.loading === 'lazy' && !!source && source !== 'about:blank' && !node.hasAttribute('srcdoc');
        return { source, absoluteSource, hidden, requestedLazyFrame, isObject: node instanceof HTMLObjectElement };
      }, { improvedCoverage, pending: ['', 'about:blank'].includes(frame.url()) });

      const vimeo = vimeoNavigation || (absoluteSource && isVimeoUrl(absoluteSource) ? absoluteSource : undefined);
      if (omittedVimeo && vimeo) {
        omittedVimeo.add(vimeo.split(/[?#]/)[0]);
        await element.evaluate((node, attr) => { if (node instanceof Element) node.setAttribute(attr, ''); }, VIMEO_FRAME_EXCLUSION);
        return {};
      }
      if (improvedCoverage && hidden && source && /^https:\/\/tr\.snapchat\.com\/cm\/[ips](?:\?|$)/.test(source)) {
        return { background: 'Hidden Snapchat tracking frames are outside the rendered content coverage.' };
      }
      if (waitForReadiness && hidden && absoluteSource && RECAPTCHA_FRAME.test(absoluteSource)) {
        return { background: 'Hidden reCAPTCHA frames require a separate check of the form interaction.' };
      }
      if (requestedLazyFrame) {
        await element.evaluate(node => { if (node instanceof HTMLIFrameElement) node.loading = 'eager'; });
        await frame.waitForURL(url => url.href !== 'about:blank', { waitUntil: 'domcontentloaded', timeout: 1500 }).catch(() => {});
      }
      if (improvedCoverage && frame.isDetached()) return {};
      const readDocument = () => frame.evaluate(() => ({ state: document.readyState, body: !!document.body, url: location.href, contentType: document.contentType }));
      let ready = await readDocument();
      if (waitForReadiness && !hidden) {
        if (ready.url === 'about:blank' && absoluteSource && absoluteSource !== 'about:blank' && !requestedLazyFrame) {
          await frame.waitForURL(url => url.href !== 'about:blank', { waitUntil: 'domcontentloaded', timeout: FRAME_READINESS_TIMEOUT }).catch(() => {});
          ready = await readDocument();
        } else if (ready.state === 'loading') {
          await frame.waitForLoadState('domcontentloaded', { timeout: FRAME_READINESS_TIMEOUT }).catch(() => {});
          ready = await readDocument();
        }
      }
      if ((improvedCoverage ? ready.url : frame.url()) === 'about:blank' && source && source !== 'about:blank') {
        return { gap: `${source} (frame has not navigated, possibly lazy-loaded)` };
      }
      if (scanEmbeddedSvg && isObject && !hidden && ready.contentType === 'image/svg+xml' && ready.state === 'complete') {
        return { svgObject: frame };
      }
      if (!ready.body || ready.state === 'loading') return { gap: `${frame.url() || source || 'Unknown frame'} (not fully loaded)` };
      return {};
    } finally {
      await element.dispose();
    }
  } catch {
    if (improvedCoverage && frame.isDetached()) return {};
    return { gap: `${frame.url() || 'Unknown frame'} (document could not be inspected)` };
  }
}

/** Enforce public destinations even for redirects, workers and HTTPS tunnels.
 * Resolve once, validate every returned address, then connect to the validated IP.
 * This proxy does not decrypt TLS or modify normal page content.
 */
export async function createPublicProxy(omit?: (url: string) => boolean, resolver?: AddressResolver): Promise<{ server: string; blocked: Set<string>; dnsFailures: Set<string>; close(): Promise<void> }> {
  const sockets = new Set<Duplex>();
  const blocked = new Set<string>();
  const dnsFailures = new Set<string>();
  const track = (socket: Duplex) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); };
  const server = http.createServer(async (request, response) => {
    if (omit?.(request.url ?? '')) {
      response.writeHead(403).end();
      return;
    }
    try {
      const { url: target, lookup: pinnedLookup } = await resolveSafeDestination(request.url ?? '', resolver);
      if (target.protocol !== 'http:') throw new Error('HTTPS requires a CONNECT tunnel');
      const headers: http.OutgoingHttpHeaders = { ...request.headers, host: target.host };
      delete headers['proxy-authorization']; delete headers['proxy-connection'];
      const upstream = http.request({ hostname: target.hostname.replace(/^\[|\]$/g, ''), lookup: pinnedLookup, port: target.port || 80, path: target.pathname + target.search,
        method: request.method, headers, timeout: 30000 }, incoming => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers); incoming.pipe(response);
      });
      upstream.on('socket', track);
      upstream.on('timeout', () => upstream.destroy(new Error('Proxy connection timed out')));
      upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
      request.pipe(upstream);
      request.on('aborted', () => upstream.destroy());
    } catch (error) {
      if (error instanceof DestinationResolutionError) {
        dnsFailures.add(error.message);
        response.writeHead(502).end(error.message);
        return;
      }
      blocked.add(`${request.url}: ${message(error)}`);
      response.writeHead(403); response.end('Destination excluded by audit safety policy.');
    }
  });
  server.on('connect', async (request, client, head) => {
    track(client);
    if (omit?.(`https://${request.url}/`)) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    try {
      const { url: target, lookup: pinnedLookup } = await resolveSafeDestination(`https://${request.url}/`, resolver);
      const upstream = net.connect({ host: target.hostname.replace(/^\[|\]$/g, ''), lookup: pinnedLookup, autoSelectFamily: true, port: Number(target.port || 443) });
      track(upstream);
      upstream.setTimeout(90000, () => upstream.destroy());
      upstream.on('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(client); client.pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
      client.on('close', () => upstream.destroy());
    } catch (error) {
      if (error instanceof DestinationResolutionError) {
        dnsFailures.add(error.message);
        client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        return;
      }
      blocked.add(`${request.url}: ${message(error)}`);
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  server.on('connection', track);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); });
  const address = server.address() as net.AddressInfo;
  return { server: `http://127.0.0.1:${address.port}`, blocked, dnsFailures,
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

export class PageAuditor {
  private browser?: Browser;
  private launching?: Promise<Browser>;
  private contexts = new Set<BrowserContext>();
  constructor(private readonly resolveProxyHost?: AddressResolver) {}
  private async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (!this.launching) this.launching = chromium.launch({ headless: true,
      ...(process.env.CHROME_EXECUTABLE_PATH ? { executablePath: process.env.CHROME_EXECUTABLE_PATH } : {})
    }).then(browser => { this.browser = browser; return browser; }).finally(() => { this.launching = undefined; });
    return this.launching;
  }
  async metadata(): Promise<ScanConfig['versions']> {
    const browser = await this.getBrowser();
    return { browser: browser.version(), playwright: require('playwright/package.json').version,
      axe: require('axe-core/package.json').version };
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.contexts].map(context => context.close()));
    this.contexts.clear();
    const browser = this.browser ?? await this.launching?.catch(() => undefined);
    this.browser = undefined;
    await browser?.close();
  }
  private async protectedContext(browser: Browser, check: PageCheck, config: ScanConfig, networkProxy: Awaited<ReturnType<typeof createPublicProxy>>, blocked: Map<string, string>, omittedVimeo?: Set<string>): Promise<BrowserContext> {
      const context = await browser.newContext({ proxy: { server: networkProxy.server, bypass: '<-loopback>' }, viewport: config.viewports[check.device],
        isMobile: check.device === 'mobile', hasTouch: check.device === 'mobile', deviceScaleFactor: check.device === 'mobile' ? 3 : 1,
        ...(check.device === 'mobile' ? { userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + browser.version().split('.')[0] + '.0.0.0 Mobile Safari/537.36' } : {}),
        acceptDownloads: false, serviceWorkers: 'allow' });
      this.contexts.add(context);
      try {
      // Routing remains enabled throughout the audit, including HTTP redirects, frames and subresources.
      await context.route('**/*', async route => {
        const url = route.request().url();
        if (omittedVimeo && isVimeoUrl(url)) {
          await route.abort('blockedbyclient').catch(() => {});
          return;
        }
        try {
          if (/^https?:/i.test(url)) await assertSafeUrl(url);
          else if (!/^(data:|blob:|about:)/i.test(url)) throw new Error('Unsupported network scheme');
          await route.continue();
        } catch (error) {
          if (error instanceof DestinationResolutionError) {
            networkProxy.dnsFailures.add(error.message);
            await route.abort('namenotresolved').catch(() => {});
            return;
          }
          blocked.set(url, message(error));
          await route.abort('blockedbyclient').catch(() => {});
        }
      });
      // WebSockets are not covered by HTTP request routing; validate their destination before connecting.
      await context.routeWebSocket('**/*', async socket => {
        if (omittedVimeo && isVimeoUrl(socket.url())) {
          omittedVimeo.add(socket.url().split(/[?#]/)[0]);
          socket.close({ code: 1008, reason: 'Vimeo excluded by scan policy' });
          return;
        }
        try {
          const url = new URL(socket.url());
          url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
          await assertSafeUrl(url.href);
          socket.connectToServer();
        } catch (error) {
          if (error instanceof DestinationResolutionError) {
            networkProxy.dnsFailures.add(error.message);
            socket.close({ code: 1011, reason: 'DNS lookup failed' });
            return;
          }
          blocked.set(socket.url(), message(error));
          socket.close({ code: 1008, reason: 'Destination blocked by scanner safety policy' });
        }
      });
      return context;
      } catch (error) {
        this.contexts.delete(context);
        await context.close().catch(() => {});
        throw error;
      }
  }
  async previewFinding(check: PageCheck, config: ScanConfig, finding: import('../shared/types.js').FindingDraft, dataDir: string, signal?: AbortSignal): Promise<FindingPreviewCapture> {
    let context: BrowserContext | undefined;
    let proxy: Awaited<ReturnType<typeof createPublicProxy>> | undefined;
    const blocked = new Map<string, string>();
    const omitted = ['4', '5', '6', '7', '8', '9', CURRENT_AUDIT_POLICY].includes(config.policyVersion) ? new Set<string>() : undefined;
    let stopped = false;
    const abort = () => { stopped = true; void context?.close().catch(() => {}); };
    const timer = setTimeout(abort, Math.min(90000, config.navigationTimeoutMs + config.settleMs + 15000));
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted || stopped) throw new Error('Preview cancelled or exceeded its time limit.');
      if (omitted && isVimeoUrl(check.url)) return { status: 'unsupported', message: VIMEO_SKIP };
      await assertSafeUrl(check.url);
      const browser = await this.getBrowser();
      proxy = await createPublicProxy(omitted ? isVimeoUrl : undefined, this.resolveProxyHost);
      context = await this.protectedContext(browser, check, config, proxy, blocked, omitted);
      if (signal?.aborted || stopped) throw new Error('Preview cancelled or exceeded its time limit.');
      const page = await context.newPage();
      const response = await page.goto(check.url, { waitUntil: 'domcontentloaded', timeout: config.navigationTimeoutMs });
      if (response && response.status() >= 400) throw new Error(`Page returned HTTP ${response.status()}.`);
      await page.waitForTimeout(config.settleMs);
      await assertSafeUrl(page.url());
      if (blocked.size || proxy.blocked.size) return { status: 'failed', finalUrl: page.url(), message: 'Network destinations were blocked by the public URL safety policy.' };
      if (omitted && isVimeoUrl(page.url())) return { status: 'unsupported', message: VIMEO_SKIP };
      if (!/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(await page.evaluate(() => document.contentType))) return { status: 'unsupported', message: 'The current page is not HTML.' };
      return await captureFinding(page, check, finding, dataDir);
    } catch (error) {
      return { status: 'failed', message: signal?.aborted ? 'Preview cancelled.' : message(error) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (context) { this.contexts.delete(context); await context.close().catch(() => {}); }
      await proxy?.close().catch(() => {});
    }
  }
  async audit(check: PageCheck, config: ScanConfig, signal?: AbortSignal): Promise<AuditOutcome> {
    const start = Date.now();
    const warnings: string[] = [];
    const outcome: AuditOutcome = { status: 'failed', findings: [], warnings, durationMs: 0 };
    let context: BrowserContext | undefined;
    let networkProxy: Awaited<ReturnType<typeof createPublicProxy>> | undefined;
    let aborted = signal?.aborted ?? false;
    let partial = false;
    let lastResponse: Response | undefined;
    let downloaded = false;
    let timedOut = false;
    let auditTimedOut = false;
    const blocked = new Map<string, string>();
    const failedResources = new Set<string>();
    const failedBackgroundRequests = new Set<string>();
    const cookieMatchFailures: Promise<void>[] = [];
    const updatedTelemetry = config.policyVersion === CURRENT_AUDIT_POLICY;
    const settleHttp404 = updatedTelemetry || config.policyVersion === '9';
    const cookieMatchTelemetry = settleHttp404 || config.policyVersion === '8';
    const scanEmbeddedSvg = cookieMatchTelemetry || config.policyVersion === '7';
    const mediaOnlyPreload = scanEmbeddedSvg || config.policyVersion === '6';
    const expandedCoverage = mediaOnlyPreload || config.policyVersion === '5';
    const excludeVimeo = expandedCoverage || config.policyVersion === '4';
    const improvedCoverage = excludeVimeo || ['2', '3'].includes(config.policyVersion);
    const omittedVimeo = excludeVimeo ? new Set<string>() : undefined;
    const vimeoNavigations = new Map<Frame, string>();
    const skipVimeo = (url: string) => {
      outcome.status = 'skipped';
      outcome.finalUrl = url;
      outcome.error = VIMEO_SKIP;
      return outcome;
    };
    const saveRequestFailure = (request: Request, reason: string, background: boolean) => {
      if (background) {
        failedBackgroundRequests.add(`${request.url().split('?')[0]} (${reason})`);
      } else {
        failedResources.add(mediaOnlyPreload || reason.startsWith('HTTP ') ? `${request.url()} (${reason})` : request.url());
      }
    };
    const recordRequestFailure = (request: Request, reason: string) => {
      if (omittedVimeo && isVimeoUrl(request.url())) return;
      if (cookieMatchTelemetry && isSnapchatCookieMatchRequest(request, updatedTelemetry)) {
        // Snap uses a hidden iframe for this cookie-matching call. A failed request
        // can be reported before the frame inspection sees its document.
        cookieMatchFailures.push(isHiddenChildFrame(request)
          .then(hidden => saveRequestFailure(request, reason, hidden)));
        return;
      }
      const background = (improvedCoverage && isBackgroundRequest(request, reason, excludeVimeo || config.policyVersion === '3'))
        || (expandedCoverage && isTelemetryRequest(request, updatedTelemetry));
      saveRequestFailure(request, reason, background);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => { aborted = true; void context?.close().catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (aborted) throw new Error('Audit cancelled before navigation.');
      if (omittedVimeo && isVimeoUrl(check.url)) return skipVimeo(check.url);
      await assertSafeUrl(check.url);
      const browser = await this.getBrowser();
      networkProxy = await createPublicProxy(omittedVimeo ? isVimeoUrl : undefined, this.resolveProxyHost);
      context = await this.protectedContext(browser, check, config, networkProxy, blocked, omittedVimeo);
      if (aborted) throw new Error('Audit cancelled before navigation.');
      const page = await context.newPage();
      if (omittedVimeo) page.on('request', request => {
        const url = request.url();
        const isVimeo = isVimeoUrl(url);
        if (isVimeo) omittedVimeo.add(url.split(/[?#]/)[0]);
        if (!request.isNavigationRequest()) return;
        try {
          const frame = request.frame();
          if (isVimeo) vimeoNavigations.set(frame, url);
          else vimeoNavigations.delete(frame);
        } catch { /* The request may precede frame creation. */ }
      });
      page.on('download', () => { downloaded = true; });
      page.on('response', response => {
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) lastResponse = response;
        else if (response.status() >= 400) recordRequestFailure(response.request(), `HTTP ${response.status()}`);
      });
      page.on('requestfailed', request => {
        const reason = request.failure()?.errorText;
        if (reason && reason !== 'net::ERR_ABORTED') recordRequestFailure(request, reason);
      });
      timer = setTimeout(() => { timedOut = true; void context?.close().catch(() => {}); },
        config.navigationTimeoutMs + config.settleMs + config.auditTimeoutMs + 10000);
      let navigationError: unknown;
      try {
        const initialResponse = await page.goto(check.url, { waitUntil: 'domcontentloaded', timeout: config.navigationTimeoutMs });
        lastResponse ??= initialResponse ?? undefined;
      }
      catch (error) { navigationError = error; }
      const initialVimeo = vimeoNavigations.get(page.mainFrame());
      if (initialVimeo) return skipVimeo(initialVimeo);
      outcome.finalUrl = page.url();
      if (/^https?:/.test(outcome.finalUrl)) await assertSafeUrl(outcome.finalUrl);
      if (lastResponse) {
        outcome.httpStatus = lastResponse.status();
        outcome.contentType = lastResponse.headers()['content-type'] ?? '';
        outcome.retryAfterMs = retryAfter(lastResponse.headers()['retry-after']);
      }
      if (mediaOnlyPreload && lastResponse?.headers()['cf-mitigated'] === 'challenge') {
        outcome.status = 'skipped';
        outcome.error = `The site returned a Cloudflare access challenge (HTTP ${outcome.httpStatus}).`;
        return outcome;
      }
      if (outcome.httpStatus && [408, 425, 429, 500, 502, 503, 504].includes(outcome.httpStatus)) {
        outcome.transient = true;
        throw new Error(`Server returned HTTP ${outcome.httpStatus}; this page was not audited.`);
      }
      // A site can still redirect from an HTML error page during the normal settle window.
      const settlingNotFound = settleHttp404 && outcome.httpStatus === 404 && !downloaded
        && (!outcome.contentType || HTML_CONTENT_TYPE.test(outcome.contentType));
      if (outcome.httpStatus && outcome.httpStatus >= 400 && !settlingNotFound) {
        outcome.status = 'skipped'; outcome.error = `Server returned HTTP ${outcome.httpStatus}; the requested page was not audited.`;
        if (settleHttp404 && outcome.httpStatus === 404 && outcome.retryAfterMs !== undefined) outcome.transient = true;
        return outcome;
      }
      if (downloaded || (outcome.contentType && !HTML_CONTENT_TYPE.test(outcome.contentType))) {
        outcome.status = 'skipped'; outcome.error = downloaded ? 'The URL started a download; document accessibility requires a separate review.' : `Non-HTML response (${outcome.contentType}); document accessibility requires a separate review.`;
        return outcome;
      }
      if (navigationError) {
        if (!/^https?:/.test(page.url()) || !await page.locator('body').count().catch(() => 0)) throw navigationError;
        warnings.push(`Navigation did not finish cleanly: ${message(navigationError)}. Results cover the available rendered document.`);
        partial = true;
      }
      // A fixed settle window is reproducible and bounded; network-idle can hang on analytics or streaming.
      await page.waitForTimeout(config.settleMs);
      const settledVimeo = vimeoNavigations.get(page.mainFrame());
      if (settledVimeo) return skipVimeo(settledVimeo);
      outcome.finalUrl = page.url();
      await assertSafeUrl(outcome.finalUrl);
      // Client-side navigation during settling can replace the main response.
      if (lastResponse) {
        outcome.httpStatus = lastResponse.status();
        outcome.contentType = lastResponse.headers()['content-type'] ?? '';
        outcome.retryAfterMs = retryAfter(lastResponse.headers()['retry-after']);
      }
      if (mediaOnlyPreload && lastResponse?.headers()['cf-mitigated'] === 'challenge') {
        outcome.status = 'skipped';
        outcome.error = `The site returned a Cloudflare access challenge (HTTP ${outcome.httpStatus}).`;
        return outcome;
      }
      if (outcome.httpStatus && outcome.httpStatus >= 400) {
        const unavailable = [408, 425, 429, 500, 502, 503, 504].includes(outcome.httpStatus);
        outcome.transient = unavailable || (settleHttp404 && outcome.httpStatus === 404 && outcome.retryAfterMs !== undefined);
        outcome.status = unavailable ? 'failed' : 'skipped';
        outcome.error = `The rendered page returned HTTP ${outcome.httpStatus}; it was not audited.`;
        return outcome;
      }
      if (!outcome.contentType) outcome.contentType = await page.evaluate(() => document.contentType);
      if (!HTML_CONTENT_TYPE.test(outcome.contentType)) {
        outcome.status = 'skipped'; outcome.error = `Non-HTML rendered response (${outcome.contentType}); document accessibility requires a separate review.`;
        return outcome;
      }
      outcome.title = await page.title();
      // Require both an exact interstitial title and a challenge-specific DOM marker.
      // A CAPTCHA embedded in an otherwise normal page must still be audited.
      const challengeTitle = /^(?:just a moment(?:\.{3}|…)?|attention required!(?:\s*\|\s*cloudflare)?|verify you are human[.!]?|access denied[.!]?)$/i.test(outcome.title.trim());
      if (challengeTitle) {
        const challengeMarker = await page.evaluate(() => !!document.querySelector(
          '#challenge-form, #cf-challenge-running, #challenge-stage, .cf-error-details, #px-captcha, #ddg-challenge, [data-access-challenge], iframe[src*="challenges.cloudflare.com"], script[src*="/cdn-cgi/challenge-platform/"]'
        ));
        if (challengeMarker) {
          outcome.status = 'skipped';
          outcome.error = `Access challenge detected (${outcome.title}); the requested page content was not audited.`;
          warnings.push('The server returned an access or human-verification interstitial in this fresh public session. No accessibility findings were recorded for that interstitial.');
          return outcome;
        }
      }
      const frameCoverage = await Promise.all(page.frames().filter(frame => frame !== page.mainFrame())
        .map(frame => inspectFrame(frame, improvedCoverage, expandedCoverage, scanEmbeddedSvg, omittedVimeo, vimeoNavigations.get(frame))));
      for (const frame of frameCoverage) {
        if (frame.gap) { warnings.push(`Embedded frame coverage unavailable: ${frame.gap}`); partial = true; }
        if (frame.background) warnings.push(frame.background);
      }
      let auditTimer: ReturnType<typeof setTimeout> | undefined;
      const resultTypes = ['violations', 'incomplete', 'passes', 'inapplicable'] as const;
      const axe = new AxeBuilder({ page }).options({ resultTypes: [...resultTypes],
        // The experimental CSS orientation rule is outside our enabled rules.
        // Retain media preload; extra stylesheet fetches can fail CORS after the stylesheet rendered normally.
        ...(mediaOnlyPreload ? { preload: { assets: ['media'] } } : {}),
        // Avoid truncating passing/inapplicable nodes; full raw results are retained by the worker.
        iframes: true }).withTags(TAGS);
      if (omittedVimeo?.size) axe.exclude(`[${VIMEO_FRAME_EXCLUSION}]`);
      let raw: Awaited<ReturnType<typeof axe.analyze>>;
      const auditStartedAt = Date.now();
      try {
        raw = await Promise.race([axe.analyze(), new Promise<never>((_, reject) => {
          auditTimer = setTimeout(() => { auditTimedOut = true; void context?.close().catch(() => {}); reject(new Error(`axe audit exceeded ${config.auditTimeoutMs} ms.`)); }, config.auditTimeoutMs);
        })]);
      } finally { if (auditTimer) clearTimeout(auditTimer); }
      const svgFrames = frameCoverage.flatMap(frame => frame.svgObject ? [frame.svgObject] : []);
      const embeddedDocuments: { url: string; ownerPath: CrossTreeSelector[] }[] = [];
      if (svgFrames.length) {
        const remainingMs = Math.min(4000, config.auditTimeoutMs - (Date.now() - auditStartedAt));
        const embeddedAudits = await Promise.all(svgFrames.map(frame => auditEmbeddedSvgObject(frame, TAGS, remainingMs)));
        for (const embedded of embeddedAudits) {
          if (embedded.status === 'unavailable') {
            partial = true;
            warnings.push(`Embedded frame coverage unavailable: ${embedded.url} (${embedded.reason})`);
            continue;
          }
          embeddedDocuments.push({ url: embedded.url, ownerPath: embedded.ownerPath });
          for (const group of resultTypes) raw[group].push(...embedded.results[group]);
        }
      }
      outcome.raw = embeddedDocuments.length ? { ...raw, embeddedDocuments } : raw;
      for (const [kind, results] of [['violation', raw.violations], ['review', raw.incomplete]] as const) {
        for (const rule of results) for (const node of rule.nodes) {
          const targets = node.target.map(target => typeof target === 'string' ? target : JSON.stringify(target));
          const finding: FindingDraft = { kind,
            category: rule.tags.some(tag => WCAG_TAGS.has(tag)) ? 'wcag' : 'best-practice',
            ruleId: rule.id, impact: node.impact ?? rule.impact ?? 'unknown', description: rule.description,
            help: rule.help, helpUrl: rule.helpUrl, tags: [...rule.tags],
            wcag: rule.tags.filter(tag => /^wcag\d{3,4}$/.test(tag)).map(tag => { const digits = tag.slice(4); return `${digits[0]}.${digits[1]}.${digits.slice(2)}`; }), selector: targets.join(' → '),
            html: node.html, failureSummary: node.failureSummary ?? [...node.any, ...node.all, ...node.none].map(result => result.message).filter(Boolean).join('\n'),
            frame: targets.length > 1 ? targets.slice(0, -1) : [], guidance: guidanceFor(rule.id) };
          outcome.findings.push(finding);
          if (rule.id === 'frame-tested') { partial = true; warnings.push('axe reported an embedded document it could not test. The frame was retained for manual review.'); }
        }
      }
      await Promise.all(cookieMatchFailures);
      for (const entry of networkProxy.blocked) blocked.set(entry, 'Blocked by network proxy');
      if (blocked.size) { partial = true; warnings.push(`${blocked.size} network destination(s) were blocked by the public-URL safety policy: ${[...blocked].map(([url, reason]) => `${url}: ${reason}`).join('; ')}`); }
      if (failedResources.size) { partial = true; warnings.push(`${failedResources.size} resource request(s) failed while rendering: ${[...failedResources].join('; ')}`); }
      if (failedBackgroundRequests.size) {
        const label = expandedCoverage ? 'Background request failures' : 'Background tracking request failures';
        warnings.push(`${label}: ${[...failedBackgroundRequests].join('; ')}`);
      }
      warnings.push('Initial rendered state only: no clicks, submissions, scrolling, consent choices or authenticated content were exercised. Later dynamic states need manual review.');
      if (page.frames().length > 1) warnings.push(`The page contained ${page.frames().length - 1} embedded frame(s). axe results include reachable frames; inaccessible or unready frames require separate review.`);
      outcome.status = partial ? 'partial' : 'completed';
    } catch (error) {
      outcome.status = 'failed';
      outcome.error = aborted ? 'Audit cancelled.' : timedOut ? 'Page audit exceeded its overall time limit.' : message(error);
      const retryableBrowserError = !blocked.size && !networkProxy?.blocked.size && TRANSIENT_BROWSER_ERROR.test(outcome.error);
      if (!aborted && (timedOut || auditTimedOut || error instanceof DestinationResolutionError || retryableBrowserError)) outcome.transient = true;
      if (blocked.size) warnings.push(`Blocked unsafe network destinations: ${[...blocked].map(([url, reason]) => `${url}: ${reason}`).join('; ')}`);
      if (outcome.finalUrl === 'about:blank') delete outcome.finalUrl;
    } finally {
      if (timer) clearTimeout(timer);
      if (omittedVimeo?.size) warnings.push(`Vimeo content excluded by scan policy: ${[...omittedVimeo].join(', ')}`);
      signal?.removeEventListener('abort', abort);
      if (context) { this.contexts.delete(context); await context.close().catch(() => {}); }
      if (networkProxy?.blocked.size) {
        warnings.push(`Network destinations excluded by safety policy: ${[...networkProxy.blocked].join('; ')}`);
        if (outcome.status === 'completed') outcome.status = 'partial';
      }
      if (networkProxy?.dnsFailures.size) warnings.push(...networkProxy.dnsFailures);
      await networkProxy?.close().catch(() => {});
      outcome.durationMs = Date.now() - start;
      outcome.warnings = [...new Set(warnings)];
    }
    return outcome;
  }
}
