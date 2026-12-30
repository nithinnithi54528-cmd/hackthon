import React, { useEffect, useState } from 'react';
import { Upload, ShieldCheck, Download, Lock, Search, CheckCircle2, XCircle } from 'lucide-react';
import { apiFetch, buildAuthFileUrl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, formatDateTime } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState } from '../components/ui';
import { useToast } from '../components/ui/Toast';

export const EvidenceManagementPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const [evidence, setEvidence] = useState<any[]>([]);
  const [inspections, setInspections] = useState<any[]>([]);
  const [incidents, setIncidents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [verifyResult, setVerifyResult] = useState<any | null>(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState({
    entity_type: 'INCIDENT',
    inspection_id: '',
    incident_id: '',
    evidence_type: 'PHOTOGRAPH',
    description: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
      const [eRes, iRes, incRes] = await Promise.all([
        apiFetch(`/api/evidence${qs}`),
        apiFetch('/api/inspections'),
        apiFetch('/api/incidents'),
      ]);
      setEvidence(eRes.evidence);
      setInspections(iRes.inspections);
      setIncidents(incRes.incidents);
      if (!form.incident_id && incRes.incidents[0]) {
        setForm((f) => ({ ...f, incident_id: String(incRes.incidents[0].id) }));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      toast('Please select a file to upload.', 'error');
      return;
    }
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('entity_type', form.entity_type);
      fd.append('evidence_type', form.evidence_type);
      fd.append('description', form.description);
      if (form.inspection_id) fd.append('inspection_id', form.inspection_id);
      if (form.incident_id) fd.append('incident_id', form.incident_id);
      const res = await apiFetch('/api/evidence/upload', { method: 'POST', body: fd });
      toast(`Evidence ${res.reference_no} locked & hashed (SHA-256).`);
      setUploadOpen(false);
      setFile(null);
      setForm((f) => ({ ...f, description: '' }));
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleVerifyIntegrity = async (id: number) => {
    try {
      const res = await apiFetch(`/api/evidence/${id}/verify-integrity`);
      setVerifyResult(res);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  return (
    <div>
      <PageHeader
        title="Evidence Management"
        subtitle="Protected private storage with RBAC-gated downloads, immutable lock flags, and SHA-256 integrity verification."
        actions={
          hasPerm('evidence:upload') && (
            <button onClick={() => setUploadOpen(true)} className="btn-primary">
              <Upload className="h-4 w-4" />
              Upload Protected Evidence
            </button>
          )
        }
      />

      <div className="card mb-4 p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} placeholder="Search reference, filename, SHA-256 hash..." className="input pl-9" />
        </div>
        <button onClick={load} className="btn-secondary">Search</button>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : evidence.length === 0 ? (
        <EmptyState title="No evidence files found" />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Reference</th>
                  <th className="th">File &amp; Type</th>
                  <th className="th">Linked Record</th>
                  <th className="th">SHA-256 Integrity Hash</th>
                  <th className="th">Uploaded By</th>
                  <th className="th text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {evidence.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50">
                    <td className="td text-xs">
                      <div className="flex items-center gap-1 font-mono font-bold text-slate-900">
                        <Lock className="h-3.5 w-3.5 text-emerald-600" />
                        {ev.reference_no}
                      </div>
                      <div className="text-slate-500">{formatBytes(ev.size_bytes)}</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-semibold text-slate-800">{ev.original_name}</div>
                      <div className="flex gap-1.5 mt-0.5"><Badge status="INFO" label={ev.evidence_type} />{ev.is_demo ? <span className="text-[10px] text-indigo-600 font-semibold">Demo</span> : null}</div>
                    </td>
                    <td className="td text-xs">
                      {ev.incident_code && <div className="font-mono font-semibold text-rose-700">{ev.incident_code}</div>}
                      {ev.inspection_ref && <div className="font-mono text-blue-700">{ev.inspection_ref}</div>}
                    </td>
                    <td className="td font-mono text-[11px] text-slate-600" title={ev.sha256_hash}>
                      {ev.sha256_hash?.slice(0, 20)}…
                    </td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{ev.uploaded_by_name}</div>
                      <div className="text-slate-500">{formatDateTime(ev.uploaded_at)}</div>
                    </td>
                    <td className="td text-right whitespace-nowrap">
                      <div className="inline-flex gap-1.5">
                        <button onClick={() => handleVerifyIntegrity(ev.id)} className="btn-secondary !px-2.5 !py-1 text-xs" title="Verify SHA-256 hash">
                          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                          Verify Hash
                        </button>
                        <a
                          href={buildAuthFileUrl(`/api/evidence/${ev.id}/download`)}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-primary !px-2.5 !py-1 text-xs"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Open
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Upload Modal */}
      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Upload Protected Evidence File" subtitle="Allowed: JPG, PNG, WebP, PDF, TXT (max 10 MB). File is locked against modification upon upload.">
        <form onSubmit={handleUpload} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Evidence Category</label>
              <select value={form.evidence_type} onChange={(e) => setForm({ ...form, evidence_type: e.target.value })} className="input">
                <option value="VEHICLE_PHOTO">Vehicle Photograph</option>
                <option value="INSPECTION_PHOTO">Inspection Photograph</option>
                <option value="DOCUMENT_SCAN">Document Scan</option>
                <option value="CARGO_MANIFEST">Cargo / Goods Manifest</option>
                <option value="DETENTION_MEMO">Detention / Seizure Memo</option>
                <option value="OTHER">Other Supporting File</option>
              </select>
            </div>
            <div>
              <label className="label">Primary Entity</label>
              <select value={form.entity_type} onChange={(e) => setForm({ ...form, entity_type: e.target.value })} className="input">
                <option value="INCIDENT">Incident</option>
                <option value="INSPECTION">Vehicle Inspection</option>
                <option value="DOCUMENT">Document</option>
                <option value="CASH_GOODS">Cash / Goods</option>
                <option value="SEIZURE">Seizure / Detention</option>
              </select>
            </div>
            <div>
              <label className="label">Link Incident (Optional)</label>
              <select value={form.incident_id} onChange={(e) => setForm({ ...form, incident_id: e.target.value })} className="input">
                <option value="">-- None --</option>
                {incidents.map((i) => <option key={i.id} value={i.id}>{i.incident_code} — {i.title}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Link Inspection (Optional)</label>
              <select value={form.inspection_id} onChange={(e) => setForm({ ...form, inspection_id: e.target.value })} className="input">
                <option value="">-- None --</option>
                {inspections.map((i) => <option key={i.id} value={i.id}>{i.reference_no} — {i.registration_number}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="label">Evidence File *</label>
            <input required type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.txt" onChange={(e) => setFile(e.target.files?.[0] || null)} className="input !py-1.5 text-xs" />
          </div>
          <div>
            <label className="label">Description / Chain-of-Custody Note</label>
            <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="input" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setUploadOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Upload &amp; Lock Evidence</button>
          </div>
        </form>
      </Modal>

      {/* Integrity Check Result Modal */}
      <Modal open={Boolean(verifyResult)} onClose={() => setVerifyResult(null)} title="SHA-256 Tamper Integrity Check" size="md">
        {verifyResult && (
          <div className="space-y-3 text-xs">
            <div className={`flex items-center gap-2 rounded-xl p-4 font-bold ${verifyResult.intact ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'}`}>
              {verifyResult.intact ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
              {verifyResult.intact ? 'INTEGRITY VERIFIED — File has not been modified.' : 'WARNING — File hash mismatch detected!'}
            </div>
            <div><span className="font-semibold text-slate-500">Recorded SHA-256:</span><div className="font-mono break-all mt-0.5 bg-slate-50 p-2 rounded">{verifyResult.recorded_sha256}</div></div>
            <div><span className="font-semibold text-slate-500">Actual SHA-256:</span><div className="font-mono break-all mt-0.5 bg-slate-50 p-2 rounded">{verifyResult.actual_sha256}</div></div>
          </div>
        )}
      </Modal>
    </div>
  );
};
