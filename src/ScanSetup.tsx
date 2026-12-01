import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { ArrowRight, CircleAlert, ExternalLink, FileCode, History, Link2, ListTree, Loader2, Monitor, Smartphone, Upload, X } from 'lucide-react';
import type { Inventory, Scan } from '../shared/types';
import { api, formatDate, formatNumber, Pagination, Status } from './ui';

type Props = {
  headingRef: Ref<HTMLHeadingElement>;
  scans: Scan[];
  loading: boolean;
  busy: boolean;
  onOpenScan: (id: string) => void;
  onOpenHistory: () => void;
  onCreate: (inventoryId: string, name: string, start: boolean) => Promise<boolean>;
};

const defaultSitemapUrl = 'https://semo.edu/sitemap.xml';
const rowsPerPage = 10;

export default function ScanSetup({ headingRef, scans, loading, busy, onOpenScan, onOpenHistory, onCreate }: Props) {
  const [source, setSource] = useState<'url' | 'file'>('url');
  const [sitemap, setSitemap] = useState(defaultSitemapUrl);
  const [file, setFile] = useState<File | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [page, setPage] = useState(1);
  const [name, setName] = useState('');
  const [reading, setReading] = useState(false);
  const [creation, setCreation] = useState<'draft' | 'start'>();
  const [error, setError] = useState('');
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const recent = scans.slice(0, 3);
  const running = scans.find(item => item.status === 'running');
  if (running && !recent.includes(running)) recent.splice(2, 1, running);

  useEffect(() => {
    if (inventory) previewTitle.current?.focus();
  }, [inventory]);

  function clearPreview() {
    setInventory(null);
    setError('');
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReading(true);
    setError('');
    try {
      let body: { url: string } | { filename: string; xml: string } | { filename: string; base64: string };
      if (source === 'url') {
        body = { url: sitemap.trim() };
      } else if (!file) {
        throw new Error('Choose a sitemap file first.');
      } else if (/\.gz$/i.test(file.name)) {
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(new Error('Could not read this file. Choose it again.'));
          reader.readAsDataURL(file);
        });
        body = { filename: file.name, base64: data };
      } else {
        body = { filename: file.name, xml: await file.text() };
      }
      const result = await api<Inventory>('/inventories', body);
      setPage(1);
      setInventory(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read the sitemap. Check the link or file and try again.');
    } finally {
      setReading(false);
    }
  }

  async function create(start: boolean) {
    if (!inventory) return;
    setCreation(start ? 'start' : 'draft');
    try {
      if (await onCreate(inventory.id, name.trim(), start)) {
        clearPreview();
        setSitemap(defaultSitemapUrl);
        setName('');
        setFile(null);
        if (fileInput.current) fileInput.current.value = '';
      }
    } finally {
      setCreation(undefined);
    }
  }

  const disabled = busy || reading || Boolean(creation);
  return (
    <section className="scan-setup" aria-labelledby="new-scan-title">
      <div className="scan-intro">
        <div className="scan-intro-copy">
          <h1 id="new-scan-title" ref={headingRef} tabIndex={-1}>New scan</h1>
          <p>Import a sitemap to check public pages for accessibility on desktop and mobile.</p>
        </div>
        <div className="scan-map" aria-hidden="true">
          <div className="scan-map-diagram">
            <span className="scan-map-source"><FileCode size={31} strokeWidth={1.5} /></span>
            <span className="scan-map-branch" />
            <span className="scan-map-device scan-map-desktop"><Monitor size={26} strokeWidth={1.5} /></span>
            <span className="scan-map-device scan-map-mobile"><Smartphone size={25} strokeWidth={1.5} /></span>
          </div>
        </div>
      </div>
      <div className="setup-layout">
        <div className="setup-work">
          <section className="panel setup-panel" aria-labelledby="sitemap-source-title">
            <div className="setup-panel-heading">
              <span className="setup-panel-icon" aria-hidden="true"><ListTree size={20} strokeWidth={1.8} /></span>
              <h2 id="sitemap-source-title">Sitemap source</h2>
            </div>
            <div className="tab-switch" role="group" aria-label="Sitemap source">
              <button type="button" aria-pressed={source === 'url'} disabled={disabled} onClick={() => {
                if (source !== 'url') { setSource('url'); clearPreview(); }
              }}><Link2 size={17} aria-hidden="true" />Paste a link</button>
              <button type="button" aria-pressed={source === 'file'} disabled={disabled} onClick={() => {
                if (source !== 'file') { setSource('file'); clearPreview(); }
              }}><Upload size={16} aria-hidden="true" />Upload a file</button>
            </div>
            <form className="sitemap-form" onSubmit={preview}>
              <div className="sitemap-inputs">
                <label className="field-label" hidden={source !== 'url'}>
                  Sitemap URL
                  <span className="sitemap-url-field">
                    <Link2 size={17} aria-hidden="true" />
                    <input
                      type="url" required={source === 'url'} disabled={disabled || source !== 'url'}
                      inputMode="url" autoComplete="url" placeholder="https://example.com/sitemap.xml"
                      value={sitemap} onChange={event => { setSitemap(event.target.value); clearPreview(); }}
                    />
                  </span>
                </label>
                <label className="field-label" hidden={source !== 'file'}>
                  Sitemap file <span className="optional">(.xml or .xml.gz)</span>
                  <input
                    ref={fileInput} type="file" accept=".xml,.gz,application/xml,text/xml,application/gzip"
                    disabled={disabled || source !== 'file'}
                    onChange={event => { setFile(event.target.files?.[0] || null); clearPreview(); }}
                  />
                </label>
              </div>
              <button className="button primary" type="submit" disabled={disabled || (source === 'file' && !file)}>
                {reading && <Loader2 size={16} className="spin" />}
                {reading ? 'Reading sitemap…' : 'Preview pages'}
                {!reading && <ArrowRight size={16} />}
              </button>
            </form>
            {error && (
              <div className="alert error source-error" role="alert">
                <CircleAlert size={17} /><p>{error}</p>
                <button className="icon-button" type="button" aria-label="Dismiss sitemap error" onClick={() => setError('')}><X size={16} /></button>
              </div>
            )}
          </section>
          {inventory && (
            <section className="panel inventory-panel" aria-labelledby="inventory-title">
              <div className="inventory-intro">
                <h2 id="inventory-title" tabIndex={-1} ref={previewTitle}>{formatNumber(inventory.urlCount)} {inventory.urlCount === 1 ? 'page' : 'pages'} found</h2>
                {inventory.urlCount > 0 && <p className="field-help">Each page will be checked on desktop and mobile.</p>}
              </div>
              {inventory.warnings.map((warning, index) => <p className="inline-warning" key={index}><CircleAlert size={16} />{warning}</p>)}
              {inventory.rejected.length > 0 && (
                <details className="inventory-details">
                  <summary>{formatNumber(inventory.rejected.length)} {inventory.rejected.length === 1 ? 'URL excluded' : 'URLs excluded'}</summary>
                  <ul>{inventory.rejected.map((item, index) => <li key={index}><code>{item.url}</code> · {item.reason}</li>)}</ul>
                </details>
              )}
              {inventory.urlCount > 0 && <>
                <div className="scan-create">
                  <label className="field-label">
                    Scan name <span className="optional">(optional)</span>
                    <input value={name} onChange={event => setName(event.target.value)} maxLength={150} disabled={disabled} placeholder="e.g. November website check" />
                  </label>
                  <div className="button-row">
                    <button className="button secondary" type="button" disabled={disabled} onClick={() => void create(false)}>
                      {creation === 'draft' ? 'Saving draft…' : 'Save as draft'}
                    </button>
                    <button className="button primary" type="button" disabled={disabled} onClick={() => void create(true)}>
                      {creation === 'start' ? <><Loader2 size={16} className="spin" />Starting…</> : <>Start scan <ArrowRight size={16} /></>}
                    </button>
                  </div>
                </div>
                <details className="inventory-details">
                  <summary>View page list</summary>
                  <ul className="inventory-urls">
                    {inventory.urls.slice((page - 1) * rowsPerPage, page * rowsPerPage).map(url => (
                      <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}<ExternalLink size={13} /></a></li>
                    ))}
                  </ul>
                  <Pagination page={page} total={inventory.urls.length} size={rowsPerPage} onChange={setPage} />
                </details>
              </>}
            </section>
          )}
        </div>
        <section className="panel recent-scans" aria-labelledby="recent-title">
          <div className="setup-panel-heading">
            <span className="setup-panel-icon" aria-hidden="true"><History size={20} strokeWidth={1.8} /></span>
            <h2 id="recent-title">Recent scans</h2>
          </div>
          {recent.length ? <>
            <ul>
              {recent.map(scan => (
                <li key={scan.id}>
                  <button className="recent-scan-item" type="button" onClick={() => onOpenScan(scan.id)}>
                    <span className="recent-scan-copy">
                      <span className="recent-scan-name">{scan.name}</span>
                      <span className="recent-scan-meta"><Status value={scan.status} /><time dateTime={scan.createdAt}>{formatDate(scan.createdAt)}</time></span>
                    </span>
                    <span className="recent-scan-arrow"><ArrowRight size={17} aria-hidden="true" /></span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="recent-scans-footer">
              <button className="button-link" type="button" onClick={onOpenHistory}>View scan history <ArrowRight size={15} aria-hidden="true" /></button>
            </div>
          </> : loading ? <p className="recent-scan-placeholder" role="status">Loading scans…</p> : (
            <p className="recent-scan-placeholder">Scans you save or start will appear here.</p>
          )}
        </section>
      </div>
    </section>
  );
}
