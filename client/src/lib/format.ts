export function formatINR(amount: number | string | null | undefined): string {
  const n = Number(amount || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(n);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function humanizeLabel(str: string | null | undefined): string {
  if (!str) return '—';
  return str
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function statusColorClass(status: string | null | undefined): string {
  const s = String(status || '').toUpperCase();
  if (['ACTIVE', 'FREE', 'COMPLETED', 'VERIFIED', 'APPROVED', 'CLOSED', 'LOW', 'SYNCED', 'RESOLVED'].includes(s)) {
    return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
  }
  if (['BUSY', 'IN_PROGRESS', 'PENDING', 'PENDING_DOCS', 'PENDING_REVIEW', 'PENDING_SUPERVISORY_APPROVAL', 'ACKNOWLEDGED', 'ASSIGNED', 'MEDIUM', 'WARNING', 'UNDER_EXAMINATION', 'REQUIRES_MANUAL_REVIEW', 'SUBMITTED', 'UNDER_VERIFICATION', 'PARTIAL'].includes(s)) {
    return 'bg-amber-50 text-amber-800 ring-amber-200';
  }
  if (['LOW_STAFF', 'UNDER_INVESTIGATION', 'ACTION_TAKEN', 'REPORTED', 'NEW', 'INFO', 'REPORTED_FOR_REVIEW', 'UNDER_REVIEW'].includes(s)) {
    return 'bg-blue-50 text-blue-700 ring-blue-200';
  }
  if (['CRITICAL', 'HIGH', 'ESCALATED', 'ESCALATED_TO_INCIDENT', 'FLAGGED_FOR_REVIEW', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REJECTED', 'DETAINED', 'SEIZED', 'FAILED', 'CONFIRMED'].includes(s)) {
    return 'bg-rose-50 text-rose-700 ring-rose-200';
  }
  if (['OFFLINE', 'INACTIVE', 'TEMPORARILY_CLOSED', 'DRAFT', 'NOT_APPLICABLE', 'DISMISSED'].includes(s)) {
    return 'bg-slate-100 text-slate-600 ring-slate-300';
  }
  return 'bg-slate-100 text-slate-700 ring-slate-200';
}
