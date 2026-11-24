import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { ArrowRight, CircleAlert, ExternalLink, Loader2, X } from 'lucide-react';
import type { Inventory, Scan } from '../shared/types';
import { api, formatDate, formatNumber, Pagination, Status } from './ui';

type Props = {
  headingRef: Ref<HTMLHeadingElement>;
  scans: Scan[];
  busy: boolean;
  onOpenScan: (id: string) => void;
  onCreate: (inventoryId: string, name: string, start: boolean) => Promise<boolean>;
};

const rowsPerPage = 10;

export default function ScanSetup({ headingRef, scans, busy, onOpenScan, onCreate }: Props) {
  const [source, setSource] = useState<'url' | 'file'>('url');
  const [sitemap, setSitemap] = useState('');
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
        setSitemap('');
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
    <div className={recent.length ? 'setup-layout with-recent' : 'setup-layout'}>
      <div className="setup-work">
        <section className="setup-panel" aria-labelledby="new-scan-title">
          <h1 id="new-scan-title" ref={headingRef} tabIndex={-1}>New scan</h1>
          <div className="tab-switch" role="group" aria-label="Sitemap source">
            <button type="button" aria-pressed={source === 'url'} disabled={disabled} onClick={() => {
              if (source !== 'url') { setSource('url'); clearPreview(); }
            }}>Paste a link</button>
            <button type="button" aria-pressed={source === 'file'} disabled={disabled} onClick={() => {
              if (source !== 'file') { setSource('file'); clearPreview(); }
            }}>Upload a file</button>
          </div>
          <form className="sitemap-form" onSubmit={preview}>
            <div className="sitemap-inputs">
              <label className="field-label" hidden={source !== 'url'}>
                Sitemap URL
                <input
                  type="url" required={source === 'url'} disabled={disabled || source !== 'url'}
                  inputMode="url" autoComplete="url" placeholder="https://example.com/sitemap.xml"
                  value={sitemap} onChange={event => { setSitemap(event.target.value); clearPreview(); }}
                />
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
          <details className="sitemap-help">
            <summary>Where do I find my sitemap?</summary>
            <p>A sitemap lists your site’s pages. Try adding <code>/sitemap.xml</code> to your site’s address, or ask whoever manages the site for its sitemap. Scans check public pages.</p>
          </details>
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
      {recent.length > 0 && (
        <section className="recent-scans" aria-labelledby="recent-title">
          <h2 id="recent-title">Recent scans</h2>
          <ul>
            {recent.map(scan => (
              <li key={scan.id}>
                <button type="button" onClick={() => onOpenScan(scan.id)}>
                  <span className="recent-scan-name">{scan.name}</span>
                  <span className="recent-scan-arrow"><ArrowRight size={17} /></span>
                  <span className="recent-scan-meta"><Status value={scan.status} />{formatDate(scan.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
