# Performance fix — November 13, 2026

Access Atlas 1.0.1 fixes the slowdown that developed after the full SEMO scan accumulated more than 71,000 finding occurrences.

## Cause and change

The original scheduler recalculated finding totals and affected-page counts every 250 milliseconds, including while its browser workers were busy. Those synchronous queries repeatedly read a growing findings table and delayed the network and browser callbacks needed to finish audits. A live process sample showed database work occupying most of the backend's main thread. Recent checks were almost entirely hitting the 30-second axe execution deadline.

The scheduler now reads only scan state and task availability. It calculates summaries for dashboard and report requests. Two covering database indexes make those summaries faster, and API existence checks no longer calculate a full summary. The indexes are added automatically to existing databases. Execution-deadline failures are also correctly classified for the existing retry policy.

The scan still checks desktop and mobile, keeps the same WCAG and best-practice rules, uses the same 2.5-second settling window and 30-second audit limit, and retains the same two-worker concurrency and per-origin rate limit.

## Evidence

- Before the fix, the backend used roughly 89–96% of one CPU core while Chrome was nearly idle. The most recent observed hour finished 124 checks, all with audit-timeout failures.
- On a consistent copy of the same database, the two finding-summary queries together took about 127 milliseconds before indexing and 9 milliseconds afterward, returning identical counts. The scheduler no longer runs those summaries at all.
- The existing run was paused and backed up before the upgrade. Hash comparisons verified that all 8,563 finished check records and all 71,423 finding records were unchanged before resuming the same scan.
- In the first 105 seconds after resuming, 57 checks produced results: approximately 33 checks per minute. These checks retained partial-coverage warnings for unavailable content; none failed execution. Their average recorded duration was about 3.6 seconds.
- At that measured rate, the roughly 8,300 remaining checks would take about 4.3 hours. This is an estimate from a short observation window, not a completion guarantee. Page complexity, timeouts, site behavior and computer sleep can change it.
- All 34 unit/integration tests and 19 browser tests passed. New regression tests cover legacy-database migration without record loss, summary queries over large findings, lightweight scheduling, and retry classification for execution deadlines.

## Existing timeout results

Previously failed checks remain recorded as failures. They were not reclassified as successful and were not automatically rerun as part of the performance update. Use the page-check status filter and focused recheck action to revisit those pages. New completed checks continue to save into the original full scan.

## Worker concurrency improvement — version 1.0.2, November 13, 2026

Version 1.0.2 raises the default worker count to four and adds a scan progress control for setting concurrency from one to four on draft, paused, or running scans. Existing scans keep their saved worker count until it is changed. The one-second per-origin interval, 2.5-second settling window, desktop and mobile checks, WCAG and best-practice rules, and fresh-session behavior are unchanged.

On the same ongoing scan, successive short observations measured the following rates:

| Workers | Observation window | Saved results | Results per minute | Average duration | 95th percentile | Execution failures, retries, HTTP 429 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 15 minutes | 506 | 33.73 | 3.55 s | 3.78 s | 0 |
| 3 | 60.043 seconds | 50 | 49.96 | 3.55 s | 4.11 s | 0 |
| 4 | 120.023 seconds | 120 | 59.99 | 3.61 s | 3.68 s | 0 |

These are consecutive pages in one run, not a matched repeat benchmark. The three- and four-worker samples are short, so they show observed throughput rather than a guaranteed sustained rate or full-scan completion time. All results in the windows were partial and retained coverage warnings; these measurements do not establish full coverage. The evidence is recorded in `deployment/2026-11-13-concurrency/throughput.json`.

Before changing the running scan, the service paused and drained it, created a backup, and verified hashes across restart: all 15,571 finished check rows, 131,071 finding rows, and three inventories across all scans were unchanged. The same full scan resumed with four workers. TypeScript checking and the production build passed; all 39 unit/integration and 21 browser tests passed (60 total).

## Automatic speed — version 1.1.0, November 19, 2026

New scans use Automatic speed. Existing saved scans retain manual scheduling unless switched. The controller samples whole-system CPU, available memory and event-loop responsiveness, and observes completed audits and transient/server failures. It starts with up to four workers, increases capacity gradually with healthy work and headroom, and reduces capacity under pressure. Worker capacity is bounded by available parallelism, estimated memory headroom and an absolute maximum of sixteen. Automatic origin spacing can decrease from one second to 150 milliseconds; server cooldowns and Retry-After remain enforced. Manual mode supports one to sixteen workers with the saved origin interval.

The controller also backs off when two sufficiently populated observation windows show substantially lower throughput alongside longer audits. It seeks a useful operating speed; it does not prove a global optimum or guarantee a completion time. Different page complexity and changing system load affect feedback.

Desktop/mobile coverage, axe rules, fresh sessions, the 2.5-second settling window, navigation/audit deadlines, and recorded warnings remain unchanged. Partial audits without execution errors count as successful execution for speed control; they remain partial in results and reports.

Deployment evidence, isolated fixture benchmark and initial live SEMO observations are saved in `deployment/2026-11-19-auto-speed/`. The previous database was backed up, and every stored row in inventories, scans, checks, findings and inspections matched by hash across the upgrade before creating the new scan.

In the final same-page localhost fixture comparison, manual mode completed 40 desktop/mobile checks in 42.907 seconds (55.93/minute), and automatic mode completed them in 40.064 seconds (59.90/minute), about 7.1% higher throughput. All 40 checks completed in each mode without errors; all 80 normalized findings matched exactly. Both runs shared the machine with the live SEMO scan. This short test verifies equivalent fixture findings and observed feedback behavior; it does not predict live-site speed or full coverage.
