import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, ArrowUpRight, ShieldCheck, AlertTriangle, Clock, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/socket';
import { formatDateTime, humanizeLabel } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState, AdvisoryBanner, KpiCard } from '../components/ui';
import { useToast } from '../components/ui/Toast';

const VIOLATION_CATEGORIES = [
  'Suspected Illegal Cash Transportation',
  'Suspected Liquor Transportation',
  'Suspected Drug Transportation',
  'Suspected Weapons Transportation',
  'Other Suspected Prohibited Material',
  'Document Irregularities',
  'Other Election-Related Violations',
];

const CASE_STATUSES = ['PENDING_REVIEW', 'UNDER_REVIEW', 'CONFIRMED', 'RESOLVED', 'DISMISSED'];

export const ViolationManagementPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [violations, setViolations] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>({ total: 0, pending_review: 0, under_review: 0, confirmed: 0, resolved: 0, dismissed: 0, unresolved: 0 });
  const [inspections, setInspections] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [sevFilter, setSevFilter] = useState('');
  const [caseFilter, setCaseFilter] = useState('');

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    inspection_id: '',
    category: VIOLATION_CATEGORIES[0],
    severity: 'HIGH',
    description: '',
    promote_to_incident: false,
  });

  const [reviewTarget, setReviewTarget] = useState<any | null>(null);
  const [reviewForm, setReviewForm] = useState({ case_status: 'UNDER_REVIEW', supervisory_remarks: '' });
  const [reviewBusy, setReviewBusy] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (catFilter) qs.set('category', catFilter);
      if (sevFilter) qs.set('severity', sevFilter);
      if (caseFilter === 'UNRESOLVED') qs.set('unresolved', 'true');
      else if (caseFilter) qs.set('case_status', caseFilter);

      const [vRes, iRes] = await Promise.all([
        apiFetch(`/api/violations?${qs.toString()}`),
        apiFetch('/api/inspections'),
      ]);
      setViolations(vRes.violations || []);
      setSummary(vRes.summary || { total: 0, pending_review: 0, under_review: 0, confirmed: 0, resolved: 0, dismissed: 0, unresolved: 0 });
      setInspections(iRes.inspections || []);
      if (!form.inspection_id && iRes.inspections?.[0]) {
        setForm((f) => ({ ...f, inspection_id: String(iRes.inspections[0].id) }));
      }
    } catch (err: any) {
      if (!silent) toast(err.message, 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, catFilter, sevFilter, caseFilter]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const refresh = () => load(true);
    const events = ['violation:created', 'violation:updated', 'inspection:verified', 'incident:created'];
    events.forEach((ev) => socket.on(ev, refresh));
    return () => {
      events.forEach((ev) => socket.off(ev, refresh));
    };
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/violations', {
        method: 'POST',
        body: JSON.stringify({ ...form, inspection_id: Number(form.inspection_id) }),
      });
      toast(res.message);
      setOpen(false);
      setForm((f) => ({ ...f, description: '' }));
      load(true);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handlePromote = async (id: number) => {
    try {
      const res = await apiFetch(`/api/violations/${id}/promote`, { method: 'POST' });
      toast(res.message);
      load(true);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const openReview = (v: any) => {
    setReviewTarget(v);
    setReviewForm({
      case_status: v.case_status === 'PENDING_REVIEW' ? 'UNDER_REVIEW' : v.case_status,
      supervisory_remarks: v.supervisory_remarks || '',
    });
  };

  const submitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    if (reviewForm.supervisory_remarks.trim().length < 5) {
      toast('Supervisory remarks must be at least 5 characters.', 'error');
      return;
    }
    setReviewBusy(true);
    try {
      const res = await apiFetch(`/api/violations/${reviewTarget.id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ case_status: reviewForm.case_status, supervisory_remarks: reviewForm.supervisory_remarks.trim() }),
      });
      toast(res.message || `Violation case marked ${res.case_status}.`);
      setReviewTarget(null);
      load(true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setReviewBusy(false);
    }
  };

  const canReview = hasPerm('violations:review');

  return (
    <div>
      <PageHeader
        title="Centralized Violation Monitoring"
        subtitle="Suspected violations from every check post are visible district-wide, synchronized in real time, and tracked until supervisory review."
        actions={
          hasPerm('violations:create') && (
            <button onClick={() => setOpen(true)} className="btn-primary">
              <Plus className="h-4 w-4" />
              Report Suspected Violation
            </button>
          )
        }
      />

      <AdvisoryBanner text="A reported violation is a suspected matter only and is never automatically treated as confirmed. Only authorized supervisory officers with review rights may mark a case CONFIRMED, RESOLVED or DISMISSED, and all supervisory remarks are retained in the audit history." />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard title="Total Reported Violations" value={summary.total} subtitle={`${summary.resolved} resolved · ${summary.dismissed} dismissed`} icon={<AlertTriangle className="h-5 w-5" />} accent="blue" />
        <KpiCard title="Unresolved / Pending Cases" value={summary.unresolved} subtitle="Not yet resolved or dismissed" icon={<Clock className="h-5 w-5" />} accent="amber" />
        <KpiCard title="Awaiting Review" value={summary.pending_review} subtitle={`${summary.under_review} currently under supervisory review`} icon={<ShieldCheck className="h-5 w-5" />} accent="indigo" />
        <KpiCard title="Confirmed by Supervisor" value={summary.confirmed} subtitle="Explicitly confirmed after review" icon={<CheckCircle2 className="h-5 w-5" />} accent="rose" />
      </div>

      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} placeholder="Search reference, vehicle, description..." className="input pl-9" />
          </div>
          <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} className="input md:col-span-3">
            <option value="">All Categories</option>
            {VIOLATION_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={sevFilter} onChange={(e) => setSevFilter(e.target.value)} className="input md:col-span-2">
            <option value="">All Severities</option>
            <option value="CRITICAL">Critical</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>
          <select value={caseFilter} onChange={(e) => setCaseFilter(e.target.value)} className="input md:col-span-3">
            <option value="">All Case Statuses</option>
            <option value="UNRESOLVED">Unresolved / Pending Only</option>
            {CASE_STATUSES.map((s) => <option key={s} value={s}>{humanizeLabel(s)}</option>)}
          </select>
          <button onClick={() => load()} className="btn-secondary md:col-span-1">Filter</button>
        </div>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : violations.length === 0 ? (
        <EmptyState title="No suspected violations reported" description="Adjust filters or report a suspected violation from a vehicle inspection." />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Reference</th>
                  <th className="th">Category &amp; Description</th>
                  <th className="th">Severity</th>
                  <th className="th">Check Post / Vehicle</th>
                  <th className="th">Case Status &amp; Supervisory Remarks</th>
                  <th className="th text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {violations.map((v) => (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="td text-xs">
                      <div className="font-mono font-bold text-slate-900">{v.reference_no}</div>
                      <div className="text-slate-500">{formatDateTime(v.created_at)}</div>
                      {v.reported_by_name && <div className="text-[11px] text-slate-500">By {v.reported_by_name}</div>}
                    </td>
                    <td className="td max-w-md text-xs">
                      <div className="font-semibold text-slate-900">{v.category}</div>
                      <div className="mt-0.5 text-slate-600">{v.description}</div>
                      {v.ai_note && <div className="mt-1 text-[11px] italic text-blue-700">{v.ai_note}</div>}
                    </td>
                    <td className="td"><Badge status={v.severity} /></td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{v.check_post_name}</div>
                      <div className="font-mono text-slate-500">{v.registration_number} · {v.inspection_ref}</div>
                      <div className="mt-0.5"><Badge status={v.inspection_status} /></div>
                    </td>
                    <td className="td max-w-xs text-xs">
                      <div className="flex flex-wrap gap-1">
                        <Badge status={v.case_status} />
                        {v.is_unresolved && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">Pending closure</span>}
                      </div>
                      {v.supervisory_remarks && (
                        <div className="mt-1 text-[11px] text-slate-700">
                          <strong>Remarks:</strong> {v.supervisory_remarks}
                        </div>
                      )}
                      {v.reviewed_by_name && (
                        <div className="mt-0.5 text-[10px] text-slate-500">{v.reviewed_by_name} · {formatDateTime(v.reviewed_at)}</div>
                      )}
                    </td>
                    <td className="td whitespace-nowrap text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1">
                        {canReview && (
                          <button onClick={() => openReview(v)} className="btn-secondary !px-2.5 !py-1 text-xs">
                            <ShieldCheck className="h-3.5 w-3.5" /> Review
                          </button>
                        )}
                        {v.linked_incident_code ? (
                          <button
                            onClick={() => navigate(`/incidents?q=${encodeURIComponent(v.linked_incident_code)}`)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            {v.linked_incident_code}
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                          hasPerm('incidents:create') && !['RESOLVED', 'DISMISSED'].includes(v.case_status) && (
                            <button onClick={() => handlePromote(v.id)} className="btn-primary !px-2.5 !py-1 text-xs">
                              Generate Incident
                            </button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!canReview && (
        <p className="mt-3 text-[11px] text-slate-500">
          Case confirmation and closure require supervisory review rights. Reported matters remain PENDING_REVIEW until an authorized officer records a decision with remarks.
        </p>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Report Suspected Violation" subtitle="The matter is recorded as PENDING_REVIEW and synchronized to authorized check posts for centralized monitoring.">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="label">Associated Vehicle Inspection *</label>
            <select required value={form.inspection_id} onChange={(e) => setForm({ ...form, inspection_id: e.target.value })} className="input">
              {inspections.map((i) => (
                <option key={i.id} value={i.id}>{i.reference_no} — {i.registration_number} ({i.check_post_name})</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Suspected Violation Category</label>
              <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="input">
                {VIOLATION_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Severity (suspected)</label>
              <select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })} className="input">
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
          </div>
          <div>
            <label className="label">Factual Description *</label>
            <textarea required rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Describe suspected observation neutrally and factually..." className="input" />
          </div>
          <label className="inline-flex items-start gap-2 text-xs font-medium text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={form.promote_to_incident} onChange={(e) => setForm({ ...form, promote_to_incident: e.target.checked })} />
            <span>Also generate a digital Incident Report for command tracking. The suspected violation case remains PENDING_REVIEW until supervisory review.</span>
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Submit Suspicious Matter Report</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(reviewTarget)}
        onClose={() => setReviewTarget(null)}
        title={`Supervisory Review — ${reviewTarget?.reference_no || ''}`}
        subtitle={`${reviewTarget?.category || ''} · ${reviewTarget?.registration_number || ''} · ${reviewTarget?.check_post_name || ''}`}
      >
        {reviewTarget && (
          <form onSubmit={submitReview} className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <p className="font-semibold">{reviewTarget.category}</p>
              <p className="mt-1">{reviewTarget.description}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-slate-500">Current case status:</span>
                <Badge status={reviewTarget.case_status} />
                <Badge status={reviewTarget.severity} />
              </div>
            </div>
            <div>
              <label className="label">Supervisory Case Decision *</label>
              <select value={reviewForm.case_status} onChange={(e) => setReviewForm({ ...reviewForm, case_status: e.target.value })} className="input">
                {CASE_STATUSES.map((s) => (
                  <option key={s} value={s}>{humanizeLabel(s)}</option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                Select CONFIRMED only after authorized verification of facts. RESOLVED / DISMISSED closes the unresolved alert for this vehicle.
              </p>
            </div>
            <div>
              <label className="label">Supervisory Remarks *</label>
              <textarea
                required
                rows={3}
                value={reviewForm.supervisory_remarks}
                onChange={(e) => setReviewForm({ ...reviewForm, supervisory_remarks: e.target.value })}
                placeholder="Record the supervisory findings and reason for this decision..."
                className="input"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReviewTarget(null)} className="btn-secondary">Cancel</button>
              <button type="submit" disabled={reviewBusy} className="btn-primary">
                {reviewBusy ? 'Saving...' : 'Record Supervisory Decision'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
