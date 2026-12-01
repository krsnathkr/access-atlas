export type Device = 'desktop' | 'mobile';
export type ScanStatus = 'draft' | 'running' | 'paused' | 'completed' | 'cancelled';
export type CheckStatus = 'pending' | 'running' | 'completed' | 'partial' | 'skipped' | 'failed' | 'cancelled';
export type Impact = 'critical' | 'serious' | 'moderate' | 'minor' | 'unknown';
export interface ScanConfig {
  devices: Device[]; standard: 'WCAG 2.2 AA'; concurrency: number; speedMode?: 'auto' | 'manual'; settleMs: number;
  navigationTimeoutMs: number; auditTimeoutMs: number; minIntervalMs: number; maxRetries: number;
  consent: 'fresh-public-session'; state: 'initial-rendered'; policyVersion: string;
  viewports: Record<Device, { width: number; height: number }>;
  versions: { browser: string; playwright: string; axe: string };
}
export const CURRENT_AUDIT_POLICY = '10';
export const DEFAULT_CONFIG: ScanConfig = {
  devices: ['desktop','mobile'], standard: 'WCAG 2.2 AA', concurrency: 4, speedMode: 'auto', settleMs: 2500,
  navigationTimeoutMs: 30000, auditTimeoutMs: 30000, minIntervalMs: 1000, maxRetries: 1,
  consent: 'fresh-public-session', state: 'initial-rendered', policyVersion: CURRENT_AUDIT_POLICY,
  viewports: { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } },
  versions: { browser: 'not started', playwright: '', axe: '' }
};
export interface Inventory {
  id: string; source: string; sourceType: 'url' | 'upload'; createdAt: string; urls: string[];
  urlCount: number; duplicatesCount: number; rejected: { url: string; reason: string }[];
  sitemaps: string[]; warnings: string[];
}
export interface ScanCounts extends Record<CheckStatus, number> { violations: number; reviews: number; affectedPages: number }
export interface Scan {
  id: string; inventoryId: string; name: string; source: string; createdAt: string; startedAt?: string;
  finishedAt?: string; status: ScanStatus; config: ScanConfig; pageCount: number; checkCount: number;
  counts: ScanCounts; http404CheckCount: number; elapsedMs: number;
}
export interface PageCheck {
  id: string; scanId: string; url: string; device: Device; status: CheckStatus; attempts: number;
  startedAt?: string; endedAt?: string; finalUrl?: string; httpStatus?: number; contentType?: string;
  title?: string; durationMs?: number; error?: string; warnings: string[];
  violationCount: number; reviewCount: number; rawPath?: string;
}
export interface FindingDraft {
  kind: 'violation' | 'review'; category: 'wcag' | 'best-practice'; ruleId: string; impact: Impact;
  description: string; help: string; helpUrl: string; tags: string[]; wcag: string[];
  selector: string; html: string; failureSummary: string; frame: string[]; guidance: string;
}
export interface Finding extends FindingDraft {
  id: string; groupId: string; checkId: string; scanId: string; url: string; finalUrl: string; device: Device;
}
export interface FindingGroup {
  id: string; ruleId: string; kind: FindingDraft['kind']; category: FindingDraft['category']; impact: Impact;
  help: string; description: string; helpUrl: string; wcag: string[]; occurrences: number; pageCount: number;
}
export interface FindingPage {
  url: string;
  title?: string;
  devices: Partial<Record<Device, number>>;
  occurrences: number;
}
export interface FindingPreview {
  status: 'highlighted' | 'page-level' | 'hidden' | 'missing' | 'ambiguous' | 'unsupported' | 'unavailable';
  message: string;
  scannedAt?: string;
  capturedAt?: string;
  image?: { dataUrl: string; width: number; height: number };
  highlight?: { x: number; y: number; width: number; height: number };
}
export interface AuditOutcome {
  status: 'completed' | 'partial' | 'skipped' | 'failed'; finalUrl?: string; httpStatus?: number;
  contentType?: string; title?: string; error?: string; warnings: string[]; findings: FindingDraft[];
  raw?: unknown; transient?: boolean; retryAfterMs?: number; durationMs: number;
}
export interface Inspection { id: string; scanId: string; checkId: string; url: string; device: Device; createdAt: string; status: 'running' | 'completed' | 'failed'; error?: string; summary?: unknown; reports: { name: string; url: string }[] }
export interface ComparisonEntry {
  url: string; device: Device; ruleId: string; kind: string; category: string;
  before: number; after: number; change: 'new' | 'persistent' | 'no-longer-detected' | 'coverage-changed';
}
export interface Comparison {
  baselineId: string; currentId: string; compatible: boolean; reason?: string;
  totals: { new: number; persistent: number; noLongerDetected: number; coverageChanged: number };
  entries: ComparisonEntry[];
  coverageChanges: { url: string; device: Device; before: CheckStatus | 'not-listed'; after: CheckStatus | 'not-listed' }[];
}
export interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }

export interface SpeedStatus {
  mode: 'auto' | 'manual'; workers: number; active: number; intervalMs: number;
  cpuPercent: number; memoryAvailableMb: number; reason: string;
}
