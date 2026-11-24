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
