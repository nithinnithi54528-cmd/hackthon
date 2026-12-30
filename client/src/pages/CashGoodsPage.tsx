import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, CheckCircle2, Banknote, Package, ShieldAlert, FileText, Camera, Video, Square, Upload } from 'lucide-react';
import { apiFetch, buildAuthFileUrl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatINR, formatDate } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState, AdvisoryBanner } from '../components/ui';
import { useToast } from '../components/ui/Toast';

type Tab = 'cash' | 'goods' | 'prohibited' | 'seizures';

export const CashGoodsPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('cash');
  const [data, setData] = useState<any | null>(null);
  const [inspections, setInspections] = useState<any[]>([]);
  const [evidence, setEvidence] = useState<any[]>([]);
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const [video, setVideo] = useState<Blob | null>(null);
  const [videoPreview, setVideoPreview] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [recording, setRecording] = useState(false);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const photoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoUploadRef = useRef<HTMLInputElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const videoChunksRef = useRef<Blob[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [approveItem, setApproveItem] = useState<any | null>(null);
  const [approveForm, setApproveForm] = useState({ decision: 'APPROVED', remarks: '' });

  const [form, setForm] = useState<any>({
    inspection_id: '',
    declared_amount: '',
    observed_amount: '',
    purpose: '',
    supporting_doc_ref: '',
    remarks: '',
    goods_category: 'Commercial Parcels',
    description: '',
    quantity: '',
    estimated_value: '',
    commercial_details: '',
    category: 'LIQUOR',
    suspected_item: '',
    action_type: 'DETAINED',
    item_description: '',
    legal_procedure_ref: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [cgRes, iRes, evRes] = await Promise.all([
        apiFetch('/api/cash-goods'),
        apiFetch('/api/inspections'),
        apiFetch('/api/evidence?entity_type=CASH_GOODS').catch(() => ({ evidence: [] })),
      ]);
      setData(cgRes);
      setInspections(iRes.inspections);
      setEvidence(evRes.evidence || []);
      if (!form.inspection_id && iRes.inspections[0]) {
        setForm((f: any) => ({ ...f, inspection_id: String(iRes.inspections[0].id) }));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!cameraOpen || !cameraVideoRef.current || !cameraStreamRef.current) return;
    cameraVideoRef.current.srcObject = cameraStreamRef.current;
  }, [cameraOpen]);

  useEffect(() => {
    return () => {
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      if (videoPreview) URL.revokeObjectURL(videoPreview);
    };
  }, [videoPreview]);

  const openCamera = async () => {
    setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera requires a supported browser and secure HTTPS/localhost access.');
      return;
    }
    try {
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true,
      });
      cameraStreamRef.current = stream;
      setCameraOpen(true);
    } catch (err: any) {
      setCameraError(err?.name === 'NotAllowedError'
        ? 'Camera and microphone permission denied. Allow access and try again.'
        : 'Unable to open the camera on this device.');
    }
  };

  const closeCamera = () => {
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setRecording(false);
    setCameraOpen(false);
  };

  const capturePhoto = () => {
    const videoElement = cameraVideoRef.current;
    const canvas = photoCanvasRef.current;
    if (!videoElement || !canvas || videoElement.videoWidth === 0) return;
    canvas.width = videoElement.videoWidth;
    canvas.height = videoElement.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], `cash-photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
      setPhoto(file);
      setPhotoPreview(URL.createObjectURL(blob));
      toast('Cash photo captured.');
    }, 'image/jpeg', 0.92);
  };

  const startRecording = () => {
    const stream = cameraStreamRef.current;
    if (!stream) return;
    videoChunksRef.current = [];
    const supportedType = ['video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = supportedType
      ? new MediaRecorder(stream, { mimeType: supportedType })
      : new MediaRecorder(stream);
    mediaRecorderRef.current = recorder;
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) videoChunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(videoChunksRef.current, { type: recorder.mimeType || 'video/webm' });
      if (blob.size > 0) {
        if (videoPreview) URL.revokeObjectURL(videoPreview);
        setVideo(blob);
        setVideoPreview(URL.createObjectURL(blob));
        toast('Cash video captured.');
      }
      setRecording(false);
    };
    recorder.start();
    setRecording(true);
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab === 'cash' && !photo) {
      toast('Capture a cash photograph before saving the record.', 'error');
      return;
    }
    try {
      let endpoint = '/api/cash-goods/cash';
      let payload: any = { inspection_id: Number(form.inspection_id) };

      if (tab === 'cash') {
        endpoint = '/api/cash-goods/cash';
        payload = {
          ...payload,
          declared_amount: Number(form.declared_amount || 0),
          observed_amount: Number(form.observed_amount || 0),
          purpose: form.purpose,
          supporting_doc_ref: form.supporting_doc_ref,
          remarks: form.remarks,
        };
      } else if (tab === 'goods') {
        endpoint = '/api/cash-goods/goods';
        payload = {
          ...payload,
          goods_category: form.goods_category,
          description: form.description,
          quantity: form.quantity,
          estimated_value: Number(form.estimated_value || 0),
          commercial_details: form.commercial_details,
          purpose: form.purpose,
          supporting_doc_ref: form.supporting_doc_ref,
          remarks: form.remarks,
        };
      } else if (tab === 'prohibited') {
        endpoint = '/api/cash-goods/prohibited';
        payload = {
          ...payload,
          category: form.category,
          suspected_item: form.suspected_item,
          quantity: form.quantity,
          estimated_value: Number(form.estimated_value || 0),
          remarks: form.remarks,
        };
      } else {
        endpoint = '/api/cash-goods/seizures';
        payload = {
          ...payload,
          action_type: form.action_type,
          item_description: form.item_description,
          quantity: form.quantity,
          estimated_value: Number(form.estimated_value || 0),
          legal_procedure_ref: form.legal_procedure_ref,
          remarks: form.remarks,
        };
      }

      const res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });

      if (tab === 'cash' && photo) {
        const photoFd = new FormData();
        photoFd.append('file', photo);
        photoFd.append('entity_type', 'CASH_GOODS');
        photoFd.append('entity_id', String(res.id));
        photoFd.append('inspection_id', String(payload.inspection_id));
        photoFd.append('evidence_type', 'CASH_PHOTOGRAPH');
        photoFd.append('description', `Cash amount photograph for inspection ${payload.inspection_id}`);
        await apiFetch('/api/evidence/upload', { method: 'POST', body: photoFd });

        if (video) {
          const extension = video.type.includes('mp4') ? 'mp4' : 'webm';
          const videoFile = new File([video], `cash-video-${Date.now()}.${extension}`, { type: video.type });
          const videoFd = new FormData();
          videoFd.append('file', videoFile);
          videoFd.append('entity_type', 'CASH_GOODS');
          videoFd.append('entity_id', String(res.id));
          videoFd.append('inspection_id', String(payload.inspection_id));
          videoFd.append('evidence_type', 'CASH_VIDEO');
          videoFd.append('description', `Cash amount video for inspection ${payload.inspection_id}`);
          await apiFetch('/api/evidence/upload', { method: 'POST', body: videoFd });
        }
      }

      toast(res.message || 'Record saved successfully.');
      setModalOpen(false);
      closeCamera();
      setPhoto(null);
      setPhotoPreview('');
      setVideo(null);
      setVideoPreview('');
      load();
    } catch (err: any) {
      if (err.status === 409) {
        const selectedInspection = inspections.find((item) => Number(item.id) === Number(form.inspection_id));
        if (selectedInspection?.registration_number) {
          toast('Verified record is immutable. Opening a new linked inspection.', 'info');
          navigate(`/inspections?new=1&reg=${encodeURIComponent(selectedInspection.registration_number)}&previous=${encodeURIComponent(form.inspection_id)}`);
          setModalOpen(false);
          return;
        }
      }
      toast(err.message, 'error');
    }
  };

  const handleApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveItem) return;
    try {
      await apiFetch(`/api/cash-goods/seizures/${approveItem.id}/approve`, {
        method: 'POST',
        body: JSON.stringify(approveForm),
      });
      toast(`Supervisory decision logged: ${approveForm.decision}`);
      setApproveItem(null);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  if (loading) return <LoadingSpinner />;

  return (
    <div>
      <PageHeader
        title="Cash, Goods & Prohibited Material Monitoring"
        subtitle={`Monitoring threshold: ${formatINR(data?.cash_threshold_inr || 50000)} (configurable by Administrator).`}
        actions={
          hasPerm('cashgoods:manage') && (
            <button onClick={() => setModalOpen(true)} className="btn-primary">
              <Plus className="h-4 w-4" />
              Record {tab === 'cash' ? 'Cash' : tab === 'goods' ? 'Goods' : tab === 'prohibited' ? 'Suspected Material' : 'Detention / Seizure'}
            </button>
          )
        }
      />

      <AdvisoryBanner text="Important Legal Notice: Selecting a prohibited material category or crossing a cash monitoring threshold does NOT establish proof of a violation. All enforcement actions require authorized legal procedures and supervisory oversight." />

      <div className="mb-4 flex flex-wrap gap-2">
        {[
          { key: 'cash', label: `Cash (${data.cash.length})`, icon: Banknote },
          { key: 'goods', label: `Goods (${data.goods.length})`, icon: Package },
          { key: 'prohibited', label: `Prohibited / Suspected (${data.prohibited.length})`, icon: ShieldAlert },
          { key: 'seizures', label: `Seizure & Detention (${data.seizures.length})`, icon: FileText },
        ].map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setTab(key as Tab)}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
              tab === key ? 'bg-navy-900 text-white shadow' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      <div className="card overflow-hidden">
        {tab === 'cash' &&
          (data.cash.length === 0 ? (
            <EmptyState title="No cash inspection records" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Inspection / Vehicle</th>
                    <th className="th text-right">Declared</th>
                    <th className="th text-right">Observed</th>
                    <th className="th">Purpose &amp; Supporting Doc</th>
                    <th className="th">Flag</th>
                    <th className="th">Check Post</th>
                  </tr>
                </thead>
                <tbody>
                  {data.cash.map((c: any) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="td text-xs"><div className="font-mono font-bold text-blue-700">{c.inspection_ref}</div><div>{c.registration_number}</div></td>
                      <td className="td text-right tabular-nums font-medium">{formatINR(c.declared_amount)}</td>
                      <td className="td text-right tabular-nums font-bold text-slate-900">{formatINR(c.observed_amount)}</td>
                      <td className="td text-xs"><div>{c.purpose || '—'}</div><div className="text-slate-500">Doc: {c.supporting_doc_ref || 'None provided'}</div></td>
                      <td className="td">
                        {c.threshold_flagged ? <Badge status="WARNING" label="Review Flag" /> : <Badge status="COMPLETED" label="Logged" />}
                      </td>
                      <td className="td">
                        {evidence.filter((ev) => ev.entity_type === 'CASH_GOODS' && Number(ev.entity_id) === Number(c.id)).map((ev) => (
                          <a
                            key={ev.id}
                            href={buildAuthFileUrl(`/api/evidence/${ev.id}/download`)}
                            target="_blank"
                            rel="noreferrer"
                            className="block h-14 w-14 overflow-hidden rounded border border-slate-200 bg-slate-100"
                            title="Open captured cash photo"
                          >
                            <img src={buildAuthFileUrl(`/api/evidence/${ev.id}/download`)} alt="Captured cash evidence" className="h-full w-full object-cover" />
                          </a>
                        ))}
                        {evidence.filter((ev) => ev.entity_type === 'CASH_GOODS' && Number(ev.entity_id) === Number(c.id)).length === 0 && (
                          <span className="text-xs text-slate-400">No photo</span>
                        )}
                      </td>
                      <td className="td text-xs">{c.check_post_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}

        {tab === 'goods' &&
          (data.goods.length === 0 ? (
            <EmptyState title="No goods inspection records" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Inspection / Vehicle</th>
                    <th className="th">Category &amp; Description</th>
                    <th className="th">Quantity</th>
                    <th className="th text-right">Est. Value</th>
                    <th className="th">Commercial / Doc</th>
                    <th className="th">Check Post</th>
                  </tr>
                </thead>
                <tbody>
                  {data.goods.map((g: any) => (
                    <tr key={g.id} className="hover:bg-slate-50">
                      <td className="td text-xs"><div className="font-mono font-bold text-blue-700">{g.inspection_ref}</div><div>{g.registration_number}</div></td>
                      <td className="td text-xs"><div className="font-semibold text-slate-900">{g.goods_category}</div><div className="text-slate-600">{g.description}</div></td>
                      <td className="td text-xs">{g.quantity}</td>
                      <td className="td text-right tabular-nums font-medium">{formatINR(g.estimated_value)}</td>
                      <td className="td text-xs">{g.supporting_doc_ref || 'No invoice ref'}</td>
                      <td className="td text-xs">{g.check_post_name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}

        {tab === 'prohibited' &&
          (data.prohibited.length === 0 ? (
            <EmptyState title="No suspected prohibited material records" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Inspection / Vehicle</th>
                    <th className="th">Category</th>
                    <th className="th">Suspected Item (For Review Only)</th>
                    <th className="th">Qty / Value</th>
                    <th className="th">Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {data.prohibited.map((pm: any) => (
                    <tr key={pm.id} className="hover:bg-slate-50">
                      <td className="td text-xs"><div className="font-mono font-bold text-blue-700">{pm.inspection_ref}</div><div>{pm.registration_number}</div></td>
                      <td className="td"><Badge status="HIGH" label={pm.category.replace(/_/g, ' ')} /></td>
                      <td className="td text-xs"><div className="font-medium text-slate-900">{pm.suspected_item}</div><div className="text-[10px] text-slate-400">{pm.review_note}</div></td>
                      <td className="td text-xs"><div>{pm.quantity || '—'}</div><div className="font-semibold">{formatINR(pm.estimated_value)}</div></td>
                      <td className="td text-xs text-slate-600">{pm.remarks || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}

        {tab === 'seizures' &&
          (data.seizures.length === 0 ? (
            <EmptyState title="No seizure / detention records" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Reference</th>
                    <th className="th">Action Type</th>
                    <th className="th">Item Description</th>
                    <th className="th">Legal Ref</th>
                    <th className="th">Approval Status</th>
                    <th className="th text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.seizures.map((sr: any) => (
                    <tr key={sr.id} className="hover:bg-slate-50">
                      <td className="td text-xs"><div className="font-mono font-bold text-slate-900">{sr.reference_no}</div><div className="text-slate-500">{sr.registration_number}</div></td>
                      <td className="td"><Badge status={sr.action_type} /></td>
                      <td className="td text-xs"><div className="font-medium text-slate-800">{sr.item_description}</div><div className="text-slate-500">{sr.quantity} · {formatINR(sr.estimated_value)}</div></td>
                      <td className="td text-xs font-mono">{sr.legal_procedure_ref || '—'}</td>
                      <td className="td text-xs"><Badge status={sr.action_status} /><div className="text-[10px] text-slate-500 mt-0.5">{sr.approved_by_name ? `By ${sr.approved_by_name}` : 'Awaiting supervisor'}</div></td>
                      <td className="td text-right">
                        {hasPerm('seizures:approve') && sr.action_status === 'PENDING_SUPERVISORY_APPROVAL' && (
                          <button onClick={() => { setApproveItem(sr); setApproveForm({ decision: 'APPROVED', remarks: '' }); }} className="btn-primary !px-2.5 !py-1 text-xs">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Review
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </div>

      {/* Add Record Modal */}
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={`Log ${tab.toUpperCase()} Record`}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="label">Linked Inspection *</label>
            <select required value={form.inspection_id} onChange={(e) => setForm({ ...form, inspection_id: e.target.value })} className="input">
              {inspections.map((i) => (
                <option key={i.id} value={i.id}>{i.reference_no} — {i.registration_number} ({formatDate(i.inspection_date)})</option>
              ))}
            </select>
          </div>

          {tab === 'cash' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div><label className="label">Declared Cash (INR) *</label><input required type="number" min={0} value={form.declared_amount} onChange={(e) => setForm({ ...form, declared_amount: e.target.value })} className="input" /></div>
              <div><label className="label">Observed Cash (INR) *</label><input required type="number" min={0} value={form.observed_amount} onChange={(e) => setForm({ ...form, observed_amount: e.target.value })} className="input" /></div>
              <div><label className="label">Purpose</label><input value={form.purpose} onChange={(e) => setForm({ ...form, purpose: e.target.value })} className="input" /></div>
              <div><label className="label">Supporting Doc Ref</label><input value={form.supporting_doc_ref} onChange={(e) => setForm({ ...form, supporting_doc_ref: e.target.value })} className="input" /></div>
              <div className="sm:col-span-2">
                <label className="label">Cash Camera Evidence *</label>
                <canvas ref={photoCanvasRef} className="hidden" />

                {cameraError && (
                  <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{cameraError}</div>
                )}

                {!cameraOpen ? (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={openCamera}
                      className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-blue-300 bg-blue-50 px-4 py-5 text-sm font-bold text-blue-700 transition hover:border-blue-500 hover:bg-blue-100"
                    >
                      <Camera className="h-6 w-6" />
                      Open Live Camera
                    </button>
                    <button
                      type="button"
                      onClick={() => photoUploadRef.current?.click()}
                      className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm font-bold text-slate-700 transition hover:border-slate-500 hover:bg-slate-100"
                    >
                      <Upload className="h-6 w-6" />
                      Upload Photo
                    </button>
                    <input
                      ref={photoUploadRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const uploadedPhoto = e.target.files?.[0] || null;
                        if (!uploadedPhoto) return;
                        setPhoto(uploadedPhoto);
                        if (photoPreview) URL.revokeObjectURL(photoPreview);
                        setPhotoPreview(URL.createObjectURL(uploadedPhoto));
                      }}
                    />
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-300 bg-slate-950 p-3">
                    <video
                      ref={cameraVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="aspect-video w-full rounded-md bg-black object-contain"
                    />
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <button type="button" onClick={capturePhoto} className="btn-primary !bg-white !text-slate-900 justify-center">
                        <Camera className="h-4 w-4" /> Capture Photo
                      </button>
                      {recording ? (
                        <button type="button" onClick={stopRecording} className="btn-primary !bg-rose-600 justify-center">
                          <Square className="h-4 w-4" /> Stop Video
                        </button>
                      ) : (
                        <button type="button" onClick={startRecording} className="btn-primary justify-center">
                          <Video className="h-4 w-4" /> Record Video
                        </button>
                      )}
                      <button type="button" onClick={closeCamera} className="btn-secondary justify-center sm:col-span-1 col-span-2">
                        Close Camera
                      </button>
                    </div>
                  </div>
                )}

                {photoPreview && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="mb-2 text-xs font-bold text-slate-700">Captured Photo</p>
                    <img src={photoPreview} alt="Cash photo preview" className="h-48 w-full rounded-md object-contain bg-slate-900" />
                  </div>
                )}

                {videoPreview && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="mb-2 text-xs font-bold text-slate-700">Recorded Video</p>
                    <video src={videoPreview} controls className="h-48 w-full rounded-md bg-slate-900" />
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'goods' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div><label className="label">Goods Category *</label><input required value={form.goods_category} onChange={(e) => setForm({ ...form, goods_category: e.target.value })} className="input" /></div>
              <div><label className="label">Quantity *</label><input required value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} placeholder="e.g. 20 Cartons" className="input" /></div>
              <div className="sm:col-span-2"><label className="label">Description *</label><input required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="input" /></div>
              <div><label className="label">Estimated Value (INR)</label><input type="number" min={0} value={form.estimated_value} onChange={(e) => setForm({ ...form, estimated_value: e.target.value })} className="input" /></div>
              <div><label className="label">Supporting Invoice / Doc</label><input value={form.supporting_doc_ref} onChange={(e) => setForm({ ...form, supporting_doc_ref: e.target.value })} className="input" /></div>
            </div>
          )}

          {tab === 'prohibited' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Suspected Category</label>
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="input">
                  <option value="ILLEGAL_CASH">Suspected Illegal Cash</option>
                  <option value="LIQUOR">Suspected Liquor</option>
                  <option value="DRUGS">Suspected Drugs</option>
                  <option value="WEAPONS">Suspected Weapons</option>
                  <option value="OTHER_PROHIBITED">Other Prohibited Item</option>
                </select>
              </div>
              <div><label className="label">Quantity</label><input value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className="input" /></div>
              <div className="sm:col-span-2"><label className="label">Suspected Item Description *</label><input required value={form.suspected_item} onChange={(e) => setForm({ ...form, suspected_item: e.target.value })} className="input" /></div>
            </div>
          )}

          {tab === 'seizures' && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label">Action Type</label>
                <select value={form.action_type} onChange={(e) => setForm({ ...form, action_type: e.target.value })} className="input">
                  <option value="DETAINED">Detained</option>
                  <option value="REFERRED_FOR_EXAMINATION">Referred for Examination</option>
                  <option value="SEIZED">Seized (Legal Procedure)</option>
                </select>
              </div>
              <div><label className="label">Legal Procedure / Memo Ref</label><input value={form.legal_procedure_ref} onChange={(e) => setForm({ ...form, legal_procedure_ref: e.target.value })} className="input" /></div>
              <div className="sm:col-span-2"><label className="label">Item Description *</label><input required value={form.item_description} onChange={(e) => setForm({ ...form, item_description: e.target.value })} className="input" /></div>
              <div><label className="label">Quantity</label><input value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className="input" /></div>
              <div><label className="label">Estimated Value (INR)</label><input type="number" min={0} value={form.estimated_value} onChange={(e) => setForm({ ...form, estimated_value: e.target.value })} className="input" /></div>
            </div>
          )}

          <div><label className="label">Remarks</label><textarea rows={2} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} className="input" /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Record</button>
          </div>
        </form>
      </Modal>

      {/* Supervisory Approval Modal */}
      <Modal open={Boolean(approveItem)} onClose={() => setApproveItem(null)} title={`Supervisory Review — ${approveItem?.reference_no}`} size="md">
        <form onSubmit={handleApprove} className="space-y-4">
          <div className="rounded-lg bg-slate-50 p-3 text-xs">{approveItem?.item_description}</div>
          <div>
            <label className="label">Supervisory Decision</label>
            <select value={approveForm.decision} onChange={(e) => setApproveForm({ ...approveForm, decision: e.target.value })} className="input">
              <option value="APPROVED">Approved</option>
              <option value="RETURNED_FOR_REVIEW">Returned for Review</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </div>
          <div><label className="label">Remarks *</label><textarea required rows={3} value={approveForm.remarks} onChange={(e) => setApproveForm({ ...approveForm, remarks: e.target.value })} className="input" /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setApproveItem(null)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Submit Decision</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
