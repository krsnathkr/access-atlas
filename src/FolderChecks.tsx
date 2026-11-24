import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronLeft, ChevronRight, FileText, Folder, Globe2, Loader2, Monitor, RotateCw, Smartphone } from 'lucide-react';
import type { PageCheck } from '../shared/types';
import { Status, deviceLabel } from './ui';
import { buildPageFolders, findPageFolder, pageFolderBreadcrumbs, type PageFolder } from './pageFolders';

function Selection({ ids, selected, onSelect, label }: { ids: string[]; selected: Set<string>; onSelect: (ids: string[], checked: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const count = ids.filter(id => selected.has(id)).length;
  useEffect(() => { if (ref.current) ref.current.indeterminate = count > 0 && count < ids.length; }, [count, ids.length]);
  return <input ref={ref} type="checkbox" aria-label={label} checked={ids.length > 0 && count === ids.length} disabled={!ids.length} onChange={event => onSelect(ids, event.target.checked)} />;
}
function allChecks(folder: PageFolder): PageCheck[] { return [...folder.pages.flatMap(page => page.checks), ...folder.folders.flatMap(allChecks)]; }

export default function FolderChecks({ scanId, running, search, status, selectedChecks, onSelect, onDetail }: { scanId: string; running: boolean; search: string; status: string; selectedChecks: string[]; onSelect: (ids: string[], checked: boolean) => void; onDetail: (check: PageCheck) => void }) {
  const [checks, setChecks] = useState<PageCheck[]>([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [folderId, setFolderId] = useState('root'); const [pageNumber, setPageNumber] = useState(1);
  const [reload, setReload] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useEffect(() => { setChecks([]); setLoading(true); setFolderId('root'); setExpanded(new Set()); }, [scanId]);
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    setError('');
    let supportsFolders = true;
    const load = async () => {
      try {
        let data: PageCheck[];
        // Older running services can supply the same inventory through their paged API.
        // This lets the interface update without restarting an active scan.
        const response = supportsFolders ? await fetch(`/api/scans/${scanId}/folder-checks`, { signal: controller.signal }) : null;
        if (response?.ok && response.headers.get('content-type')?.includes('application/json')) data = await response.json();
        else {
          if (response && !response.ok && response.status !== 404) throw new Error('Could not load the page folders.');
          supportsFolders = false;
          const fetchPage = async (page: number): Promise<{ items: PageCheck[]; total: number; pageSize: number }> => {
            const result = await fetch(`/api/scans/${scanId}/checks?page=${page}&pageSize=200`, { signal: controller.signal });
            if (!result.ok) throw new Error('Could not load the page folders.');
            return result.json();
          };
          const first = await fetchPage(1); data = first.items;
          const pages = Math.ceil(first.total / first.pageSize);
          for (let page = 2; page <= pages; page += 4) {
            const batch = await Promise.all(Array.from({ length: Math.min(4, pages - page + 1) }, (_, i) => fetchPage(page + i)));
            data.push(...batch.flatMap(result => result.items));
          }
        }
        if (!controller.signal.aborted) { setChecks(data); setError(''); }
      } catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : String(caught)); }
      finally { if (!controller.signal.aborted) { setLoading(false); if (running) timer = setTimeout(load, supportsFolders ? 15000 : 30000); } }
    };
    void load(); return () => { controller.abort(); clearTimeout(timer); };
  }, [scanId, running, reload]);
  const root = useMemo(() => buildPageFolders(checks), [checks]);
  // Build the hierarchy from every URL before applying filters so page placement stays consistent.
  const filteredRoot = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filter = (folder: PageFolder): PageFolder => {
      const folders = folder.folders.map(filter).filter(folder => folder.checkCount > 0);
      const pages = folder.pages.map(page => ({ ...page, checks: page.checks.filter(check => (!status || check.status === status) && (!term || `${check.url} ${check.title || ''}`.toLowerCase().includes(term))) })).filter(page => page.checks.length > 0);
      return { ...folder, folders, pages, pageCount: pages.length + folders.reduce((n, f) => n + f.pageCount, 0), checkCount: pages.reduce((n, p) => n + p.checks.length, 0) + folders.reduce((n, f) => n + f.checkCount, 0) };
    };
    return filter(root);
  }, [root, search, status]);
  // A single website opens directly at its URL root; multiple sites stay separated by origin.
  const base = filteredRoot.folders.length === 1 && root.folders.length === 1 ? filteredRoot.folders[0] : filteredRoot;
  const current = findPageFolder(filteredRoot, folderId) || base;
  const folder = current.id === 'root' ? base : current;
  const breadcrumbs = pageFolderBreadcrumbs(root, folder.id).filter(crumb => crumb.id !== 'root' && crumb.id !== base.id);
  const entries = [...folder.folders.map(item => ({ kind: 'folder' as const, item })), ...folder.pages.map(item => ({ kind: 'page' as const, item }))];
  const totalPages = Math.max(1, Math.ceil(entries.length / 50)); const currentPage = Math.min(pageNumber, totalPages);
  const selected = useMemo(() => new Set(selectedChecks), [selectedChecks]);
  useEffect(() => { setPageNumber(1); }, [folderId, search, status]);
  const navigate = (id: string) => { setFolderId(id); setExpanded(new Set()); };
  if (loading) return <div className="loading-inline" role="status"><Loader2 size={18} className="spin" />Organizing pages into folders…</div>;

  return <div className="folder-browser">
    {error && <div className="folder-error alert error" role="alert"><span>{error}{checks.length > 0 ? ' Showing the last loaded pages.' : ' Try loading the pages again.'}</span><button className="button secondary small" onClick={() => { if (!checks.length) setLoading(true); setReload(value => value + 1); }}><RotateCw size={14} /> Retry</button></div>}
    <div className="folder-location"><nav aria-label="Page folder location"><button onClick={() => navigate(base.id)} aria-current={folder.id === base.id ? 'location' : undefined}><Globe2 size={15} /><span>{base.id === 'root' ? 'All websites' : 'Website root'}</span></button>{breadcrumbs.map((crumb) => <span key={crumb.id}><ChevronRight size={13} aria-hidden="true" /><button aria-current={crumb.id === folder.id ? 'location' : undefined} onClick={() => navigate(crumb.id)}>{crumb.label === 'root' ? 'All websites' : crumb.label}</button></span>)}</nav><span>{folder.pageCount.toLocaleString()} {folder.pageCount === 1 ? 'page' : 'pages'} · {folder.checkCount.toLocaleString()} {folder.checkCount === 1 ? 'check' : 'checks'}</span></div>
    <div className="table-scroll"><table className="folder-table"><thead><tr><th scope="col" className="checkbox-cell"><Selection ids={allChecks(folder).map(c => c.id)} selected={selected} onSelect={onSelect} label="Select all checks in this folder" /></th><th scope="col" aria-sort="ascending">Page or folder <ArrowUp size={12} aria-hidden="true" /></th><th scope="col">Contents / status</th></tr></thead><tbody>{entries.slice((currentPage - 1) * 50, currentPage * 50).map(entry => {
      if (entry.kind === 'folder') { const item = entry.item; return <tr key={item.id}><td><Selection ids={allChecks(item).map(c => c.id)} selected={selected} onSelect={onSelect} label={`Select folder ${item.label}`} /></td><th scope="row" className="folder-entry-cell"><button className="folder-name" aria-label={`Open folder ${item.label}`} onClick={() => navigate(item.id)}><Folder className="folder-glyph" size={21} /><span>{item.label}</span><ChevronRight className="folder-row-chevron" size={16} aria-hidden="true" /></button></th><td className="muted">{item.pageCount.toLocaleString()} {item.pageCount === 1 ? 'page' : 'pages'}</td></tr>; }
      const item = entry.item; const open = expanded.has(item.id);
      return <FolderPage key={item.id} page={item} open={open} selected={selected} onSelect={onSelect} onDetail={onDetail} onToggle={() => setExpanded(previous => { const next = new Set(previous); if (open) next.delete(item.id); else next.add(item.id); return next; })} />;
    })}</tbody></table></div>
    {!error && entries.length === 0 && <p className="empty-inline">{search || status ? 'No pages match these filters. Try another search or status.' : 'No pages are available in this scan yet.'}</p>}
    {totalPages > 1 && <div className="pagination"><span>{entries.length.toLocaleString()} items</span><div><button className="icon-button" aria-label="Previous folder page" disabled={currentPage <= 1} onClick={() => setPageNumber(currentPage - 1)}><ChevronLeft size={17} /></button><span>Page {currentPage} of {totalPages}</span><button className="icon-button" aria-label="Next folder page" disabled={currentPage >= totalPages} onClick={() => setPageNumber(currentPage + 1)}><ChevronRight size={17} /></button></div></div>}
  </div>;
}
function FolderPage({ page, open, selected, onSelect, onDetail, onToggle }: { page: ReturnType<typeof buildPageFolders>['pages'][number]; open: boolean; selected: Set<string>; onSelect: (ids: string[], checked: boolean) => void; onDetail: (check: PageCheck) => void; onToggle: () => void }) {
  return <><tr>
    <td><Selection ids={page.checks.map(c => c.id)} selected={selected} onSelect={onSelect} label={`Select page ${page.url}`} /></td>
    <th scope="row" className="folder-entry-cell"><button className="folder-name" aria-expanded={open} onClick={onToggle}><FileText className="page-glyph" size={21} /><span>{page.label}<small>{page.checks.find(c => c.title)?.title || page.url}</small><span className="sr-only"> {open ? 'Hide checks' : 'Show checks'}</span></span><ChevronRight size={16} aria-hidden="true" className={`folder-row-chevron ${open ? 'folder-expanded' : ''}`} /></button></th>
    <td className="muted">{page.checks.length} {page.checks.length === 1 ? 'check' : 'checks'}</td>
  </tr>{open && page.checks.map(check => <tr className="folder-device-row" key={check.id}>
    <td><Selection ids={[check.id]} selected={selected} onSelect={onSelect} label={`Select ${check.url} ${check.device}`} /></td>
    <th scope="row" className="folder-entry-cell"><button className="folder-device" aria-label={`${deviceLabel(check.device)} check details for ${check.url}`} onClick={() => onDetail(check)}>{check.device === 'desktop' ? <Monitor size={16} /> : <Smartphone size={16} />}<span>{deviceLabel(check.device)}</span><ChevronRight className="folder-row-chevron" size={16} aria-hidden="true" /></button></th>
    <td><Status value={check.status} /><span className="folder-check-counts">{check.violationCount} {check.violationCount === 1 ? 'issue' : 'issues'} · {check.reviewCount} to review</span></td>
  </tr>)}</>;
}
