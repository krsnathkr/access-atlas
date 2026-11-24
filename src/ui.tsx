import { ArrowLeft, ArrowRight, Search } from 'lucide-react';
import type { PageCheck } from '../shared/types';

export const PAGE_SIZE = 20;

export async function api<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(`/api${path}`, body === undefined ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || `Request failed (${response.status})`);
  }
  return response.json();
}

export function query(values: Record<string, string | number>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== '') params.set(key, String(value));
  }
  return params.toString();
}

export function formatDate(value?: string) {
  if (!value) return '—';
  const date = new Date(value);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export const formatNumber = (value: number) => value.toLocaleString();

export function formatDuration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
  return minutes > 0 ? `${minutes} min ${seconds % 60} sec` : `${seconds} sec`;
}

export const deviceLabel = (device: PageCheck['device']) => device === 'desktop' ? 'Desktop' : 'Mobile';

const statuses: Record<string, string> = {
  draft: 'Draft',
  pending: 'Queued',
  running: 'Running',
  paused: 'Paused',
  completed: 'Completed',
  partial: 'Partly checked',
  skipped: 'Skipped',
  failed: 'Failed',
  cancelled: 'Cancelled',
  'not-listed': 'Not listed',
};

export function statusLabel(value: string) {
  return statuses[value] ?? value.replaceAll('-', ' ');
}

export function Status({ value }: { value: string }) {
  return <span className={`badge ${value}`}>{statusLabel(value)}</span>;
}

export function Pagination({ page, total, onChange, size = PAGE_SIZE }: {
  page: number;
  total: number;
  onChange: (page: number) => void;
  size?: number;
}) {
  if (total <= size) return null;
  const pageCount = Math.ceil(total / size);
  return (
    <div className="pagination">
      <span>{formatNumber((page - 1) * size + 1)}–{formatNumber(Math.min(page * size, total))} of {formatNumber(total)}</span>
      <div>
        <button type="button" className="icon-button" aria-label="Previous page" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          <ArrowLeft size={16} />
        </button>
        <span>Page {formatNumber(page)} of {formatNumber(pageCount)}</span>
        <button type="button" className="icon-button" aria-label="Next page" disabled={page >= pageCount} onClick={() => onChange(page + 1)}>
          <ArrowRight size={16} />
        </button>
      </div>
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="search-box">
      <Search size={16} />
      <span className="sr-only">{placeholder}</span>
      <input type="search" value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}
