import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, CircleAlert, FileText, History, ListChecks, Menu, Plus, X } from 'lucide-react';
import type { Comparison, Finding, Inspection, PageCheck, Scan } from '../shared/types';
import FindingsView from './FindingsView';
import PageDetails from './PageDetails';
import Reports from './Reports';
import ScanHistory from './ScanHistory';
import ScanProgress from './ScanProgress';
import ScanSetup from './ScanSetup';
import { api, formatDate } from './ui';

const views = [
  { id: 'new', label: 'New scan', icon: Plus },
  { id: 'progress', label: 'Scan progress', icon: Activity },
  { id: 'findings', label: 'Findings', icon: ListChecks },
  { id: 'history', label: 'Scan history', icon: History },
  { id: 'reports', label: 'Reports', icon: FileText },
] as const;

type View = typeof views[number]['id'];
type Health = { ok: boolean; browserReady: boolean };
type PageDetail = { check: PageCheck; findings: Finding[] };
type Inspections = { scanId: string; items: Inspection[] | null; error?: string };

export default function App() {
  const [view, setView] = useState<View>('new');
  const [menuOpen, setMenuOpen] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [scans, setScans] = useState<Scan[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [inspections, setInspections] = useState<Inspections | null>(null);
  const [detail, setDetail] = useState<PageDetail | null>(null);

  const titleRef = useRef<HTMLHeadingElement>(null);
  const newTitleRef = useRef<HTMLHeadingElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const moveFocus = useRef(false);
  const refreshId = useRef(0);
  const detailRequest = useRef(0);
  const scan = scans.find(item => item.id === selectedId);
  const title = views.find(item => item.id === view)?.label;
  const showScanPicker = scan && (view === 'progress' || view === 'findings' || view === 'reports');
  const scannerStatus = health?.browserReady ? 'Scanner ready'
    : health ? 'Browser setup needed'
    : loading ? 'Connecting to scanner…' : 'Scanner disconnected';

  function goTo(next: View) {
    detailRequest.current++;
    setMenuOpen(false);
    setError('');
    setNotice('');
    setDetail(null);
    if (view === next) {
      window.scrollTo(0, 0);
      (next === 'new' ? newTitleRef : titleRef).current?.focus({ preventScroll: true });
      return;
    }
    moveFocus.current = true;
    setView(next);
  }

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    window.scrollTo(0, 0);
    (view === 'new' ? newTitleRef : titleRef).current?.focus({ preventScroll: true });
  }, [view]);

  useEffect(() => {
    if (!menuOpen) return;
    navigation.current?.querySelector<HTMLElement>('[aria-current]')?.focus();
    function closeMenu(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButton.current?.focus();
    }
    document.addEventListener('keydown', closeMenu);
    return () => document.removeEventListener('keydown', closeMenu);
  }, [menuOpen]);

  const refresh = useCallback(async () => {
    const id = ++refreshId.current;
    try {
      const [nextHealth, nextScans] = await Promise.all([api<Health>('/health'), api<Scan[]>('/scans')]);
      if (id !== refreshId.current) return;
      setHealth(nextHealth);
      setScans(nextScans);
      setSelectedId(current => nextScans.some(item => item.id === current) ? current : nextScans[0]?.id ?? '');
    } catch {
      if (id === refreshId.current) setHealth(null);
    } finally {
      if (id === refreshId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (!disposed) timer = setTimeout(poll, 3000);
    }
    void poll();
    return () => { disposed = true; refreshId.current++; clearTimeout(timer); };
  }, [refresh]);

  useEffect(() => {
    if (view !== 'reports' || !selectedId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const items = await api<Inspection[]>(`/scans/${selectedId}/inspections`);
        if (!disposed) setInspections({ scanId: selectedId, items });
      } catch {
        if (!disposed) setInspections(current => ({
          scanId: selectedId,
          items: current?.scanId === selectedId ? current.items : null,
          error: 'Could not load page audits. Retrying…',
        }));
      } finally {
        if (!disposed) timer = setTimeout(load, 3500);
      }
    }
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [view, selectedId]);

  async function act(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The request failed. Try again.');
    } finally {
      setBusy('');
    }
  }

  function selectScan(id: string) {
    detailRequest.current++;
    setSelectedId(id);
    setDetail(null);
    setError('');
    setNotice('');
  }

  function openCreatedScan(created: Scan) {
    refreshId.current++;
    setScans(current => [created, ...current.filter(item => item.id !== created.id)]);
    selectScan(created.id);
    goTo('progress');
  }

  async function createScan(inventoryId: string, name: string, start: boolean) {
    let created = false;
    await act('create', async () => {
      const draft = await api<Scan>('/scans', { inventoryId, name: name || undefined });
      created = true;
      openCreatedScan(draft);
      if (start) await api(`/scans/${draft.id}/start`, {});
      await refresh();
    });
    return created;
  }

  async function scanAction(action: 'start' | 'pause' | 'resume' | 'cancel') {
    if (!scan) return;
    await act(action, async () => {
      await api(`/scans/${scan.id}/${action}`, {});
      await refresh();
    });
  }

  async function changeSpeed(value: string) {
    if (!scan) return;
    await act('concurrency', async () => {
      const body = value === 'auto' ? { mode: 'auto' } : { concurrency: Number(value) };
      const updated = await api<Scan>(`/scans/${scan.id}/concurrency`, body, 'PATCH');
      setScans(current => current.map(item => item.id === updated.id ? updated : item));
    });
  }

  async function recheck(selection?: string[] | 404) {
    if (!scan) return;
    await act('recheck', async () => {
      const recheck404 = selection === 404;
      const body = recheck404 ? { httpStatus: selection } : selection ? { checkIds: selection } : {};
      const created = await api<Scan>(`/scans/${scan.id}/recheck`, body);
      openCreatedScan(created);
      if (recheck404) await api(`/scans/${created.id}/start`, {});
      else setNotice('Recheck saved as a draft.');
      await refresh();
    });
  }

  async function showDetail(check: PageCheck) {
    if (busy) return;
    const id = ++detailRequest.current;
    await act('detail', async () => {
      const result = await api<PageDetail>(`/scans/${check.scanId}/checks/${check.id}`);
      if (id === detailRequest.current) setDetail(result);
    });
  }

  async function inspect(checkId: string) {
    if (!scan) return;
    await act('inspect', async () => {
      const audit = await api<Inspection>(`/scans/${scan.id}/inspections`, { checkId });
      setInspections(current => ({
        scanId: scan.id,
        items: [audit, ...(current?.scanId === scan.id ? current.items ?? [] : [])],
      }));
      goTo('reports');
    });
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="app-header">
        <div className="header-inner">
          <a href="/" className="brand" onClick={event => { event.preventDefault(); goTo('new'); }}>
            <img className="brand-mark" src="/access-atlas-mark.png" width={38} height={38} alt="" />
            Access Atlas
          </a>
          <button
            className="icon-button mobile-menu"
            type="button"
            ref={menuButton}
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="main-navigation"
            onClick={() => setMenuOpen(value => !value)}
          >
            {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}<span>{menuOpen ? 'Close' : 'Menu'}</span>
          </button>
          <nav id="main-navigation" className={menuOpen ? 'open' : ''} ref={navigation} aria-label="Main navigation">
            {views.map(({ id, label, icon: Icon }) => (
              <button key={id} className="nav-item" type="button" aria-current={view === id ? 'page' : undefined} onClick={() => goTo(id)}>
                <Icon size={18} strokeWidth={1.8} aria-hidden="true" />{label}
              </button>
            ))}
          </nav>
          <div className="scanner-state" data-state={health?.browserReady ? 'ready' : loading ? 'connecting' : 'unavailable'}>
            <span className="scanner-state-dot" aria-hidden="true" />{scannerStatus}
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1}>
        {view !== 'new' && <div className="page-heading">
          <h1 ref={titleRef} tabIndex={-1}>{title}</h1>
          {showScanPicker && (
            <label className="scan-picker">
              Scan
              <select aria-label="Scan" title={scan.name} value={scan.id} disabled={!!busy} onChange={event => selectScan(event.target.value)}>
                {scans.map(item => <option key={item.id} value={item.id}>{item.name} · {formatDate(item.createdAt)}</option>)}
              </select>
            </label>
          )}
        </div>}

        {!loading && !health && (
          <div className="alert warning app-alert" role="status">
            <CircleAlert size={17} /><p>Scanner disconnected. Reconnecting…</p>
          </div>
        )}
        {health && !health.browserReady && (view === 'new' || view === 'progress') && (
          <div className="alert warning app-alert" role="status">
            <CircleAlert size={17} /><p>The scan browser needs to be installed. Run <code>npm run setup</code> in the Access Atlas folder.</p>
          </div>
        )}
        {error && (
          <div className="alert error app-alert" role="alert">
            <CircleAlert size={17} /><p>{error}</p>
            <button className="icon-button" type="button" aria-label="Dismiss error" onClick={() => setError('')}><X size={17} /></button>
          </div>
        )}
        {notice && (
          <div className="alert success app-alert" role="status">
            <p>{notice}</p>
            <button className="icon-button" type="button" aria-label="Dismiss message" onClick={() => setNotice('')}><X size={17} /></button>
          </div>
        )}

        <div hidden={view !== 'new'}>
          <ScanSetup headingRef={newTitleRef} scans={scans} loading={loading} busy={!!busy} onCreate={createScan}
            onOpenScan={id => { selectScan(id); goTo('progress'); }} onOpenHistory={() => goTo('history')} />
        </div>
        {view !== 'new' && !scan && (loading ? (
          <p className="loading-inline" role="status">Loading scans…</p>
        ) : health && (
          <div className="panel empty-state">
            <h2>No scans yet</h2>
            <p>Add a sitemap to start checking pages.</p>
            <button type="button" className="button primary" onClick={() => goTo('new')}>New scan</button>
          </div>
        ))}
        {scan && <>
          <div hidden={view !== 'progress'}>
            <ScanProgress key={scan.id} scan={scan} visible={view === 'progress'} busy={busy}
              onScanAction={scanAction} onSpeedChoice={changeSpeed} onRecheck={recheck}
              onRecheckNotFound={() => void recheck(404)}
              onFindings={() => goTo('findings')} onDetail={showDetail} />
          </div>
          {view === 'findings' && <FindingsView key={scan.id} scan={scan} />}
          <div hidden={view !== 'history'}>
            <ScanHistory scan={scan} scans={scans} visible={view === 'history'} busy={busy} onSelect={selectScan}
              onFindings={() => goTo('findings')} onRecheck={() => void recheck()}
              onCompare={baselineId => api<Comparison>(`/scans/${scan.id}/compare/${baselineId}`)} />
          </div>
          {view === 'reports' && (
            <Reports scan={scan} inspections={inspections?.scanId === scan.id ? inspections.items : null}
              loadError={inspections?.scanId === scan.id ? inspections.error : undefined} />
          )}
        </>}
      </main>
      {detail && <PageDetails detail={detail} busy={!!busy} onClose={() => setDetail(null)} onInspect={() => { setDetail(null); void inspect(detail.check.id); }} />}
    </div>
  );
}
