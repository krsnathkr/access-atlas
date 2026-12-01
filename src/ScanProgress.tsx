import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Folder, List, Pause, Play, RefreshCw } from 'lucide-react';
import type { PageCheck, Paged, Scan, SpeedStatus } from '../shared/types';
import FolderChecks from './FolderChecks';
import './scans.css';
import { api, query, Status, statusLabel, Pagination, SearchBox, formatDuration, formatNumber, deviceLabel, PAGE_SIZE } from './ui';

type ScanAction = 'start' | 'pause' | 'resume' | 'cancel';
type Props = {
  scan: Scan;
  visible: boolean;
  busy: string;
  onScanAction: (action: ScanAction) => void;
  onSpeedChoice: (value: string) => void;
  onRecheck: (ids: string[]) => void;
  onRecheckNotFound: () => void;
  onFindings: () => void;
  onDetail: (check: PageCheck) => void;
};

const statuses: PageCheck['status'][] = ['pending', 'running', 'completed', 'partial', 'skipped', 'failed', 'cancelled'];
const incompleteStatuses = [
  { key: 'partial', label: 'partly checked' },
  { key: 'failed', label: 'failed' },
  { key: 'skipped', label: 'skipped' },
  { key: 'cancelled', label: 'cancelled' },
] as const;

function ScanSettings({ scan, disabled, onChange }: {
  scan: Scan;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [speed, setSpeed] = useState<SpeedStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api<SpeedStatus>(`/scans/${scan.id}/speed`);
        if (!disposed) {
          setSpeed(result);
          setFailed(false);
        }
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        if (!disposed) timer = setTimeout(load, 3000);
      }
    }
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [scan.id, scan.status, scan.config.speedMode, scan.config.concurrency, open]);

  const automatic = scan.config.speedMode === 'auto';
  return (
    <details className="scan-settings" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Scan settings</summary>
      <div className="scan-settings-body">
        <label className="scan-speed">
          Scan speed
          <select aria-describedby="scan-speed-help" value={automatic ? 'auto' : String(scan.config.concurrency)}
            disabled={disabled} onChange={event => onChange(event.target.value)}>
            <option value="auto">Automatic (recommended)</option>
            {Array.from({ length: 16 }, (_, index) => index + 1).map(count => (
              <option key={count} value={count}>Manual · {count} {count === 1 ? 'worker' : 'workers'}</option>
            ))}
          </select>
        </label>
        <p id="scan-speed-help">{automatic ? 'Automatic speed adjusts to your computer and the website.' : 'Manual speed uses your chosen limit for simultaneous checks.'}</p>
        {failed && <p className="inline-warning" role="alert">Could not load scan speed details. Retrying…</p>}
        {speed && (
          <>
            <div className="speed-metrics" role="group" aria-label="Current scanner capacity">
              {scan.status === 'running' && <>
                <span><strong>{speed.active}</strong> active checks</span>
                <span>CPU <strong>{Math.round(speed.cpuPercent)}%</strong></span>
                <span>Available memory <strong>{speed.memoryAvailableMb > 0 ? `${(speed.memoryAvailableMb / 1024).toFixed(1)} GB` : 'Measuring…'}</strong></span>
              </>}
              <span><strong>{speed.workers}</strong> worker capacity</span>
              <span>At least <strong>{(speed.intervalMs / 1000).toFixed(2)} sec</strong> between starts per website</span>
            </div>
            {scan.status === 'running' && <p className="speed-reason">{speed.reason}</p>}
          </>
        )}
      </div>
    </details>
  );
}

