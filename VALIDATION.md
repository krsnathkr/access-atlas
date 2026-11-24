# November 19 automatic speed update

Version 1.1.0 adds adaptive scheduling without changing accessibility rules, rendering waits, viewports, fresh sessions or saved warning/status semantics. The production build, 55 unit/integration checks and 21 real-browser checks passed. New checks cover feedback ramping/backoff, slow-profile recovery, transient errors, server cooldowns under automatic pacing, live capacity changes, legacy/manual behavior, persistence and comparison compatibility.

A separate real-browser fixture compares identical pages in manual and automatic modes and records normalized findings and observed speed. Its results and the initial live SEMO samples are under `deployment/2026-11-19-auto-speed/`. These samples do not establish complete accessibility coverage or guarantee sustained live throughput. A new SEMO sitemap scan was explicitly started in Automatic mode on November 19; it remains an ongoing run.

Historical results were backed up and verified unchanged across the first upgrade before creating the new scan. Memory sampling uses Node's OS-limit-aware available memory, including reclaimable headroom, rather than treating cached memory as unavailable. Sustained CPU and average event-loop delay guide adjustments so isolated result-saving bursts do not dominate speed decisions.

# Implementation validation — November 12, 2026

**November 13 update:** Version 1.0.1 fixes a large-run performance bottleneck discovered during the full scan. All 53 current tests pass. The original results and scan position were preserved, and the same full scan was resumed. See `PERFORMANCE.md` for measurements and remaining validation limits. The sections below describe the original November 12 implementation checks.

## Application checks

- TypeScript checking and the production build passed.
- All 29 unit/integration tests and 18 browser tests passed (47 total).
- Tests cover sitemap indexes and gzip, duplicates and query preservation, unsafe URLs and pinned DNS, redirects and access challenges, all occurrence retention, uncertain results, frames, late-loading content, desktop/mobile sessions, queue rate limits, cancellation, recovery, comparisons, exports, removed human-review API and checklist behavior, legacy database cleanup, and actual Chrome DevTools MCP Lighthouse reports.
- The full-size inventory test created and counted all 16,942 page/device tasks. This is a queue-capacity check, not a completed live-site audit.
- The production dashboard passed automated axe checks in all five views. Mobile views, finding details, and page dialogs were checked at 390px without document overflow. Keyboard dialog dismissal and focus handling were exercised.
- This session exercised the app on macOS ARM64. The implementation uses cross-platform Node, SQLite and Playwright; Windows and Linux execution were not tested in this session.

## Live SEMO verification

- The supplied uploaded sitemap imported 8,278 unique URLs.
- The live `https://semo.edu/sitemap.xml` imported 8,471 unique URLs. Its frozen scan inventory contains 16,942 desktop/mobile checks.
- The final scanner's representative pilot covered 11 addresses across different website sections at both widths, for 22 total checks. It finished in 43.3 seconds.
- Twenty HTML checks completed with partial-coverage warnings; two checks skipped the non-HTML `llms.txt` response. No pilot checks failed or remained pending.
- The pilot saved 105 violation occurrences and 118 needs-review occurrences across WCAG and best-practice categories. These are element occurrences, including repeated shared components, not counts of unique root causes.
- Partial coverage reflects unavailable embedded or third-party resources. The warnings and affected URLs are retained. These measurements do not establish complete accessibility or WCAG conformance.
- An independent desktop Chrome DevTools MCP inspection of a faculty profile completed and retained full Lighthouse HTML and JSON reports. Its results are kept separate from the main axe scan.

## Full scan status

The full 8,471-URL scan was started after the pilot. At handoff it was still running; it had **not** finished validating the live sitemap. Its current progress and every saved result are available in the dashboard. It runs while the local service and computer remain active, independently of the browser tab. Pause or stop the service to interrupt it safely, then resume later.

The pilot suggests a full run of this size will take several hours. Actual duration depends on page complexity, timeouts, third-party behavior, and rate limiting.

The saved pilot HTML summary is also provided alongside the project as `SEMO Pilot Report.html`. The dashboard exports complete CSV/JSON results and printable HTML reports for any scan.
