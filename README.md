# Access Atlas

Access Atlas checks public HTML pages listed in a sitemap for automated accessibility findings. It keeps the inventory, scan results, and reports on the computer where it runs.

## Requirements and setup

- Node.js 24 or newer (Node.js 26 LTS is recommended).
- npm and an internet connection for installing packages and the Chromium browser used by Playwright.
- On Linux, the system libraries required by Chromium. If the browser launch check fails, follow [Playwright's system dependency instructions](https://playwright.dev/docs/browsers#install-system-dependencies).

From this project folder, run:

```sh
npm ci
npm run setup
npm run build
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). To work on the interface with hot reload, use `npm run dev` instead of `npm start`.

This is a browser-based web app. Its Node service and browser scanner run locally on Windows, Linux, or macOS; it has no native desktop interface.

Closing a browser tab leaves scans running. Use Pause in the dashboard to stop dispatching new checks. Use `npm run status` to check the service or `npm run stop` to stop it and save interrupted work. After starting again, use Resume in the dashboard. The computer must remain awake for scanning to make progress. Scan progress lets you choose Automatic (recommended) or a manual limit of 1–16 workers on draft, paused, or running scans. Existing scans retain their saved manual worker setting until you explicitly switch them.

`npm run setup` checks the Node version, downloads Playwright's Chromium browser, and attempts a headless launch so missing browser dependencies are reported before a scan. Setup and startup use Playwright's regular cache when Cursor supplies a temporary sandbox cache path.

## Use

Import a public sitemap URL or upload a sitemap XML file (plain XML or `.gz`). Review the discovered page inventory, create a scan, then start it. The scanner visits each listed public HTML page in a fresh session for desktop and mobile, retries transient failures according to the scan settings, and saves progress so an interrupted scan can be resumed. New scans use Automatic speed. It starts with four workers and a one-second interval between starts per website, then adjusts capacity using CPU, available memory, event-loop responsiveness, and successful checks. It can grow to a hardware-bounded maximum of 16 workers and a minimum start interval of 150 ms. Resource pressure, site rate limits, and errors slow dispatch. The progress view shows current capacity, active checks, CPU, available memory, and the reason for adjustments. Manual mode offers 1–16 workers with the saved per-origin interval. Automatic speed does not change audit rules or page readiness timings, and does not guarantee a particular throughput. Existing scans remain manual until explicitly switched.

Automated results include WCAG 2.2 Level AA checks and a separate best-practice category. Findings include detected violations and results that need review. Export CSV, JSON, or an HTML report, and compare a completed scan with another when the relevant scan settings are compatible.

In Findings, choose an issue and expand an affected page to see its desktop and mobile results. **Show on page** opens a screenshot of the current public page at the original scan size and outlines the saved element if it can be located. The preview includes the scan and capture dates. Use **Technical details** for the saved selector and HTML. Previews are created on demand with local Chromium and use no AI models, keys, or tokens.

## What the scan covers

The browser examines the initial rendered page state with automated axe checks. It does not click through menus, submit forms, test keyboard flows, inspect every interactive state, or replace a review by people using assistive technology. The tool only imports URLs declared by the sitemap; it does not crawl links. Non-HTML responses, pages the browser cannot load, and pages blocked by access controls are reported as skipped, partial, or failed as appropriate. A sitemap inventory is a list of candidates, not proof that every address is publicly accessible or that a whole site was audited.

New scans and rechecks request visible native lazy-loaded iframes and give visible frames a short window to finish loading. The check details list verified tracking failures and flag hidden reCAPTCHA frames for a separate check of the form interaction. Missing assets and unready visible frames are reported as coverage gaps. DNS lookup errors on page navigation are eligible for the scan's configured retry.

An SVG loaded inside an object element is also audited in its own document. Its findings link back to the embedded element on the page.

Current page checks exclude Vimeo pages and embedded players, including Vimeo CDN requests. A direct Vimeo destination is marked Skipped. An embedded Vimeo exclusion is recorded in the host page's details, and the host page is still audited.

Each page is tested with a fresh public browser session; the scanner does not reuse a logged-in session or infer consent for a visitor. Some sites show different content based on location, timing, cookies, or personalization, so results describe the page state observed during that run. Automated checks can miss accessibility problems and can flag results that need human judgment.

The app does not need an AI API key. MCP browser inspection is an optional, user-selected action on an individual scan result; normal scans do not invoke MCP inspection. The inspection feature can save supporting reports for that selected page.

## Local data and configuration

By default, records and reports are stored in the project's `data/` directory. Keep that directory private and back it up if you need to retain scan history. Set these environment variables before starting the server to customize the local run:

| Variable | Purpose | Default |
| --- | --- | --- |
| `DATA_DIR` | Directory for inventories, scans, findings, and reports | `<project folder>/data` |
| `PORT` | Local web server port | `4317` |
| `CHROME_EXECUTABLE_PATH` | Absolute path to a Chrome/Chromium executable to use instead of Playwright's bundled browser | Playwright default |
| `ALLOW_LOCAL_TESTS` | Permit loopback URLs for the automated test suite only | unset / disabled |

`ALLOW_LOCAL_TESTS=1` is for local tests; do not set it for a normal server run. The server accepts dashboard requests addressed to `127.0.0.1` or `localhost` on its configured port and is intended as a local tool. Do not expose it to an untrusted network.

## Development checks

```sh
npm run check
npm run build
npm test
npm run test:browser
```

The sitemap unit tests use only local fixture HTTP servers. Browser tests (when run) use the same fixtures and a real Playwright Chromium browser. These checks do not amount to a scan of any live site.

The test suite has 55 unit/integration checks and 21 browser checks (76 total), including the complete application workflow, actual MCP Lighthouse reports, 16,942 task creation, unsafe destinations, retries, cancellation, exports, restart recovery, and large-dataset scheduling and database performance. See `VALIDATION.md` for the live SEMO pilot and the full scan's validation limits.

Version 1.0.1 removed repeated finding recounts from the scan scheduler and added database indexes automatically when the app starts. Version 1.0.2 defaults new scans to four workers and lets you adjust worker concurrency from 1 to 4 on draft, paused, or running scans. Existing results are retained. See `PERFORMANCE.md` for the November 13 diagnosis and measured throughput observations. If an older run accumulated audit timeouts, keep those outcomes as failures and use a focused recheck to revisit them after the fix.
