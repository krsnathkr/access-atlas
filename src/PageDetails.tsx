import { useEffect, useRef } from 'react';
import { CircleAlert, ExternalLink, Loader2, X } from 'lucide-react';
import { contrastReviewReason, findingExplanation, isContrastReview } from '../shared/findingExplanations';
import type { Finding, PageCheck } from '../shared/types';
import { VisualPreview } from './FindingsView';
import { deviceLabel, formatDuration, formatNumber, Status } from './ui';

type Props = {
  detail: { check: PageCheck; findings: Finding[] };
  busy: boolean;
  onClose: () => void;
  onInspect: () => void;
};

export default function PageDetails({ detail: { check, findings }, busy, onClose, onInspect }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const audited = check.status === 'completed' || check.status === 'partial';
  function close() {
    dialog.current?.close();
    onClose();
  }

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    heading.current?.focus();
    return () => { element.close(); };
  }, []);

  return (
    <dialog className="detail-dialog" aria-labelledby="detail-title" ref={dialog}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }}
    >
      <div className="dialog-heading">
        <h2 id="detail-title" tabIndex={-1} ref={heading}>{check.title || 'Page check'}</h2>
        <button className="icon-button" type="button" onClick={close} aria-label="Close page details"><X size={21} /></button>
      </div>
      <a className="dialog-url" href={check.url} target="_blank" rel="noreferrer">{check.url}<ExternalLink size={14} /></a>
      <div className="detail-meta"><Status value={check.status} /><span>{deviceLabel(check.device)}</span></div>
      {check.error && <div className="alert error"><CircleAlert size={17} /><p>{check.error}</p></div>}
      <details className="coverage-details">
        <summary>Coverage details{check.warnings.length > 0 ? ` (${formatNumber(check.warnings.length)})` : ''}</summary>
        <dl>
          {check.finalUrl && check.finalUrl !== check.url && <div><dt>Final URL</dt><dd>{check.finalUrl}</dd></div>}
          {check.contentType && <div><dt>Content type</dt><dd>{check.contentType}</dd></div>}
          {check.httpStatus !== undefined && <div><dt>HTTP status</dt><dd>{check.httpStatus}</dd></div>}
          {check.durationMs !== undefined && <div><dt>Time</dt><dd>{formatDuration(check.durationMs)}</dd></div>}
          <div><dt>Attempts</dt><dd>{check.attempts}</dd></div>
        </dl>
        {check.warnings.length > 0 && <ul>{check.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      </details>
      <div className="dialog-actions">
        <h3>{formatNumber(check.violationCount)} {check.violationCount === 1 ? 'issue' : 'issues'} · {formatNumber(check.reviewCount)} to review</h3>
        {audited && (
          <button className="button secondary small" type="button" disabled={busy} onClick={onInspect}>
            {busy && <Loader2 size={14} className="spin" />}Full page audit
          </button>
        )}
      </div>
      {findings.map(finding => <PageFinding key={finding.id} finding={finding} />)}
      {findings.length === 0 && <p className="field-help">{audited ? 'No findings were recorded for this check.' : 'This check has no saved findings.'}</p>}
    </dialog>
  );
}

function PageFinding({ finding }: { finding: Finding }) {
  const explanation = findingExplanation(finding.ruleId, finding.kind);
  const contrastNeedsReview = isContrastReview(finding);
  return (
    <article className="finding-card">
      <div className="occurrence-heading">
        <h4>{explanation?.title || finding.help}</h4>
        {finding.kind === 'review' && <span className="badge partial">Needs review</span>}
      </div>
      <p>{explanation?.check || finding.description}</p>
      <VisualPreview finding={finding} />
      <details className="evidence-details">
        <summary>Technical details</summary>
        <div className="finding-detail-grid">
          <div><h5>Selector</h5><code className="code-block">{finding.selector || 'Entire page'}</code></div>
          <div><h5>HTML evidence</h5><pre className="code-block">{finding.html || 'No HTML snippet available.'}</pre></div>
        </div>
        <p>{(contrastNeedsReview ? contrastReviewReason(finding) : finding.failureSummary) || finding.description}</p>
        {finding.guidance && !contrastNeedsReview && <p>{finding.guidance}</p>}
        {finding.frame.length > 0 && <p>Frame {finding.frame.join(' → ')}</p>}
        <p>{finding.wcag.length > 0 ? `WCAG ${finding.wcag.join(', ')}` : finding.category === 'best-practice' ? 'Best practice' : ''}</p>
        <a className="text-link" href={finding.helpUrl} target="_blank" rel="noreferrer">Rule documentation <ExternalLink size={13} /></a>
      </details>
    </article>
  );
}
