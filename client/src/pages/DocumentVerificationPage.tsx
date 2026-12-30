import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, FileCheck2, History, AlertCircle, Camera, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState, AdvisoryBanner } from '../components/ui';
import { useToast } from '../components/ui/Toast';

const VERIF_STATUSES = ['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW'];

export const DocumentVerificationPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [docs, setDocs] = useState<any[]>([]);
  const [inspections, setInspections] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [q, setQ] = useState('');

  const [addOpen, setAddOpen] = useState(false);
  const [verifyDoc, setVerifyDoc] = useState<any | null>(null);
  const [histData, setHistData] = useState<any[] | null>(null);

  const [addForm, setAddForm] = useState({
    inspection_id: '',
    doc_category: 'VEHICLE',
    person_type: 'DRIVER',
    document_type: 'RC',
    document_number: '',
    issuing_authority: '',
    issue_date: '',
    expiry_date: '',
    verification_status: 'PENDING',
    remarks: '',
    ocr_hint_text: '',
  });
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const documentCameraRef = useRef<HTMLInputElement | null>(null);
  const documentUploadRef = useRef<HTMLInputElement | null>(null);

  const [verifyForm, setVerifyForm] = useState({
    status: 'VERIFIED',
    remarks: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (catFilter) qs.set('category', catFilter);
      if (q.trim()) qs.set('q', q.trim());

      const [dRes, iRes] = await Promise.all([
        apiFetch(`/api/documents?${qs.toString()}`),
        apiFetch('/api/inspections'),
      ]);
      setDocs(dRes.documents);
      setInspections(iRes.inspections);
      if (!addForm.inspection_id && iRes.inspections[0]) {
        setAddForm((f) => ({ ...f, inspection_id: String(iRes.inspections[0].id) }));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [statusFilter, catFilter]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const fd = new FormData();
      Object.entries(addForm).forEach(([k, v]) => fd.append(k, String(v)));
      if (uploadFile) fd.append('file', uploadFile);
      await apiFetch('/api/documents', { method: 'POST', body: fd });
      toast('Document uploaded & logged for manual verification.');
      setAddOpen(false);
      setUploadFile(null);
      load();
    } catch (err: any) {
      if (err.status === 409) {
        const inspection = inspections.find((item) => Number(item.id) === Number(addForm.inspection_id));
        if (inspection?.registration_number) {
          toast('Verified inspection is immutable. Opening a new linked inspection.', 'info');
          navigate(`/inspections?new=1&reg=${encodeURIComponent(inspection.registration_number)}&previous=${encodeURIComponent(addForm.inspection_id)}`);
          setAddOpen(false);
          return;
        }
      }
      toast(err.message, 'error');
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyDoc) return;
    try {
      await apiFetch(`/api/documents/${verifyDoc.id}/verify`, {
        method: 'POST',
        body: JSON.stringify({
          doc_category: verifyDoc.doc_category,
          status: verifyForm.status,
          remarks: verifyForm.remarks,
        }),
      });
      toast(`Verification status updated to ${verifyForm.status}.`);
      setVerifyDoc(null);
      load();
    } catch (err: any) {
      if (err.status === 409 && verifyDoc?.registration_number) {
        toast('Verified inspection is immutable. Opening a new linked inspection.', 'info');
        navigate(`/inspections?new=1&reg=${encodeURIComponent(verifyDoc.registration_number)}&previous=${encodeURIComponent(verifyDoc.inspection_id)}`);
        setVerifyDoc(null);
        return;
      }
      toast(err.message, 'error');
    }
  };

  const viewHistory = async (doc: any) => {
    try {
      const res = await apiFetch(`/api/documents/${doc.doc_category}/${doc.id}/history`);
      setHistData(res.history);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const counts = {
    expired: docs.filter((d) => d.verification_status === 'EXPIRED' || d.is_expired_flag).length,
    missing: docs.filter((d) => d.verification_status === 'MISSING').length,
    inconsistent: docs.filter((d) => d.verification_status === 'INCONSISTENT').length,
    verified: docs.filter((d) => d.verification_status === 'VERIFIED').length,
  };

  return (
    <div>
      <PageHeader
        title="Document Verification"
        subtitle="Upload identity & vehicle documents, highlight expired/missing/inconsistent records, and log manual officer checks."
        actions={
          hasPerm('documents:verify') && (
            <button onClick={() => setAddOpen(true)} className="btn-primary">
              <Plus className="h-4 w-4" />
              Upload / Record Document
            </button>
          )
        }
      />

      <AdvisoryBanner text="Manual Verification Prototype: No external government database (Vahan, Sarathi, UIDAI) is connected. Officers must verify physical documents according to official procedure." />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card p-3.5 border-l-4 border-l-emerald-500">
          <p className="text-[11px] font-bold uppercase text-slate-500">Verified (Manual)</p>
          <p className="text-2xl font-bold tabular-nums text-emerald-700">{counts.verified}</p>
        </div>
        <div className="card p-3.5 border-l-4 border-l-rose-500">
          <p className="text-[11px] font-bold uppercase text-slate-500">Expired Highlighted</p>
          <p className="text-2xl font-bold tabular-nums text-rose-700">{counts.expired}</p>
        </div>
        <div className="card p-3.5 border-l-4 border-l-amber-500">
          <p className="text-[11px] font-bold uppercase text-slate-500">Missing Docs</p>
          <p className="text-2xl font-bold tabular-nums text-amber-700">{counts.missing}</p>
        </div>
        <div className="card p-3.5 border-l-4 border-l-orange-500">
          <p className="text-[11px] font-bold uppercase text-slate-500">Inconsistent</p>
          <p className="text-2xl font-bold tabular-nums text-orange-700">{counts.inconsistent}</p>
        </div>
      </div>

      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} placeholder="Search document no, type, vehicle..." className="input pl-9" />
          </div>
          <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} className="input md:col-span-3">
            <option value="">All Categories</option>
            <option value="IDENTITY">Identity Documents</option>
            <option value="VEHICLE">Vehicle Documents</option>
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input md:col-span-3">
            <option value="">All Statuses</option>
            {VERIF_STATUSES.map((s) => (
              <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
            ))}
          </select>
          <button onClick={load} className="btn-secondary md:col-span-1">Apply</button>
        </div>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : docs.length === 0 ? (
        <EmptyState title="No document records found" />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Document</th>
                  <th className="th">Inspection / Vehicle</th>
                  <th className="th">Authority / Expiry</th>
                  <th className="th">Verification Status</th>
                  <th className="th">Verified By</th>
                  <th className="th text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {docs.map((doc) => (
                  <tr
                    key={`${doc.doc_category}-${doc.id}`}
                    className={`hover:bg-slate-50 ${
                      doc.verification_status === 'INCONSISTENT' || doc.verification_status === 'MISSING' || doc.is_expired_flag
                        ? 'bg-rose-50/30'
                        : ''
                    }`}
                  >
                    <td className="td">
                      <div className="font-semibold text-slate-900">{doc.document_type}</div>
                      <div className="text-xs font-mono text-slate-500">{doc.document_number || 'Unnumbered'} · {doc.doc_category}</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-mono font-semibold text-blue-700">{doc.inspection_ref}</div>
                      <div className="text-slate-600">{doc.registration_number}</div>
                    </td>
                    <td className="td text-xs">
                      <div>{doc.issuing_authority || '—'}</div>
                      <div className={doc.is_expired_flag ? 'font-bold text-rose-700 flex items-center gap-1' : 'text-slate-500'}>
                        {doc.is_expired_flag && <AlertCircle className="h-3 w-3" />}
                        Exp: {doc.expiry_date ? formatDate(doc.expiry_date) : 'N/A'}
                      </div>
                    </td>
                    <td className="td">
                      <Badge status={doc.verification_status} />
                      <div className="mt-0.5 text-[10px] text-slate-400">Manual check only</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{doc.last_verified_by || 'Pending'}</div>
                      <div className="text-slate-500">{doc.last_verified_at ? formatDateTime(doc.last_verified_at) : ''}</div>
                    </td>
                    <td className="td text-right whitespace-nowrap">
                      <div className="inline-flex gap-1">
                        <button onClick={() => viewHistory(doc)} className="btn-secondary !px-2 !py-1 text-xs" title="Audit history">
                          <History className="h-3.5 w-3.5" />
                        </button>
                        {hasPerm('documents:verify') && (
                          <button
                            onClick={() => {
                              setVerifyDoc(doc);
                              setVerifyForm({ status: doc.verification_status, remarks: doc.remarks || '' });
                            }}
                            className="btn-primary !px-2.5 !py-1 text-xs"
                          >
                            <FileCheck2 className="h-3.5 w-3.5" />
                            Verify
                          </button>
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

      {/* Upload / Record Document Modal */}
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Record / Upload Document" subtitle="Supports OCR text-hint extraction for manual officer verification.">
        <form onSubmit={handleAdd} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Inspection *</label>
              <select required value={addForm.inspection_id} onChange={(e) => setAddForm({ ...addForm, inspection_id: e.target.value })} className="input">
                {inspections.map((i) => (
                  <option key={i.id} value={i.id}>{i.reference_no} — {i.registration_number}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Document Category</label>
              <select value={addForm.doc_category} onChange={(e) => setAddForm({ ...addForm, doc_category: e.target.value, document_type: e.target.value === 'IDENTITY' ? 'Driving Licence' : 'RC' })} className="input">
                <option value="VEHICLE">Vehicle Document</option>
                <option value="IDENTITY">Identity Document</option>
              </select>
            </div>
            <div>
              <label className="label">Document Type *</label>
              <select value={addForm.document_type} onChange={(e) => setAddForm({ ...addForm, document_type: e.target.value })} className="input">
                {addForm.doc_category === 'IDENTITY' ? (
                  <>
                    <option value="Driving Licence">Driving Licence</option>
                    <option value="Voter ID">Voter ID</option>
                    <option value="Passport">Passport</option>
                    <option value="Identity Document">Other Identity Document</option>
                  </>
                ) : (
                  <>
                    <option value="RC">Registration Certificate (RC)</option>
                    <option value="Insurance">Vehicle Insurance</option>
                    <option value="Goods Permit">Goods Permit</option>
                    <option value="PUC Certificate">PUC Certificate</option>
                    <option value="Commercial Invoice">Commercial Invoice</option>
                  </>
                )}
              </select>
            </div>
            <div><label className="label">Document Number</label><input value={addForm.document_number} onChange={(e) => setAddForm({ ...addForm, document_number: e.target.value })} className="input" /></div>
            <div><label className="label">Issuing Authority</label><input value={addForm.issuing_authority} onChange={(e) => setAddForm({ ...addForm, issuing_authority: e.target.value })} className="input" /></div>
            <div><label className="label">Expiry Date</label><input type="date" value={addForm.expiry_date} onChange={(e) => setAddForm({ ...addForm, expiry_date: e.target.value })} className="input" /></div>
            <div>
              <label className="label">Initial Status</label>
              <select value={addForm.verification_status} onChange={(e) => setAddForm({ ...addForm, verification_status: e.target.value })} className="input">
                {VERIF_STATUSES.map((s) => (
                  <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Document Photograph / File (Optional)</label>
              <input
                ref={documentCameraRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                className="hidden"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              />
              <input
                ref={documentUploadRef}
                type="file"
                accept=".jpg,.jpeg,.png,.pdf,.webp"
                className="hidden"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              />
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => documentCameraRef.current?.click()} className="btn-secondary justify-center text-xs">
                  <Camera className="h-4 w-4" /> Capture
                </button>
                <button type="button" onClick={() => documentUploadRef.current?.click()} className="btn-secondary justify-center text-xs">
                  <Upload className="h-4 w-4" /> Upload
                </button>
              </div>
              {uploadFile && (
                <p className="mt-2 truncate rounded-md bg-slate-50 px-2 py-1.5 text-xs font-medium text-slate-600">Selected: {uploadFile.name}</p>
              )}
            </div>
          </div>
          <div><label className="label">Remarks</label><textarea rows={2} value={addForm.remarks} onChange={(e) => setAddForm({ ...addForm, remarks: e.target.value })} className="input" /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAddOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Document</button>
          </div>
        </form>
      </Modal>

      {/* Manual Verify Modal */}
      <Modal open={Boolean(verifyDoc)} onClose={() => setVerifyDoc(null)} title={`Manual Verification — ${verifyDoc?.document_type}`} size="md">
        <form onSubmit={handleVerify} className="space-y-4">
          <div className="rounded-lg bg-slate-50 p-3 text-xs">
            <div><strong>Document No:</strong> {verifyDoc?.document_number || 'Unnumbered'}</div>
            <div><strong>Vehicle:</strong> {verifyDoc?.registration_number} ({verifyDoc?.inspection_ref})</div>
          </div>
          <div>
            <label className="label">Verification Status</label>
            <select value={verifyForm.status} onChange={(e) => setVerifyForm({ ...verifyForm, status: e.target.value })} className="input">
              {VERIF_STATUSES.map((s) => (
                <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Officer Verification Remarks</label>
            <textarea rows={3} required value={verifyForm.remarks} onChange={(e) => setVerifyForm({ ...verifyForm, remarks: e.target.value })} placeholder="State visual/manual observations..." className="input" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setVerifyDoc(null)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Record Verification</button>
          </div>
        </form>
      </Modal>

      {/* History Modal */}
      <Modal open={Boolean(histData)} onClose={() => setHistData(null)} title="Document Verification Audit History" size="md">
        <div className="space-y-2.5">
          {histData?.map((h) => (
            <div key={h.id} className="rounded-lg border border-slate-200 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">{h.verified_by_name}</span>
                <Badge status={h.status} />
              </div>
              <p className="mt-1 text-slate-600">{h.remarks || 'No remarks'}</p>
              <p className="mt-1 text-[10px] text-slate-400">{formatDateTime(h.verified_at)} · Method: {h.method}</p>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
};
