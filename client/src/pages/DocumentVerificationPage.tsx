import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, FileCheck2, History, AlertCircle, Camera, Upload, QrCode, Printer, Download, ShieldCheck, ShieldAlert } from 'lucide-react';
import { toDataURL } from 'qrcode';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState, AdvisoryBanner } from '../components/ui';
import { useToast } from '../components/ui/Toast';

const VERIF_STATUSES = ['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW'];
const AADHAAR_TYPES = ['aadhaar', 'aadhar', 'adhaar', 'adhar'];

function isAadhaarType(type: unknown) {
  return AADHAAR_TYPES.includes(String(type || '').trim().toLowerCase());
}

function escapeHtml(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
}

export const DocumentVerificationPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [docs, setDocs] = useState<any[]>([]);
  const [inspections, setInspections] = useState<any[]>([]);
  const [drivers, setDrivers] = useState<any[]>([]);
  const [passengers, setPassengers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [q, setQ] = useState('');

  const [addOpen, setAddOpen] = useState(false);
  const [verifyDoc, setVerifyDoc] = useState<any | null>(null);
  const [histData, setHistData] = useState<any[] | null>(null);
  const [passModal, setPassModal] = useState<{ pass: any; qrDataUrl: string; payload: string } | null>(null);

  const [addForm, setAddForm] = useState({
    inspection_id: '',
    doc_category: 'VEHICLE',
    person_type: 'DRIVER',
    person_id: '',
    document_type: 'RC',
    document_number: '',
    holder_name: '',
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

      const [dRes, iRes, pRes] = await Promise.all([
        apiFetch(`/api/documents?${qs.toString()}`),
        apiFetch('/api/inspections'),
        apiFetch('/api/persons').catch(() => ({ drivers: [], passengers: [] })),
      ]);
      setDocs(dRes.documents);
      setInspections(iRes.inspections);
      setDrivers(pRes.drivers || []);
      setPassengers(pRes.passengers || []);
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

  const personsForInspection = (inspectionId: string, personType: string) => {
    const list = personType === 'PASSENGER' ? passengers : drivers;
    return list.filter((p) => String(p.inspection_id) === String(inspectionId));
  };

  const openUploadModal = () => {
    const targetInspection =
      inspections.find((item) => String(item.id) === String(addForm.inspection_id)) || inspections[0];
    const inspectionId = targetInspection ? String(targetInspection.id) : addForm.inspection_id;
    const linked = personsForInspection(inspectionId, addForm.person_type)[0];
    setAddForm((f) => ({
      ...f,
      inspection_id: inspectionId || f.inspection_id,
      person_id: linked ? String(linked.id) : '',
    }));
    setAddOpen(true);
  };

  const showPass = async (pass: any) => {
    const payload = `${window.location.origin}/verify-pass/${encodeURIComponent(pass.pass_code)}?token=${encodeURIComponent(pass.signature || '')}`;
    const qrDataUrl = await toDataURL(payload, { width: 320, margin: 1, errorCorrectionLevel: 'M' });
    setPassModal({ pass, qrDataUrl, payload });
  };

  const viewPass = async (doc: any) => {
    try {
      const res = await apiFetch(`/api/documents/passes/${encodeURIComponent(doc.pass_code)}`);
      await showPass(res.pass);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const printPass = () => {
    if (!passModal) return;
    const { pass, qrDataUrl } = passModal;
    const win = window.open('', '_blank', 'width=760,height=920');
    if (!win) {
      toast('Please allow pop-ups to print the verification pass.', 'error');
      return;
    }
    const row = (label: string, value: unknown) =>
      `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value ?? '—')}</td></tr>`;
    win.document.write(`<!doctype html>
      <html><head><meta charset="utf-8" /><title>Identity Verification Pass ${escapeHtml(pass.pass_code)}</title>
      <style>
        body { font-family: Arial, sans-serif; padding: 32px; color: #0f172a; }
        .card { max-width: 640px; margin: 0 auto; border: 2px solid #1e3a8a; border-radius: 16px; padding: 24px; }
        h1 { margin: 0 0 4px; font-size: 20px; color: #1e3a8a; }
        .sub { color: #475569; font-size: 12px; margin-bottom: 18px; }
        .grid { display: flex; gap: 24px; align-items: center; }
        .qr img { width: 220px; height: 220px; border: 1px solid #cbd5e1; padding: 8px; border-radius: 10px; }
        table { width: 100%; border-collapse: collapse; font-size: 13px; }
        th { text-align: left; color: #475569; font-weight: 600; padding: 6px 8px 6px 0; width: 38%; vertical-align: top; }
        td { padding: 6px 0; font-weight: 600; }
        .badge { display: inline-block; margin-top: 12px; padding: 4px 10px; border-radius: 999px; background: #dcfce7; color: #166534; font-size: 12px; font-weight: 700; }
        .foot { margin-top: 18px; border-top: 1px dashed #cbd5e1; padding-top: 12px; font-size: 11px; color: #64748b; }
      </style></head>
      <body><div class="card">
        <h1>Shivamogga District Police — Identity Verification Pass</h1>
        <div class="sub">Signed Aadhaar match pass issued through ECPMS manual document verification.</div>
        <div class="grid">
          <div class="qr"><img src="${qrDataUrl}" alt="Verification QR" /></div>
          <div>
            <table>
              ${row('Pass Code', pass.pass_code)}
              ${row('Person Name', pass.person_name)}
              ${row('Aadhaar (Masked)', pass.aadhaar_masked)}
              ${row('Issued At', pass.issued_at)}
              ${row('Verified By', `${pass.verified_by_name || ''}${pass.verified_by_badge ? ` (${pass.verified_by_badge})` : ''}`)}
              ${row('Inspection', pass.inspection_ref)}
              ${row('Vehicle', pass.registration_number)}
              ${row('Check Post', pass.check_post_name)}
            </table>
            <span class="badge">NAME + AADHAAR MATCHED · ${escapeHtml(pass.status)}</span>
          </div>
        </div>
        <div class="foot">Manual verification prototype — no external UIDAI API is connected. Scan the QR or open the signed verification link to validate this pass. Contains masked Aadhaar details only.</div>
      </div></body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 350);
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const fd = new FormData();
      Object.entries(addForm).forEach(([k, v]) => fd.append(k, String(v)));
      if (uploadFile) fd.append('file', uploadFile);
      const res = await apiFetch('/api/documents', { method: 'POST', body: fd });
      const mismatch = res.aadhaar_match && !res.aadhaar_match.matched;
      toast(res.message || 'Document uploaded & logged for manual verification.', mismatch ? 'error' : res.pass ? 'info' : 'success');
      setAddOpen(false);
      setUploadFile(null);
      setAddForm((f) => ({ ...f, document_number: '', holder_name: '', remarks: '', person_id: '' }));
      await load();
      if (res.pass) await showPass(res.pass);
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
      const res = await apiFetch(`/api/documents/${verifyDoc.id}/verify`, {
        method: 'POST',
        body: JSON.stringify({
          doc_category: verifyDoc.doc_category,
          status: verifyForm.status,
          remarks: verifyForm.remarks,
        }),
      });
      toast(res.message || `Verification status updated to ${verifyForm.status}.`, res.pass ? 'info' : 'success');
      setVerifyDoc(null);
      await load();
      if (res.pass) await showPass(res.pass);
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

  const isAadhaarForm = addForm.doc_category === 'IDENTITY' && isAadhaarType(addForm.document_type);
  const verifyIsAadhaar = Boolean(verifyDoc && verifyDoc.doc_category === 'IDENTITY' && isAadhaarType(verifyDoc.document_type));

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
        subtitle="Upload identity & vehicle documents, verify Aadhaar name/number against the linked person, and issue signed QR verification passes."
        actions={
          hasPerm('documents:verify') && (
            <button onClick={openUploadModal} className="btn-primary">
              <Plus className="h-4 w-4" />
              Upload / Record Document
            </button>
          )
        }
      />

      <AdvisoryBanner text="Manual Verification Prototype: No external government database (Vahan, Sarathi, UIDAI) is connected. Aadhaar name and number are matched only against the driver/passenger record entered at the check post; a signed QR pass is issued only when both match and the document is VERIFIED." />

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
                      {doc.doc_category === 'IDENTITY' && doc.holder_name && (
                        <div className="mt-1 text-xs text-slate-600">Holder: <span className="font-medium text-slate-800">{doc.holder_name}</span></div>
                      )}
                      {doc.aadhaar_match && (
                        <div
                          className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            doc.aadhaar_match.matched ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                          }`}
                          title={(doc.aadhaar_match.reasons || []).join(' ') || 'Aadhaar name and number match the linked person record'}
                        >
                          {doc.aadhaar_match.matched ? <ShieldCheck className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
                          {doc.aadhaar_match.matched ? 'Name + Aadhaar matched' : 'Aadhaar mismatch'}
                        </div>
                      )}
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
                      {doc.pass_code && (
                        <div className="mt-1 text-[10px] font-semibold text-emerald-700">
                          QR Pass issued {doc.pass_issued_at ? formatDate(doc.pass_issued_at) : ''}
                        </div>
                      )}
                    </td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{doc.last_verified_by || 'Pending'}</div>
                      <div className="text-slate-500">{doc.last_verified_at ? formatDateTime(doc.last_verified_at) : ''}</div>
                    </td>
                    <td className="td text-right whitespace-nowrap">
                      <div className="inline-flex gap-1">
                        {doc.pass_code && (
                          <button onClick={() => viewPass(doc)} className="btn-secondary !px-2 !py-1 text-xs text-emerald-700" title="Open QR verification pass">
                            <QrCode className="h-3.5 w-3.5" />
                            QR Pass
                          </button>
                        )}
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
      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Record / Upload Document" subtitle="Supports OCR text-hint extraction for manual officer verification. Aadhaar + linked person match unlocks a signed QR pass.">
        <form onSubmit={handleAdd} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Inspection *</label>
              <select
                required
                value={addForm.inspection_id}
                onChange={(e) => {
                  const inspectionId = e.target.value;
                  const linked = personsForInspection(inspectionId, addForm.person_type)[0];
                  setAddForm({ ...addForm, inspection_id: inspectionId, person_id: linked ? String(linked.id) : '' });
                }}
                className="input"
              >
                {inspections.map((i) => (
                  <option key={i.id} value={i.id}>{i.reference_no} — {i.registration_number}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Document Category</label>
              <select
                value={addForm.doc_category}
                onChange={(e) => {
                  const category = e.target.value;
                  setAddForm({
                    ...addForm,
                    doc_category: category,
                    document_type: category === 'IDENTITY' ? 'Driving Licence' : 'RC',
                    holder_name: '',
                    document_number: '',
                  });
                }}
                className="input"
              >
                <option value="VEHICLE">Vehicle Document</option>
                <option value="IDENTITY">Identity Document</option>
              </select>
            </div>
            {addForm.doc_category === 'IDENTITY' && (
              <>
                <div>
                  <label className="label">Linked Person Type *</label>
                  <select
                    value={addForm.person_type}
                    onChange={(e) => {
                      const personType = e.target.value;
                      const linked = personsForInspection(addForm.inspection_id, personType)[0];
                      setAddForm({ ...addForm, person_type: personType, person_id: linked ? String(linked.id) : '' });
                    }}
                    className="input"
                  >
                    <option value="DRIVER">Driver</option>
                    <option value="PASSENGER">Passenger</option>
                  </select>
                </div>
                <div>
                  <label className="label">Linked Person {isAadhaarForm ? '*' : ''}</label>
                  <select
                    required={isAadhaarForm}
                    value={addForm.person_id}
                    onChange={(e) => setAddForm({ ...addForm, person_id: e.target.value })}
                    className="input"
                  >
                    <option value="">{isAadhaarForm ? 'Select linked person...' : 'Auto (first matching person)'}</option>
                    {personsForInspection(addForm.inspection_id, addForm.person_type).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} · {p.id_type || 'ID'} {p.id_number_display || ''}
                      </option>
                    ))}
                  </select>
                  {isAadhaarForm && personsForInspection(addForm.inspection_id, addForm.person_type).length === 0 && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600">
                      No {addForm.person_type.toLowerCase()} is recorded for this inspection. Add the person first in Driver &amp; Passenger Details.
                    </p>
                  )}
                </div>
              </>
            )}
            <div>
              <label className="label">Document Type *</label>
              <select
                value={addForm.document_type}
                onChange={(e) => setAddForm({ ...addForm, document_type: e.target.value, holder_name: '', document_number: '' })}
                className="input"
              >
                {addForm.doc_category === 'IDENTITY' ? (
                  <>
                    <option value="Aadhaar">Aadhaar</option>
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
            {isAadhaarForm ? (
              <>
                <div>
                  <label className="label">Name on Aadhaar *</label>
                  <input
                    required
                    value={addForm.holder_name}
                    onChange={(e) => setAddForm({ ...addForm, holder_name: e.target.value })}
                    placeholder="Exactly as printed on Aadhaar"
                    className="input"
                  />
                </div>
                <div>
                  <label className="label">Aadhaar Number (12 digits) *</label>
                  <input
                    required
                    value={addForm.document_number}
                    onChange={(e) => setAddForm({ ...addForm, document_number: e.target.value.replace(/\D/g, '').slice(0, 12) })}
                    placeholder="12-digit Aadhaar number"
                    inputMode="numeric"
                    maxLength={12}
                    pattern="\d{12}"
                    title="Aadhaar number must be exactly 12 digits"
                    className="input font-mono"
                  />
                </div>
              </>
            ) : (
              <div><label className="label">Document Number</label><input value={addForm.document_number} onChange={(e) => setAddForm({ ...addForm, document_number: e.target.value })} className="input" /></div>
            )}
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
          {isAadhaarForm && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
              <div className="flex items-start gap-2">
                <QrCode className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">Aadhaar identity match required</p>
                  <p className="mt-0.5 text-blue-800">
                    The name on Aadhaar and the 12-digit Aadhaar number must both match the linked person&apos;s recorded name and ID. A signed QR verification pass is generated only when both match and the document status is VERIFIED.
                  </p>
                  {(() => {
                    const linked = personsForInspection(addForm.inspection_id, addForm.person_type).find(
                      (p) => String(p.id) === String(addForm.person_id)
                    );
                    return linked ? (
                      <p className="mt-1.5 font-medium">
                        Must match: {linked.full_name} · {linked.id_type || 'ID'} {linked.id_number_display || ''}
                      </p>
                    ) : null;
                  })()}
                  {addForm.verification_status === 'VERIFIED' && (
                    <p className="mt-1 text-blue-700">Status VERIFIED will issue the QR pass immediately if the match succeeds.</p>
                  )}
                </div>
              </div>
            </div>
          )}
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
            {verifyDoc?.doc_category === 'IDENTITY' && (
              <div><strong>Linked Person:</strong> {verifyDoc?.aadhaar_match?.person_name || '—'}</div>
            )}
          </div>
          {verifyIsAadhaar && verifyDoc?.aadhaar_match && (
            <div
              className={`rounded-lg border p-3 text-xs ${
                verifyDoc.aadhaar_match.matched ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                {verifyDoc.aadhaar_match.matched ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
                {verifyDoc.aadhaar_match.matched ? 'Aadhaar name and number match the linked person' : 'Aadhaar details do not match the linked person'}
              </div>
              <div className="mt-1.5 space-y-0.5">
                <div><strong>Name on Aadhaar:</strong> {verifyDoc.holder_name || '—'} ({verifyDoc.aadhaar_match.name_matched ? 'matched' : 'not matched'})</div>
                <div><strong>Aadhaar on record:</strong> {verifyDoc.document_number || '—'} ({verifyDoc.aadhaar_match.aadhaar_matched ? 'matched' : 'not matched'})</div>
              </div>
              {!verifyDoc.aadhaar_match.matched && (
                <ul className="mt-1.5 list-disc pl-4 text-[11px]">
                  {(verifyDoc.aadhaar_match.reasons || []).map((r: string) => <li key={r}>{r}</li>)}
                </ul>
              )}
              {verifyDoc.aadhaar_match.matched && (
                <p className="mt-1.5 text-[11px] text-emerald-800">Setting status to VERIFIED issues the signed QR verification pass.</p>
              )}
            </div>
          )}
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

      {/* Identity Verification Pass (QR) Modal */}
      <Modal
        open={Boolean(passModal)}
        onClose={() => setPassModal(null)}
        title="Identity Verification Pass — QR Generated"
        subtitle="Signed pass issued after Aadhaar name and number matched the linked person record."
        size="lg"
      >
        {passModal && (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 sm:flex-row">
              <img src={passModal.qrDataUrl} alt={`Verification QR for ${passModal.pass.pass_code}`} className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-2" />
              <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                    <ShieldCheck className="h-3.5 w-3.5" /> NAME + AADHAAR MATCHED
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${passModal.pass.status === 'ACTIVE' ? 'bg-blue-100 text-blue-800' : 'bg-rose-100 text-rose-800'}`}>
                    {passModal.pass.status}
                  </span>
                </div>
                <div><span className="text-slate-500">Pass Code:</span> <span className="font-mono font-bold text-slate-900">{passModal.pass.pass_code}</span></div>
                <div><span className="text-slate-500">Person:</span> <span className="font-semibold text-slate-900">{passModal.pass.person_name}</span></div>
                <div><span className="text-slate-500">Aadhaar (Masked):</span> <span className="font-mono font-semibold text-slate-900">{passModal.pass.aadhaar_masked}</span></div>
                <div><span className="text-slate-500">Issued:</span> {passModal.pass.issued_at ? formatDateTime(passModal.pass.issued_at) : '—'}</div>
                <div>
                  <span className="text-slate-500">Verified By:</span> {passModal.pass.verified_by_name || '—'}
                  {passModal.pass.verified_by_badge ? ` (${passModal.pass.verified_by_badge})` : ''}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-3">
              <div><div className="text-[10px] font-bold uppercase text-slate-500">Inspection</div><div className="font-mono font-semibold text-blue-700">{passModal.pass.inspection_ref || '—'}</div></div>
              <div><div className="text-[10px] font-bold uppercase text-slate-500">Vehicle</div><div className="font-semibold text-slate-900">{passModal.pass.registration_number || '—'}</div></div>
              <div><div className="text-[10px] font-bold uppercase text-slate-500">Check Post</div><div className="font-semibold text-slate-900">{passModal.pass.check_post_name || '—'}</div></div>
            </div>
            <p className="text-[11px] text-slate-500">
              Scanning this QR opens the signed public verification page with masked details only. Raw Aadhaar is never shown.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setPassModal(null)} className="btn-secondary">Close</button>
              <a href={passModal.qrDataUrl} download={`identity-pass-${passModal.pass.pass_code}.png`} className="btn-secondary">
                <Download className="h-4 w-4" /> Download QR
              </a>
              <button type="button" onClick={printPass} className="btn-primary">
                <Printer className="h-4 w-4" /> Print Pass
              </button>
            </div>
          </div>
        )}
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
