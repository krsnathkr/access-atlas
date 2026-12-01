import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTelemetryRequest } from '../server/resourceDiagnostics.js';

const spotify = 'https://pixels.spotify.com/v1/config/00000000000000000000000000000000';
const snap = 'https://tr.snapchat.com/config/edu/00000000-0000-0000-0000-000000000000.js?v=1';
const visit = 'https://d741.webanalytics.safetyhandler.com/siteanalytics/track7/visit';
const report = 'https://csp.withgoogle.com/csp/frame-ancestors/00000000000000000000000000000000';

function request(url: string, method: string, type: string, navigation = false, headers: Record<string, string> = {}) {
  return {
    url: () => url,
    method: () => method,
    resourceType: () => type,
    isNavigationRequest: () => navigation,
    headers: () => headers,
  };
}

test('recognizes the observed ad pixel configuration and visit analytics requests', () => {
  assert.equal(isTelemetryRequest(request(spotify, 'GET', 'fetch')), true);
  assert.equal(isTelemetryRequest(request(snap, 'GET', 'script')), true);
  assert.equal(isTelemetryRequest(request(visit, 'POST', 'xhr')), true);
  assert.equal(isTelemetryRequest(request(visit.replace('d741', 'd942'), 'POST', 'xhr')), true);
});

test('identifies actual Google CSP reports even when Chromium records type other', () => {
  const headers = { 'content-type': 'application/csp-report' };
  assert.equal(isTelemetryRequest(request(report, 'POST', 'other', false, headers)), true);
  assert.equal(isTelemetryRequest(request(report, 'POST', 'cspreport', false, headers)), true);
  assert.equal(isTelemetryRequest(request(report, 'POST', 'other')), false);
  assert.equal(isTelemetryRequest(request(report, 'POST', 'other', false, { 'content-type': 'application/json' })), false);
  assert.equal(isTelemetryRequest(request(report, 'GET', 'other', false, headers)), false);
});

test('matches page views with the observed request types and unambiguous identifiers', () => {
  const snapView = 'https://tr.snapchat.com/p?pid=00000000-0000-0000-0000-000000000000&ev=PAGE_VIEW';
  const googleView = 'https://analytics.google.com/g/collect?v=2&tid=G-FIXTURE&en=page_view';
  for (const pageView of [request(snapView, 'GET', 'image'), request(googleView, 'POST', 'fetch')]) {
    assert.equal(isTelemetryRequest(pageView, true), true);
    assert.equal(isTelemetryRequest(pageView), false);
  }
  for (const candidate of [
    request(snapView, 'GET', 'document', true),
    request(snapView, 'GET', 'fetch'),
    request(snapView + '&ev=PAGE_VIEW', 'GET', 'image'),
    request(snapView.replace('00000000-', 'invalid-'), 'GET', 'image'),
    request(googleView, 'POST', 'xhr'),
    request(googleView, 'GET', 'fetch'),
    request(googleView + '&tid=G-SECOND', 'POST', 'fetch'),
    request(googleView.replace('/g/collect', '/g/content'), 'POST', 'fetch'),
    request(googleView.replace('analytics.google.com', 'analytics.google.com.example.test'), 'POST', 'fetch'),
    request(snapView.replace('https:', 'http:'), 'GET', 'image'),
    request(googleView.replace('analytics.google.com', 'analytics.google.com:444'), 'POST', 'fetch'),
    request(googleView.replace('https://', 'https://user@'), 'POST', 'fetch'),
  ]) {
    assert.equal(isTelemetryRequest(candidate, true), false, candidate.url());
  }
});

test('recognizes only the observed Meta, TikTok and Roku tracking requests', () => {
  const tiktok = 'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=FIXTURE&lib=ttq';
  const meta = 'https://connect.facebook.net/en_US/fbevents.js';
  const rokuEvent = 'https://tags.w55c.net/ust';
  const rokuConfig = 'https://cdn.ravm.tv/ust/ust_TESTFIXTURE1.config.json';
  for (const tracker of [request(tiktok, 'GET', 'script'), request(meta, 'GET', 'script'), request(rokuEvent, 'POST', 'xhr'), request(rokuConfig, 'GET', 'xhr')]) {
    assert.equal(isTelemetryRequest(tracker, true), true);
    assert.equal(isTelemetryRequest(tracker), false);
  }
  for (const candidate of [
    request(tiktok, 'GET', 'document', true),
    request(meta.replace('fbevents.js', 'content.js'), 'GET', 'script'),
    request(tiktok.replace('/i18n/pixel/events.js', '/embed.js'), 'GET', 'script'),
    request(rokuEvent, 'POST', 'fetch'),
    request(rokuEvent + '?content=other', 'POST', 'xhr'),
    request(rokuConfig, 'GET', 'script'),
    request(rokuConfig.replace('TESTFIXTURE1', 'invalid'), 'GET', 'xhr'),
  ]) {
    assert.equal(isTelemetryRequest(candidate, true), false, candidate.url());
  }
});

test('preserves coverage warnings for navigations, rendering assets and unmatched endpoints', () => {
  for (const candidate of [
    request(spotify, 'GET', 'document', true),
    request(spotify, 'GET', 'fetch', true),
    request(spotify, 'GET', 'image'),
    request(spotify, 'POST', 'fetch'),
    request(spotify.replace('pixels.spotify.com', 'pixels.spotify.com.example.test'), 'GET', 'fetch'),
    request(spotify.replace('https:', 'http:'), 'GET', 'fetch'),
    request(snap, 'GET', 'stylesheet'),
    request(snap.replace('/config/edu/', '/assets/'), 'GET', 'script'),
    request(visit.replace('d741', 'd123'), 'POST', 'xhr'),
    request(visit.replace('/visit', '/submit'), 'POST', 'xhr'),
    request('https://www.google.com/recaptcha/enterprise/anchor', 'GET', 'document', true),
    request('https://semo.edu/stories/2023/images/circle_line_pattern_lg.svg', 'GET', 'image'),
  ]) {
    assert.equal(isTelemetryRequest(candidate), false, candidate.url());
  }
});
