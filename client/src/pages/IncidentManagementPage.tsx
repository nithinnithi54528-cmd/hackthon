import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Search, UserCheck, ShieldCheck, Clock, Eye } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { CheckPost } from '../types';
import { formatDateTime, humanizeLabel } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState } from '../components/ui';
import { useToast } from '../components/ui/Toast';

const INCIDENT_STATUSES = [
  'NEW',
  'REPORTED',
  'ACKNOWLEDGED',
  'ASSIGNED',
  'UNDER_INVESTIGATION',
  'ACTION_TAKEN',
  'PENDING_REVIEW',
  'CLOSED',
];

export const IncidentManagementPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const [params] = useSearchParams();

  const [incidents, setIncidents] = useState<any[]>([]);
  const [checkPosts, setCheckPosts] = useState<CheckPost[]>([]);
  const [officers, setOfficers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState(params.get('q') || '');
  const [statusFilter, setStatusFilter] = useState('');
  const [sevFilter, setSevFilter] = useState('');

  const [newOpen, setNewOpen] = useState(false);
  const [detail, setDetail] = useState<any | null>(null);

  const [createForm, setCreateForm] = useState({
    title: '',
    check_post_id: '',
    vehicle_reg: '',
    category: 'Suspected Illegal Cash Transportation',
    severity: 'HIGH',
    description: '',
  });
  const [assignForm, setAssignForm] = useState({ assigned_to: '', notes: '' });
  const [statusForm, setStatusForm] = useState({ status: 'ACKNOWLEDGED', notes: '' });
  const [approvalForm, setApprovalForm] = useState({ decision: 'APPROVED', remarks: '' });

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (sevFilter) qs.set('severity', sevFilter);

      const [iRes, cpRes, offRes] = await Promise.all([
        apiFetch(`/api/incidents?${qs.toString()}`),
        apiFetch<{ check_posts: CheckPost[] }>('/api/check-posts'),
        apiFetch<{ officers: any[] }>('/api/admin/officers-directory'),
      ]);
      setIncidents(iRes.incidents);
      setCheckPosts(cpRes.check_posts);
      setOfficers(offRes.officers);
      if (!createForm.check_post_id && cpRes.check_posts[0]) {
        setCreateForm((f) => ({ ...f, check_post_id: String(cpRes.check_posts[0].id) }));
      }
      if (!assignForm.assigned_to && offRes.officers[0]) {
        setAssignForm((f) => ({ ...f, assigned_to: String(offRes.officers[0].id) }));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [statusFilter, sevFilter]);

  const openDetail = async (id: number) => {
    try {
      const res = await apiFetch(`/api/incidents/${id}`);
      setDetail(res);
      setStatusForm({ status: res.incident.status, notes: '' });
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/incidents', {
        method: 'POST',
        body: JSON.stringify({ ...createForm, check_post_id: Number(createForm.check_post_id) }),
      });
      toast(`Incident ${res.incident_code} reported.`);
      setNewOpen(false);
      setCreateForm((f) => ({ ...f, title: '', vehicle_reg: '', description: '' }));
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    try {
      await apiFetch(`/api/incidents/${detail.incident.id}/assign`, {
        method: 'POST',
        body: JSON.stringify({ assigned_to: Number(assignForm.assigned_to), notes: assignForm.notes }),
      });
      toast('Incident assigned & officer notified.');
      setAssignForm((f) => ({ ...f, notes: '' }));
      openDetail(detail.incident.id);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleStatusUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    try {
      await apiFetch(`/api/incidents/${detail.incident.id}/status`, {
        method: 'POST',
        body: JSON.stringify(statusForm),
      });
      toast(`Incident moved to ${statusForm.status}.`);
      setStatusForm((f) => ({ ...f, notes: '' }));
      openDetail(detail.incident.id);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleApproval = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    try {
      await apiFetch(`/api/incidents/${detail.incident.id}/approvals`, {
        method: 'POST',
        body: JSON.stringify(approvalForm),
      });
      toast(`Supervisory approval recorded: ${approvalForm.decision}.`);
      setApprovalForm({ decision: 'APPROVED', remarks: '' });
      openDetail(detail.incident.id);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  return (
    <div>
      <PageHeader
        title="Incident Management"
        subtitle="Track full incident lifecycle: New → Reported → Acknowledged → Assigned → Investigation → Action Taken → Closed."
        actions={
          hasPerm('incidents:create') && (
            <button onClick={() => setNewOpen(true)} className="btn-primary">
              <Plus className="h-4 w-4" />
              Create Incident Report
            </button>
          )
        }
      />

      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} placeholder="Search incident code, title, vehicle..." className="input pl-9" />
          </div>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input md:col-span-3">
            <option value="">All Workflow Statuses</option>
            {INCIDENT_STATUSES.map((s) => <option key={s} value={s}>{humanizeLabel(s)}</option>)}
          </select>
          <select value={sevFilter} onChange={(e) => setSevFilter(e.target.value)} className="input md:col-span-3">
            <option value="">All Severities</option>
            <option value="CRITICAL">Critical</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>
          <button onClick={load} className="btn-secondary md:col-span-1">Filter</button>
        </div>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : incidents.length === 0 ? (
        <EmptyState title="No incidents found" />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Incident Code</th>
                  <th className="th">Title &amp; Category</th>
                  <th className="th">Check Post / Vehicle</th>
                  <th className="th">Severity</th>
                  <th className="th">Status</th>
                  <th className="th">Assigned To</th>
                  <th className="th text-right">Workflow</th>
                </tr>
              </thead>
              <tbody>
                {incidents.map((inc) => (
                  <tr key={inc.id} className="hover:bg-slate-50">
                    <td className="td text-xs">
                      <div className="font-mono font-bold text-slate-900">{inc.incident_code}</div>
                      <div className="text-slate-500">{formatDateTime(inc.created_at)}</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-semibold text-slate-900">{inc.title}</div>
                      <div className="text-slate-500">{inc.category} · {inc.evidence_count} evidence</div>
                    </td>
                    <td className="td text-xs">
                      <div>{inc.check_post_name}</div>
                      <div className="font-mono text-slate-500">{inc.vehicle_reg || '—'}</div>
                    </td>
                    <td className="td"><Badge status={inc.severity} /></td>
                    <td className="td"><Badge status={inc.status} /></td>
                    <td className="td text-xs">{inc.assigned_to_name || <span className="text-slate-400">Unassigned</span>}</td>
                    <td className="td text-right">
                      <button onClick={() => openDetail(inc.id)} className="btn-primary !px-3 !py-1.5 text-xs">
                        <Eye className="h-3.5 w-3.5" />
                        Open Case
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create Incident Modal */}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="Create Digital Incident Report">
        <form onSubmit={handleCreate} className="space-y-4">
          <div><label className="label">Title *</label><input required value={createForm.title} onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })} className="input" /></div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Check Post *</label>
              <select required value={createForm.check_post_id} onChange={(e) => setCreateForm({ ...createForm, check_post_id: e.target.value })} className="input">
                {checkPosts.map((cp) => <option key={cp.id} value={cp.id}>{cp.name}</option>)}
              </select>
            </div>
            <div><label className="label">Vehicle Registration (if applicable)</label><input value={createForm.vehicle_reg} onChange={(e) => setCreateForm({ ...createForm, vehicle_reg: e.target.value.toUpperCase() })} className="input font-mono uppercase" /></div>
            <div>
              <label className="label">Category</label>
              <select value={createForm.category} onChange={(e) => setCreateForm({ ...createForm, category: e.target.value })} className="input">
                <option>Suspected Illegal Cash Transportation</option>
                <option>Suspected Liquor Transportation</option>
                <option>Suspected Drug Transportation</option>
                <option>Suspected Weapons Transportation</option>
                <option>Document Irregularities</option>
                <option>Other Election-Related Violations</option>
              </select>
            </div>
            <div>
              <label className="label">Severity</label>
              <select value={createForm.severity} onChange={(e) => setCreateForm({ ...createForm, severity: e.target.value })} className="input">
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
          </div>
          <div><label className="label">Description *</label><textarea required rows={3} value={createForm.description} onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })} className="input" /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Submit Incident</button>
          </div>
        </form>
      </Modal>

      {/* Case Workflow Detail Modal */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? `${detail.incident.incident_code} — ${detail.incident.title}` : ''}
        subtitle={detail ? `${detail.incident.check_post_name} · Vehicle: ${detail.incident.vehicle_reg || 'N/A'}` : ''}
        size="xl"
      >
        {detail && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-4 text-xs">
              <div><span className="text-slate-500 block">Status</span><Badge status={detail.incident.status} /></div>
              <div><span className="text-slate-500 block">Severity</span><Badge status={detail.incident.severity} /></div>
              <div><span className="text-slate-500 block">Reported By</span><strong>{detail.incident.reported_by_name}</strong></div>
              <div><span className="text-slate-500 block">Assigned To</span><strong>{detail.incident.assigned_to_name || 'Unassigned'}</strong></div>
            </div>

            <div className="rounded-lg border border-slate-200 p-3 text-xs text-slate-700">
              <strong className="block mb-1 text-slate-900">Incident Summary</strong>
              {detail.incident.description}
            </div>

            {/* Action Panels */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {hasPerm('incidents:update') && (
                <form onSubmit={handleStatusUpdate} className="rounded-xl border border-slate-200 p-4 space-y-3">
                  <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase text-slate-700">
                    <Clock className="h-3.5 w-3.5 text-blue-700" /> Update Workflow Status
                  </h4>
                  <select value={statusForm.status} onChange={(e) => setStatusForm({ ...statusForm, status: e.target.value })} className="input">
                    {INCIDENT_STATUSES.map((s) => (
                      <option key={s} value={s} disabled={s === 'CLOSED' && !hasPerm('incidents:approve')}>
                        {humanizeLabel(s)} {s === 'CLOSED' && !hasPerm('incidents:approve') ? '(Senior Only)' : ''}
                      </option>
                    ))}
                  </select>
                  <textarea required rows={2} value={statusForm.notes} onChange={(e) => setStatusForm({ ...statusForm, notes: e.target.value })} placeholder="Action note (recorded permanently in chronological history)..." className="input" />
                  <button type="submit" className="btn-primary w-full text-xs">Save Status Transition</button>
                </form>
              )}

              {hasPerm('incidents:assign') && (
                <form onSubmit={handleAssign} className="rounded-xl border border-slate-200 p-4 space-y-3">
                  <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase text-slate-700">
                    <UserCheck className="h-3.5 w-3.5 text-blue-700" /> Assign Officer
                  </h4>
                  <select value={assignForm.assigned_to} onChange={(e) => setAssignForm({ ...assignForm, assigned_to: e.target.value })} className="input">
                    {officers.map((o) => <option key={o.id} value={o.id}>{o.full_name} ({o.role_code})</option>)}
                  </select>
                  <input value={assignForm.notes} onChange={(e) => setAssignForm({ ...assignForm, notes: e.target.value })} placeholder="Assignment instructions..." className="input" />
                  <button type="submit" className="btn-secondary w-full text-xs">Assign &amp; Notify Officer</button>
                </form>
              )}
            </div>

            {hasPerm('incidents:approve') && (
              <form onSubmit={handleApproval} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
                <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase text-indigo-900">
                  <ShieldCheck className="h-4 w-4 text-indigo-700" /> Record Supervisory Approval
                </h4>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <select value={approvalForm.decision} onChange={(e) => setApprovalForm({ ...approvalForm, decision: e.target.value })} className="input">
                    <option value="APPROVED">Approved</option>
                    <option value="RETURNED_FOR_REVIEW">Returned for Review</option>
                    <option value="ESCALATED">Escalated</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                  <input required value={approvalForm.remarks} onChange={(e) => setApprovalForm({ ...approvalForm, remarks: e.target.value })} placeholder="Supervisory approval remarks..." className="input sm:col-span-2" />
                </div>
                <button type="submit" className="btn-primary text-xs">Log Supervisory Decision</button>
              </form>
            )}

            {/* Chronological Action History */}
            <div>
              <h4 className="mb-3 text-xs font-bold uppercase text-slate-600">Chronological Action History</h4>
              <div className="space-y-2 border-l-2 border-blue-200 pl-4">
                {detail.history.map((h: any) => (
                  <div key={h.id} className="rounded-lg bg-slate-50 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">{h.actor_name} <span className="font-normal text-slate-500">({h.action_type})</span></span>
                      <span className="text-[11px] text-slate-400">{formatDateTime(h.created_at)}</span>
                    </div>
                    {h.to_status && (
                      <div className="mt-1 flex items-center gap-1.5">
                        {h.from_status && <Badge status={h.from_status} />}
                        {h.from_status && <span className="text-slate-400">→</span>}
                        <Badge status={h.to_status} />
                      </div>
                    )}
                    <p className="mt-1 text-slate-700">{h.notes}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
