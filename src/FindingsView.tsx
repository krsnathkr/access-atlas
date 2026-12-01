import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, Loader2, Monitor, ShieldAlert, Smartphone, X } from 'lucide-react';
import type { Finding, FindingGroup, FindingPage, FindingPreview, Paged, Scan } from '../shared/types';
import { contrastReviewReason, findingExplanation, isContrastReview } from '../shared/findingExplanations.js';
import { Pagination, SearchBox } from './ui';
import './findings.css';

const size = 20;
const empty = <T,>(): Paged<T> => ({ items: [], total: 0, page: 1, pageSize: size });
const params = (values: Record<string, string | number>) => new URLSearchParams(
  Object.entries(values).filter(([, value]) => value !== '').map(([key, value]) => [key, String(value)])
).toString();

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, { signal });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Could not load findings. Please try again.');
  return response.json();
}

function Pager({ data, onChange }: { data: Paged<unknown>; onChange: (page: number) => void }) {
  return <Pagination page={data.page} size={data.pageSize} total={data.total} onChange={onChange} />;
}

function stamp(value?: string) { return value ? new Date(value).toLocaleString() : 'Not available'; }
const affectedPageLabel = (count: number) => count === 1 ? 'affected page' : 'affected pages';

// A template never executes or displays the saved markup. Only short plain text is used.
function elementName(html: string): string {
  if (!html) return 'Page element';
  const template = document.createElement('template');
  template.innerHTML = html;
  const element = template.content.firstElementChild;
  if (!element) return 'Page element';
  const names: Record<string, string> = {
    A: 'Link', BUTTON: 'Button', IFRAME: 'Embedded content', IMG: 'Image', INPUT: 'Form field',
    LABEL: 'Label', SELECT: 'Dropdown', TABLE: 'Table', TEXTAREA: 'Text field', VIDEO: 'Video'
  };
  const kind = /^H[1-6]$/.test(element.tagName) ? 'Heading' : names[element.tagName] ?? 'Page element';
  const text = kind === 'Page element' ? '' : element.textContent;
  const name = (element.getAttribute('aria-label') || element.getAttribute('alt') || text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return name ? `${kind} “${name}”` : kind;
}

export function VisualPreview({ finding }: { finding: Finding }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<FindingPreview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const explanation = findingExplanation(finding.ruleId, finding.kind);
  const reviewReason = isContrastReview(finding) ? contrastReviewReason(finding) : '';
  const close = () => {
    dialog.current?.close();
    opener.current?.focus({ preventScroll: true });
    setOpen(false);
    setResult(null);
  };

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true); setError(''); setResult(null);
    fetch(`/api/scans/${finding.scanId}/findings/${finding.id}/preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: controller.signal
    }).then(async response => {
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'The preview could not be loaded. Please try again.');
      }
      return response.json() as Promise<FindingPreview>;
    }).then(value => { if (!controller.signal.aborted) setResult(value); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, finding.id, finding.scanId, attempt]);

  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, [open]);

  return <>
    <button className="button primary small" ref={opener} onClick={() => setOpen(true)}>Show on page</button>
    {open && <dialog className="detail-dialog visual-dialog" ref={dialog} aria-labelledby="visual-title"
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }}
    >
        <div className="dialog-heading">
          <div><h2 id="visual-title">See this finding on the page</h2><p className="field-help">{finding.device === 'desktop' ? 'Desktop' : 'Mobile'} preview</p></div>
          <button className="icon-button" onClick={close} aria-label="Close visual preview"><X size={21} /></button>
        </div>
        <p>The current page may look different from the page when it was scanned.</p>
        <a className="dialog-url" href={finding.url} target="_blank" rel="noreferrer">Open current page <ExternalLink size={13} /></a>
        {loading && <p role="status"><Loader2 className="spin" size={16} /> Loading preview…</p>}
        {error && <div className="alert error" role="alert"><p>{error}</p><button className="button secondary small" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>}
        {result && <>
          <p role="status">{result.message}</p>
          <div className="visual-layout">
            <div>
              {result.image && <p className="field-help"><strong>Current page</strong> · Captured {stamp(result.capturedAt)}</p>}
              {result.image && <div className="visual-image" style={{ aspectRatio: `${result.image.width} / ${result.image.height}` }}>
                <img src={result.image.dataUrl} alt={`Current ${finding.device} view of ${finding.url}${result.status === 'highlighted' ? ', with the finding outlined' : ''}`} />
                {result.highlight && <span aria-hidden="true" className="visual-highlight" style={{ left: `${result.highlight.x / result.image.width * 100}%`, top: `${result.highlight.y / result.image.height * 100}%`, width: `${result.highlight.width / result.image.width * 100}%`, height: `${result.highlight.height / result.image.height * 100}%` }} />}
              </div>}
            </div>
            <div className="visual-guidance">
              <p><strong>{explanation?.title || finding.help}</strong>{finding.kind === 'review' && <> <span className="badge">Needs review</span></>}</p>
              {result.status !== 'page-level' && <p>{elementName(finding.html)}</p>}
              {reviewReason ? <p><strong>Recorded reason</strong><br />{reviewReason}</p> : <p>{explanation?.impact || finding.description}</p>}
              <p><strong>What to check</strong><br />{explanation?.check || finding.help}</p>
              <p className="field-help">Original scan · {stamp(result.scannedAt)}</p>
              <details><summary>Technical target</summary><p>Selector: {finding.selector || 'Entire page'}{finding.frame.length ? ` · Frame: ${finding.frame.join(' → ')}` : ''}</p></details>
            </div>
          </div>
        </>}
    </dialog>}
  </>;
}

function Occurrences({ scanId, group, url, filters }: { scanId: string; group: FindingGroup; url: string; filters: Record<string, string> }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Paged<Finding>>(empty);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setLoading(true);
    get<Paged<Finding>>(`/scans/${scanId}/findings?${params({ ...filters, groupId: group.id, url, page, pageSize: size })}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scanId, group.id, url, page, filters, retry]);
  return <div className="page-occurrences" aria-busy={loading}>
    {loading && <p className="finding-loading" role="status">Loading page findings…</p>}
    {error && <p role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>Try again</button></p>}
    {data.items.map(item => <article className="visual-occurrence" key={item.id}>
      <div><strong>{item.device === 'desktop' ? 'Desktop' : 'Mobile'}</strong><p>{elementName(item.html)}</p></div>
      <VisualPreview finding={item} />
      <details><summary>Technical details</summary>
        <p><strong>Recorded result</strong><br />{(isContrastReview(item) ? contrastReviewReason(item) : item.failureSummary) || item.description}</p>
        <p><strong>Selector:</strong> <code>{item.selector || '(document)'}</code></p>
        <p><strong>HTML evidence:</strong></p><pre className="code-block">{item.html || 'No HTML snippet available.'}</pre>
        {item.frame.length > 0 && <p>Frame: {item.frame.join(' → ')}</p>}
        {item.guidance && !isContrastReview(item) && <p>{item.guidance}</p>}
        {item.finalUrl !== item.url && <p>Final page: {item.finalUrl}</p>}
      </details>
    </article>)}
    {!loading && <Pager data={data} onChange={setPage} />}
  </div>;
}