export default function ScanProgress({ scan, visible, busy, onScanAction, onSpeedChoice, onRecheck, onRecheckNotFound, onFindings, onDetail }: Props) {
  const [checkView, setCheckView] = useState<'table' | 'folders'>(() => localStorage.getItem('atlas-check-view') === 'folders' ? 'folders' : 'table');
  const [checks, setChecks] = useState<{ key: string; page: Paged<PageCheck> }>();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [failedKey, setFailedKey] = useState('');
  const checksTitle = useRef<HTMLHeadingElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const requestKey = query({ page, pageSize: PAGE_SIZE, search, status });

  useEffect(() => { localStorage.setItem('atlas-check-view', checkView); }, [checkView]);
  useEffect(() => {
    if (!visible || checkView !== 'table') return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api<Paged<PageCheck>>(`/scans/${scan.id}/checks?${requestKey}`);
        if (!disposed) {
          setChecks({ key: requestKey, page: result });
          setFailedKey('');
        }
      } catch {
        if (!disposed) setFailedKey(requestKey);
      } finally {
        if (!disposed) timer = setTimeout(load, 3500);
      }
    }
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [scan.id, visible, checkView, requestKey]);

  const current = checks?.key === requestKey ? checks.page : undefined;
  const selectedCount = current?.items.filter(item => selected.includes(item.id)).length ?? 0;
  const partialSelection = selectedCount > 0 && selectedCount !== current?.items.length;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = partialSelection;
  }, [partialSelection, checkView]);

  function select(ids: string[], checked: boolean) {
    setSelected(previous => checked ? [...new Set([...previous, ...ids])] : previous.filter(id => !ids.includes(id)));
  }

  function filterStatus(value: string) {
    setStatus(value);
    setPage(1);
  }

  function showIncomplete(value: string) {
    filterStatus(value);
    setSearch('');
    checksTitle.current?.focus({ preventScroll: true });
    checksTitle.current?.scrollIntoView({ block: 'start' });
  }

  const counts = scan.counts;
  const processed = counts.completed + counts.partial + counts.failed + counts.skipped;
  const incomplete = incompleteStatuses.filter(item => counts[item.key] > 0);
  const incompleteCount = incomplete.reduce((total, item) => total + counts[item.key], 0);
  const percent = scan.checkCount ? Math.floor(processed / scan.checkCount * 1000) / 10 : 0;
  const heading = {
    draft: 'Ready to scan',
    running: 'Scan in progress',
    paused: 'Scan paused',
    completed: incompleteCount ? 'Finished with incomplete checks' : 'Scan finished',
    cancelled: 'Scan cancelled',
  }[scan.status];
  const configurable = scan.status === 'draft' || scan.status === 'paused' || scan.status === 'running';
  const showFindings = !configurable || counts.violations > 0 || counts.reviews > 0;
  const failed = failedKey === requestKey;

  return (
    <>
      <section className="panel progress-panel" aria-label="Scan status">
        <div className="progress-heading">
          <div>
            <h2>{heading}</h2>
            <p>{formatNumber(processed)} of {formatNumber(scan.checkCount)} checks processed</p>
          </div>
          {scan.status !== 'draft' && processed < scan.checkCount && <strong>{percent}<span>%</span></strong>}
        </div>
        <progress max={scan.checkCount || 1} value={processed} aria-label="Page checks processed" />
        <dl className="scan-facts">
          <div><dt>Pages</dt><dd>{formatNumber(scan.pageCount)}</dd></div>
          {processed > 0 && <>
            <div><dt>Complete checks</dt><dd>{formatNumber(counts.completed)}</dd></div>
            <div><dt>Pages with findings</dt><dd>{formatNumber(counts.affectedPages)}</dd></div>
          </>}
          {scan.elapsedMs > 0 && <div><dt>Elapsed time</dt><dd>{formatDuration(scan.elapsedMs)}</dd></div>}
        </dl>
        {scan.status !== 'draft' && (counts.running > 0 || counts.pending > 0) && (
          <p className="scan-queue">{formatNumber(counts.running)} running · {formatNumber(counts.pending)} queued</p>
        )}
        {incompleteCount > 0 && (
          <div className="incomplete-checks">
            <h3>{formatNumber(incompleteCount)} incomplete checks</h3>
            <ul>{incomplete.map(({ key, label }) => (
              <li key={key}><button type="button" className="button-link coverage-filter" onClick={() => showIncomplete(key)}>
                {formatNumber(counts[key])} {label}
              </button></li>
            ))}</ul>
            {counts.partial > 0 && <p>Partly checked pages may have findings, but some content could not be checked.</p>}
          </div>
        )}
        <div className="progress-footer button-row">
          {scan.status === 'draft' && <button className="button primary small" disabled={!!busy} onClick={() => onScanAction('start')}><Play size={14} />Start scan</button>}
          {scan.status === 'running' && <button className="button secondary small" disabled={!!busy} onClick={() => onScanAction('pause')}><Pause size={14} />Pause</button>}
          {scan.status === 'paused' && <button className="button primary small" disabled={!!busy} onClick={() => onScanAction('resume')}><Play size={14} />Resume</button>}
          {configurable && <button className="button ghost small" disabled={!!busy} onClick={() => onScanAction('cancel')}>Cancel scan</button>}
          {showFindings && <button className={`button ${configurable ? 'secondary' : 'primary'} small`} onClick={onFindings}>View findings<ArrowRight size={14} /></button>}
          {!configurable && scan.http404CheckCount > 0 && (
            <button type="button" className="button secondary small" disabled={!!busy} onClick={onRecheckNotFound}>
              <RefreshCw size={14} aria-hidden="true" />
              {scan.http404CheckCount === 1 ? 'Recheck 1 HTTP 404 check' : `Recheck all ${formatNumber(scan.http404CheckCount)} HTTP 404 checks`}
            </button>
          )}
        </div>
        {configurable && visible && <ScanSettings scan={scan} disabled={!!busy} onChange={onSpeedChoice} />}
      </section>

      <section className="panel page-checks-panel" aria-labelledby="page-checks-title">
        <div className="table-heading">
          <div>
            <h2 id="page-checks-title" tabIndex={-1} ref={checksTitle}>Page checks</h2>
            <p>Select checks to recheck a specific group of pages.</p>
          </div>
          <div className="page-check-actions">
            <div className="view-toggle" role="group" aria-label="Page checks view">
              <button aria-pressed={checkView === 'table'} onClick={() => setCheckView('table')}><List size={15} />Table</button>
              <button aria-pressed={checkView === 'folders'} onClick={() => setCheckView('folders')}><Folder size={15} />Folders</button>
            </div>
            {selected.length > 0 && (
              <button className="button secondary small" disabled={!!busy} onClick={() => onRecheck(selected)}>
                <RefreshCw size={14} />Recheck {formatNumber(selected.length)} selected
              </button>
            )}
          </div>
        </div>
        <div className="filter-bar">
          <SearchBox placeholder="Search pages…" value={search} onChange={value => { setSearch(value); setPage(1); }} />
          <label className="select-field">
            <span className="sr-only">Filter by check status</span>
            <select value={status} onChange={event => filterStatus(event.target.value)}>
              <option value="">All statuses</option>
              {statuses.map(value => <option key={value} value={value}>{statusLabel(value)}</option>)}
            </select>
          </label>
          {checkView === 'table' && current && <span className="result-count">{formatNumber(current.total)} {current.total === 1 ? 'check' : 'checks'}</span>}
        </div>
        {checkView === 'folders' ? visible && (
          <FolderChecks scanId={scan.id} running={scan.status === 'running'} search={search} status={status}
            selectedChecks={selected} onSelect={select} onDetail={onDetail} />
        ) : <>
          {failed && <p className="inline-warning" role="alert">Could not load page checks. Retrying…</p>}
          {!current && !failed && <p className="loading-line" role="status">Loading page checks…</p>}
          {current?.items.length === 0 && <p className="empty-inline">No page checks match. Try another search or status.</p>}
          {current && current.items.length > 0 && <>
            <div className="table-scroll">
              <table className="checks-table">
                <thead>
                  <tr>
                    <th scope="col" className="checkbox-cell">
                      <input ref={selectAll} type="checkbox" aria-label="Select all checks on this page"
                        checked={selectedCount === current.items.length}
                        onChange={event => select(current.items.map(item => item.id), event.target.checked)} />
                    </th>
                    <th scope="col">Page</th>
                    <th scope="col" className="check-device">Device</th>
                    <th scope="col" className="check-status">Status</th>
                    <th scope="col" className="check-count">Issues</th>
                    <th scope="col" className="check-count">To review</th>
                  </tr>
                </thead>
                <tbody>
                  {current.items.map(check => (
                    <tr key={check.id}>
                      <td><input type="checkbox" aria-label={`Select ${check.url} ${check.device}`}
                        checked={selected.includes(check.id)} onChange={event => select([check.id], event.target.checked)} /></td>
                      <td className="url-cell">
                        <button type="button" onClick={() => onDetail(check)}>{check.title || check.url}</button>
                        {check.title && <small>{check.url}</small>}
                        <small className="check-mobile-meta">
                          {deviceLabel(check.device)} · {formatNumber(check.violationCount)} {check.violationCount === 1 ? 'issue' : 'issues'} · {formatNumber(check.reviewCount)} to review
                        </small>
                      </td>
                      <td className="check-device">{deviceLabel(check.device)}</td>
                      <td><Status value={check.status} /></td>
                      <td className="check-count">{formatNumber(check.violationCount)}</td>
                      <td className="check-count">{formatNumber(check.reviewCount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} total={current.total} onChange={setPage} />
          </>}
        </>}
      </section>
    </>
  );
}
