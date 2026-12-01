import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CircleAlert, FileSearch, Layers3, Loader2, RefreshCw } from 'lucide-react';
import './scans.css';
import type { Comparison, Scan } from '../shared/types';
import { Status, Pagination, formatDate, formatNumber, PAGE_SIZE } from './ui';

type Props = {
  scans: Scan[];
  scan: Scan;
  visible: boolean;
  busy: string;
  onSelect: (id: string) => void;
  onFindings: () => void;
  onRecheck: () => void;
  onCompare: (baselineId: string) => Promise<Comparison | undefined>;
};
const changeLabels: Record<Comparison['entries'][number]['change'], string> = {
  new: 'New', persistent: 'Still detected', 'no-longer-detected': 'No longer detected', 'coverage-changed': 'Coverage changed'
};

export default function ScanHistory({ scans, scan, visible, busy, onSelect, onFindings, onRecheck, onCompare }: Props) {
  const [baseline, setBaseline] = useState('');
  const [comparison, setComparison] = useState<Comparison>();
  const [comparisonPage, setComparisonPage] = useState(1);
  const [coveragePage, setCoveragePage] = useState(1);
  const [comparing, setComparing] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const historyList = useRef<HTMLDivElement>(null);
  const selectedItem = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    request.current += 1;
    setBaseline(''); setComparison(undefined); setError(''); setComparing(false);
    setComparisonPage(1); setCoveragePage(1);
    return () => { request.current += 1; };
  }, [scan.id]);

  useEffect(() => {
    const list = historyList.current;
    const selected = selectedItem.current;
    if (!visible || !list || !selected) return;
    const viewport = list.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }, [scan.id, visible]);

  const compare = async () => {
    const id = ++request.current;
    setComparing(true); setError(''); setComparison(undefined);
    try {
      const result = await onCompare(baseline);
      if (request.current === id) { setComparison(result); setComparisonPage(1); setCoveragePage(1); }
    } catch (caught) {
      if (request.current === id) setError(caught instanceof Error ? caught.message : 'Could not compare these scans. Please try again.');
    } finally { if (request.current === id) setComparing(false); }
  };
  const alternatives = scans.filter(item => item.id !== scan.id);
  const disabled = Boolean(busy) || comparing;
  return <div className="scan-history">
    <section className="panel saved-scans-panel" aria-label="Saved scans">
      <div className="table-heading"><h2>Saved scans</h2><span className="muted">{formatNumber(scans.length)} {scans.length === 1 ? 'scan' : 'scans'}</span></div>
      <div className="history-list" ref={historyList}>{scans.map(item => <button
        type="button" className={`history-item ${scan.id === item.id ? 'selected' : ''}`}
        key={item.id} ref={scan.id === item.id ? selectedItem : undefined}
        aria-pressed={scan.id === item.id} onClick={() => onSelect(item.id)}
      >
        <span className="history-copy"><strong>{item.name}</strong><small>{item.source}</small><span>{formatDate(item.createdAt)} · {formatNumber(item.pageCount)} {item.pageCount === 1 ? 'page' : 'pages'}</span></span>
        <Status value={item.status} />
        <span className="history-metric"><strong>{formatNumber(item.counts.affectedPages)}</strong><small>pages with findings</small></span>
        <span className="history-selected">{scan.id === item.id ? <><Check size={16} aria-hidden="true" /> Selected</> : <><span className="sr-only">Select scan</span><ArrowRight size={17} aria-hidden="true" /></>}</span>
      </button>)}</div>
    </section>
    <section className="panel selected-scan-panel" aria-labelledby="selected-scan-heading">
      <div className="table-heading"><div><h2 id="selected-scan-heading">{scan.name}</h2></div><Status value={scan.status} /></div>
      <div className="selected-scan-context"><p>{scan.source}</p><span>{formatDate(scan.createdAt)} · {formatNumber(scan.pageCount)} {scan.pageCount === 1 ? 'page' : 'pages'}</span></div>
      <div className="selected-scan-actions">
        <button type="button" className="button primary" onClick={onFindings}><FileSearch size={16} />View findings</button>
        <button type="button" className="button secondary" disabled={disabled} onClick={onRecheck}><RefreshCw size={16} />Recheck all pages</button>
      </div>
      {alternatives.length > 0 && <div className="history-comparison">
        <h3>Compare with another scan</h3>
        <div className="compare-controls"><label className="field-label" htmlFor="baseline">Compare against
          <select id="baseline" value={baseline} disabled={disabled} onChange={event => { request.current += 1; setBaseline(event.target.value); setComparison(undefined); setError(''); }}>
            <option value="">Choose a scan…</option>{alternatives.map(item => <option value={item.id} key={item.id}>{item.name} · {formatDate(item.createdAt)}</option>)}
          </select>
        </label><button type="button" className="button secondary" disabled={!baseline || disabled} onClick={() => void compare()}>{comparing ? <Loader2 size={16} className="spin" /> : <Layers3 size={16} />}{comparing ? 'Comparing…' : 'Compare scans'}</button></div>
        {error && <p className="alert error" role="alert">{error}</p>}
        {comparison && <div className="comparison-results" aria-live="polite">
          {!comparison.compatible ? <div className="alert warning"><CircleAlert size={18} /><div><strong>These scans use different settings.</strong><p>{comparison.reason}</p><p>Choose scans with the same devices, browser, audit version and page settings for a reliable comparison.</p></div></div> : <>
            <dl className="comparison-stats"><div><dt>New</dt><dd>{formatNumber(comparison.totals.new)}</dd></div><div><dt>Still detected</dt><dd>{formatNumber(comparison.totals.persistent)}</dd></div><div><dt>No longer detected</dt><dd>{formatNumber(comparison.totals.noLongerDetected)}</dd></div><div><dt>Coverage changed</dt><dd>{formatNumber(comparison.totals.coverageChanged)}</dd></div></dl>
            {comparison.entries.length > 0 ? <><div className="table-scroll"><table><caption className="sr-only">Finding changes from the baseline to {scan.name}</caption><thead><tr><th scope="col">Page / device</th><th scope="col">Rule</th><th scope="col">Change</th><th scope="col">Before</th><th scope="col">After</th></tr></thead><tbody>{comparison.entries.slice((comparisonPage - 1) * PAGE_SIZE, comparisonPage * PAGE_SIZE).map((entry, index) => <tr key={`${entry.url}-${entry.device}-${entry.ruleId}-${index}`}><td className="url-cell">{entry.url}<small>{entry.device === 'desktop' ? 'Desktop' : 'Mobile'}</small></td><td>{entry.ruleId}<small>{entry.kind === 'violation' ? 'Issue' : 'Needs review'} · {entry.category === 'wcag' ? 'WCAG' : 'Best practice'}</small></td><td><span className={`badge ${entry.change}`}>{changeLabels[entry.change]}</span></td><td>{formatNumber(entry.before)}</td><td>{formatNumber(entry.after)}</td></tr>)}</tbody></table></div><Pagination page={comparisonPage} total={comparison.entries.length} onChange={setComparisonPage} /></> : <p className="empty-inline">Neither scan has finding occurrences to compare.</p>}
            <p className="field-help comparison-note">“No longer detected” means the rule was absent from a later comparable check. It does not confirm that an issue is fixed.</p>
          </>}
          {comparison.coverageChanges.length > 0 && <><div className="coverage-heading"><h3>Page check coverage changes</h3><p>These checks could not be compared. They are not counted as fixed.</p></div><div className="table-scroll"><table><caption className="sr-only">Page check coverage changes</caption><thead><tr><th scope="col">Page / device</th><th scope="col">Before status</th><th scope="col">After status</th></tr></thead><tbody>{comparison.coverageChanges.slice((coveragePage - 1) * PAGE_SIZE, coveragePage * PAGE_SIZE).map((entry, index) => <tr key={`${entry.url}-${entry.device}-${index}`}><td className="url-cell">{entry.url}<small>{entry.device === 'desktop' ? 'Desktop' : 'Mobile'}</small></td><td><Status value={entry.before} /></td><td><Status value={entry.after} /></td></tr>)}</tbody></table></div><Pagination page={coveragePage} total={comparison.coverageChanges.length} onChange={setCoveragePage} /></>}
        </div>}
      </div>}
    </section>
  </div>;
}
