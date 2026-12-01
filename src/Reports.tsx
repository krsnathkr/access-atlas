import { ArrowDownToLine, ArrowUpRight, ExternalLink, FileText } from 'lucide-react';
import type { Inspection, Scan } from '../shared/types';
import { Status, formatDate, deviceLabel } from './ui';
import './reports.css';

function isTechnical(name: string) { return name.startsWith('mcp-') || name === 'inspection-summary.json'; }
function reportLabel(name: string) {
  if (name === 'inspection-summary.json') return 'Audit summary (JSON)';
  if (name === 'mcp-navigation.json') return 'Browser navigation log (JSON)';
  if (name === 'mcp-response.json') return 'Audit tool response (JSON)';
  if (name.endsWith('.html')) return 'Full audit report (HTML)';
  if (name.endsWith('.json')) return 'Full audit data (JSON)';
  return name;
}
function ReportLinks({ reports, showFilename = false }: { reports: Inspection['reports']; showFilename?: boolean }) {
  return <ul className="audit-report-links">{reports.map(report => <li key={report.name}>
    <a href={report.url} target="_blank" rel="noreferrer"><span>{reportLabel(report.name)}</span><ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
    {(showFilename || reports.filter(item => reportLabel(item.name) === reportLabel(report.name)).length > 1) && <small>{report.name}</small>}
  </li>)}</ul>;
}

export default function Reports({ scan, inspections, loadError }: { scan: Scan; inspections: Inspection[] | null; loadError?: string }) {
  const unfinished = scan.status !== 'completed';
  return <div className="reports-workspace">
    <section className="panel scan-report-panel" aria-labelledby="scan-report-heading">
      <div className="report-document-icon" aria-hidden="true"><FileText size={30} strokeWidth={1.5} /></div>
      <div className="report-primary-copy"><h2 id="scan-report-heading">Scan report</h2><p>Findings, coverage, and scan settings in a printable report.</p>
        {unfinished && <p className="field-help">This is a snapshot of the saved results. The scan is {scan.status}; coverage may be incomplete.</p>}
      </div>
      <a className="button primary" href={`/api/scans/${scan.id}/report.html`} target="_blank" rel="noreferrer">Open HTML report <ArrowUpRight size={16} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
      <div className="report-data-downloads"><a href={`/api/scans/${scan.id}/export.csv`} download><ArrowDownToLine size={16} aria-hidden="true" />Findings spreadsheet (CSV)</a><a href={`/api/scans/${scan.id}/export.json`} download><ArrowDownToLine size={16} aria-hidden="true" />Scan data (JSON)</a></div>
    </section>
    <section className="panel page-audits-panel" aria-labelledby="page-audits-heading" aria-busy={inspections === null && !loadError}>
      <div className="section-heading"><div><h2 id="page-audits-heading">Page audits</h2><p className="field-help">Detailed reports from individual page inspections.</p></div>{inspections !== null && inspections.length > 0 && <span className="field-help">{inspections.length.toLocaleString()} saved {inspections.length === 1 ? 'audit' : 'audits'}</span>}</div>
      {loadError && <p className="empty-inline" role="alert">{loadError}</p>}
      {inspections === null ? !loadError && <p className="empty-inline" role="status">Loading page audits…</p> : inspections.length === 0 ? <p className="empty-inline">Use “Full page audit” on a page in Scan progress to save an audit here.</p> : <div className="audit-list">{inspections.map(item => {
        const reports = item.reports.filter(report => !isTechnical(report.name))
          .sort((first, second) => Number(second.name.endsWith('.html')) - Number(first.name.endsWith('.html')));
        const technical = item.reports.filter(report => isTechnical(report.name));
        return <article className="audit-row" key={item.id}>
          <div className="audit-heading"><div><h3>{item.url}</h3><p className="field-help">{deviceLabel(item.device)} · {formatDate(item.createdAt)}</p></div><Status value={item.status} /></div>
          {item.status === 'running' && <p className="field-help" role="status">The audit is running. Reports appear when it finishes.</p>}
          {item.error && <p className="audit-error" role="alert">{item.error}</p>}
          {reports.length > 0 && <ReportLinks reports={reports} />}
          {technical.length > 0 && <details className="audit-technical"><summary>Technical files</summary><ReportLinks reports={technical} showFilename /></details>}
        </article>;
      })}</div>}
    </section>
  </div>;
}