function Filter({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[] }) {
  return <label className="select-field"><span className="sr-only">{label}</span>
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

export default function FindingsView({ scan }: { scan: Scan }) {
  const [groups, setGroups] = useState<FindingGroup[]>([]);
  const [groupId, setGroupId] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [category, setCategory] = useState('');
  const [impact, setImpact] = useState('');
  const [groupPage, setGroupPage] = useState(1);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState<Paged<FindingPage>>(empty);
  const [expanded, setExpanded] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [pagesLoading, setPagesLoading] = useState(false);
  const issueTitle = useRef<HTMLHeadingElement>(null);
  const lastIssue = useRef('');
  const hasFilters = Boolean(search || kind || category || impact);
  const clearFilters = () => { setSearch(''); setKind(''); setCategory(''); setImpact(''); };
  const filters = useMemo(() => ({ search, kind, category, impact }), [search, kind, category, impact]);
  const group = groups.find(item => item.id === groupId);
  const explanation = group && findingExplanation(group.ruleId, group.kind);

  useEffect(() => {
    if (groupId) issueTitle.current?.focus();
  }, [groupId]);

  useEffect(() => { setGroupId(''); setGroupPage(1); setPage(1); setExpanded(''); }, [scan.id, filters]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setError(''); setGroupsLoading(true);
    const load = async () => {
      try {
        const value = await get<FindingGroup[]>(`/scans/${scan.id}/groups?${params(filters)}`, controller.signal);
        if (!controller.signal.aborted) setGroups(value);
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)); }
      finally { if (!controller.signal.aborted) { setGroupsLoading(false); if (scan.status === 'running') timer = setTimeout(load, 3500); } }
    };
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [scan.id, scan.status, filters, retry]);
  useEffect(() => {
    if (!groupId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setError(''); setPages(empty()); setPagesLoading(true);
    const load = async () => {
      try {
        const value = await get<Paged<FindingPage>>(`/scans/${scan.id}/groups/${encodeURIComponent(groupId)}/pages?${params({ ...filters, page, pageSize: size })}`, controller.signal);
        if (!controller.signal.aborted) setPages(value);
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : String(error)); }
      finally { if (!controller.signal.aborted) { setPagesLoading(false); if (scan.status === 'running') timer = setTimeout(load, 4000); } }
    };
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [scan.id, scan.status, groupId, page, filters, retry]);

  return <div className="findings-workspace">
    <section className="panel">
      <div className={group ? 'table-heading has-issue' : 'table-heading'}>
        <div><h2 ref={issueTitle} tabIndex={-1}>{group ? explanation?.title || group.help : 'Issue types'}</h2>
          {!group && <p>Open an issue type to see the affected pages.</p>}
          {group && <p>{group.pageCount.toLocaleString()} {affectedPageLabel(group.pageCount)} · {group.kind === 'review' ? 'Needs review' : 'Issue'}</p>}
        </div>
        {group ? <button className="button secondary small" onClick={() => {
          setGroupId(''); setExpanded('');
          requestAnimationFrame(() => document.getElementById(lastIssue.current)?.focus());
        }}><ArrowLeft size={14} />All issue types</button> : !groupsLoading && groups.length > 0 && <span className="field-help">{groups.length.toLocaleString()} results</span>}
      </div>
      {!group && <div className="filter-bar finding-filters">
        <SearchBox placeholder="Search findings…" value={search} onChange={setSearch} />
        <Filter label="Finding type" value={kind} onChange={setKind} options={[{ value: '', label: 'All findings' }, { value: 'violation', label: 'Issues' }, { value: 'review', label: 'Needs review' }]} />
        <details className="finding-more-filters"><summary>More filters{(category || impact) ? ' · active' : ''}</summary><div>
        <Filter label="Finding category" value={category} onChange={setCategory} options={[{ value: '', label: 'All categories' }, { value: 'wcag', label: 'WCAG' }, { value: 'best-practice', label: 'Best practice' }]} />
        <Filter label="Impact" value={impact} onChange={setImpact} options={[{ value: '', label: 'All impacts' }, ...['critical', 'serious', 'moderate', 'minor', 'unknown'].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }))]} />
        </div></details>
        {hasFilters && <button className="button ghost small" onClick={clearFilters}>Clear filters</button>}
      </div>}
      {error && <p className="folder-error" role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>Try again</button></p>}
      {!group ? <div className="finding-groups" aria-busy={groupsLoading}>
        {groupsLoading && !groups.length && <p className="finding-loading" role="status">Loading findings…</p>}
        {groups.slice((groupPage - 1) * size, groupPage * size).map(item => <button className="finding-group" id={`issue-type-${encodeURIComponent(item.id)}`} key={item.id} onClick={event => {
          lastIssue.current = event.currentTarget.id;
          setGroupId(item.id); setPage(1);
        }}>
          <span className={`finding-issue-icon ${item.impact}`} aria-hidden="true"><ShieldAlert size={20} /></span><span className="finding-group-copy"><span className="finding-group-title">{findingExplanation(item.ruleId, item.kind)?.title || item.help}</span><span className="finding-group-meta"><span className={`finding-severity ${item.impact}`}>{item.impact[0].toUpperCase() + item.impact.slice(1)}</span><span>{item.kind === 'review' ? 'Needs review' : 'Issue'}</span><span>{item.category === 'wcag' ? 'WCAG' : 'Best practice'}</span></span></span>
          <span className="finding-total"><strong>{item.pageCount.toLocaleString()}</strong><span>{affectedPageLabel(item.pageCount)}</span></span><ChevronRight size={18} />
        </button>)}
        {!groups.length && !groupsLoading && !error && <p className="empty-inline">{hasFilters ? 'No findings match these filters.' : scan.status === 'running' ? 'Results appear as checks finish.' : scan.status === 'draft' ? 'Start the scan to see findings here.' : 'No findings were recorded in this scan.'}</p>}
        <Pagination page={groupPage} total={groups.length} size={size} onChange={next => {
          setGroupPage(next);
          issueTitle.current?.focus();
        }} />
      </div> : <div className="affected-pages">
        <div className="finding-explanation"><p><strong>{isContrastReview(group) ? 'Scan result' : 'Why it matters'}</strong><br />{explanation?.impact || group.description}</p><p><strong>What to check</strong><br />{explanation?.check || group.help}</p>
          <details><summary>Rule details</summary><p>{group.occurrences.toLocaleString()} occurrences · {group.category === 'wcag' ? `WCAG ${group.wcag.join(', ')}` : 'Best practice'} · {group.ruleId}</p><a href={group.helpUrl} target="_blank" rel="noreferrer">Rule documentation <ExternalLink size={12} /></a></details>
        </div>
        <h3>Affected pages <span className="finding-page-count">{group.pageCount.toLocaleString()}</span></h3>
        {pagesLoading && !pages.items.length && <p className="finding-loading" role="status">Loading affected pages…</p>}
        {pages.items.map(item => <div className="affected-page" key={item.url}>
          <button className="affected-page-toggle" aria-expanded={expanded === item.url} onClick={() => setExpanded(expanded === item.url ? '' : item.url)}>
            <span><strong>{item.title || item.url}</strong>{item.title && <small>{item.url}</small>}</span>
            <span className="page-devices">{item.devices.desktop !== undefined && <span><Monitor size={14} /> Desktop</span>}{item.devices.mobile !== undefined && <span><Smartphone size={14} /> Mobile</span>}</span>
            <ChevronRight size={17} className={expanded === item.url ? 'folder-expanded' : ''} />
          </button>
          {expanded === item.url && <Occurrences key={item.url} scanId={scan.id} group={group} url={item.url} filters={filters} />}
        </div>)}
        {!pages.items.length && !pagesLoading && !error && <p className="empty-inline">No affected pages match these filters.</p>}
        {!pagesLoading && <Pager data={pages} onChange={next => { setPage(next); setExpanded(''); }} />}
      </div>}
    </section>
  </div>;
}
