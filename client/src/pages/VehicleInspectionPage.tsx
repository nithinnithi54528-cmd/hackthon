import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Plus,
  Search,
  Sparkles,
  History,
  Eye,
  Upload,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Link2,
  Send,
  ShieldCheck,
  Flag,
  XCircle,
  FilePlus2,
  LoaderCircle,
  Camera,
} from 'lucide-react';
import { apiFetch, buildAuthFileUrl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/socket';
import { CheckPost } from '../types';
import { formatDate, formatDateTime, formatINR, humanizeLabel } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, EmptyState, AdvisoryBanner } from '../components/ui';
import { useToast } from '../components/ui/Toast';

const VERIFICATION_STATUSES = ['DRAFT', 'SUBMITTED', 'UNDER_VERIFICATION', 'VERIFIED', 'REJECTED', 'FLAGGED_FOR_REVIEW'];
const DOC_STATUSES = ['PENDING', 'VERIFIED', 'EXPIRED', 'MISSING', 'INCONSISTENT', 'REQUIRES_MANUAL_REVIEW'];
const VIOLATION_CATEGORIES = [
  'Suspected Illegal Cash Transportation',
  'Suspected Liquor Transportation',
  'Suspected Drug Transportation',
  'Suspected Weapons Transportation',
  'Other Suspected Prohibited Material',
  'Document Irregularities',
  'Other Election-Related Violations',
];

interface DocRow {
  doc_category: 'IDENTITY' | 'VEHICLE';
  document_type: string;
  document_number: string;
  expiry_date: string;
  verification_status: string;
  remarks: string;
}

const defaultDocs = (): DocRow[] => [
  { doc_category: 'VEHICLE', document_type: 'Registration Certificate (RC)', document_number: '', expiry_date: '', verification_status: 'PENDING', remarks: '' },
  { doc_category: 'VEHICLE', document_type: 'Insurance', document_number: '', expiry_date: '', verification_status: 'PENDING', remarks: '' },
  { doc_category: 'IDENTITY', document_type: 'Driving Licence', document_number: '', expiry_date: '', verification_status: 'PENDING', remarks: '' },
  { doc_category: 'IDENTITY', document_type: 'Voter ID', document_number: '', expiry_date: '', verification_status: 'PENDING', remarks: '' },
];

const emptyForm = () => ({
  check_post_id: '',
  registration_number: '',
  vehicle_type: 'Car',
  owner_name: '',
  purpose_of_travel: '',
  origin_location: '',
  destination: '',
  passenger_count: 1,
  observations: '',
  driver_name: '',
  driver_id_type: 'Driving Licence',
  driver_id_number: '',
  driver_licence: '',
  driver_licence_expiry: '',
  driver_licence_issue_date: '',
  driver_relation_name: '',
  driver_dob: '',
  driver_blood_group: '',
  driver_contact: '',
  driver_address: '',
});

export const VehicleInspectionPage: React.FC = () => {
  const { hasPerm, user, hasRole, refreshUser } = useAuth();
  const { toast } = useToast();
  const [params] = useSearchParams();

  const [inspections, setInspections] = useState<any[]>([]);
  const [checkPosts, setCheckPosts] = useState<CheckPost[]>([]);
  const [loading, setLoading] = useState(true);

  const [q, setQ] = useState(params.get('q') || '');
  const [cpFilter, setCpFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [syncFilter, setSyncFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');

  const [newOpen, setNewOpen] = useState(false);
  const [detailData, setDetailData] = useState<any | null>(null);
  const [historyData, setHistoryData] = useState<any | null>(null);
  const [historyPreview, setHistoryPreview] = useState<any | null>(null);
  const [dupCheck, setDupCheck] = useState<any | null>(null);
  const [vehicleProfile, setVehicleProfile] = useState<any | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [ocrNote, setOcrNote] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrReview, setOcrReview] = useState<any | null>(null);
  const [ocrDebugRawText, setOcrDebugRawText] = useState('');
  const [photoCategory, setPhotoCategory] = useState<'DRIVING_LICENCE' | 'VEHICLE' | 'RC' | 'INSURANCE' | 'OTHER'>('DRIVING_LICENCE');
  const [obsCategory, setObsCategory] = useState('');

  const [form, setForm] = useState(emptyForm());
  const [passengers, setPassengers] = useState<Array<{ full_name: string; relation_or_role: string; id_type: string; id_number: string }>>([]);
  const [docs, setDocs] = useState<DocRow[]>(defaultDocs());
  const [violationFlag, setViolationFlag] = useState(false);
  const [violation, setViolation] = useState({
    category: VIOLATION_CATEGORIES[0],
    severity: 'MEDIUM',
    description: '',
  });
  const [saving, setSaving] = useState(false);

  const [verifyRemarks, setVerifyRemarks] = useState('');
  const [correctionText, setCorrectionText] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  const detailIdRef = useRef<number | null>(null);
  detailIdRef.current = detailData?.inspection?.id ?? null;

  const fetchList = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (cpFilter) qs.set('check_post_id', cpFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (syncFilter) qs.set('sync_status', syncFilter);
      if (dateFilter) qs.set('date_from', dateFilter);

      const res = await apiFetch(`/api/inspections?${qs.toString()}`);
      setInspections(res.inspections || []);
    } catch (err: any) {
      if (!silent) toast(err.message, 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [q, cpFilter, statusFilter, syncFilter, dateFilter]);

  const loadCheckPosts = useCallback(async () => {
    try {
      const cpRes = await apiFetch<{ check_posts: CheckPost[] }>('/api/check-posts');
      const all = cpRes.check_posts || [];
      const allowed = user && user.role_code === 'CHECKPOST_OFFICER'
        ? all.filter((cp) => (user.assignedCheckPostIds || []).includes(cp.id))
        : all;
      setCheckPosts(allowed.length ? allowed : all);
      if (allowed[0]) {
        setForm((f) => (f.check_post_id ? f : { ...f, check_post_id: String(allowed[0].id) }));
      }
    } catch {
      // ignore transient error
    }
  }, [user]);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  useEffect(() => {
    loadCheckPosts();
  }, [loadCheckPosts]);

  const openDetail = useCallback(async (id: number, silent = false) => {
    try {
      const res = await apiFetch(`/api/inspections/${id}`);
      setDetailData(res);
    } catch (err: any) {
      if (!silent) toast(err.message, 'error');
    }
  }, []);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const refresh = () => {
      fetchList(true);
      if (detailIdRef.current) openDetail(detailIdRef.current, true);
    };
    const events = ['inspection:created', 'inspection:updated', 'inspection:submitted', 'inspection:verified', 'inspection:correction', 'sync:status'];
    events.forEach((ev) => socket.on(ev, refresh));
    const onAssignment = () => {
      refreshUser();
      loadCheckPosts();
      fetchList(true);
    };
    socket.on('checkpost:assigned', onAssignment);

    const onAlert = (payload: any) => {
      refresh();
      toast(
        `Unresolved case alert: vehicle ${payload.registration_number} has ${payload.unresolved_violation_count + payload.unresolved_case_count} pending case(s). New inspection ${payload.new_reference_no}.`,
        'info'
      );
    };
    socket.on('vehicle:unresolved-alert', onAlert);
    return () => {
      events.forEach((ev) => socket.off(ev, refresh));
      socket.off('checkpost:assigned', onAssignment);
      socket.off('vehicle:unresolved-alert', onAlert);
    };
  }, [fetchList, openDetail]);

  const applyVehicleProfile = (profile: any) => {
    if (!profile?.found || !profile.vehicle) return;
    const v = profile.vehicle;
    const d = profile.driver;
    const docsFromProfile = profile.documents || {};
    const pick = (val: any, fallback: any) => (val !== undefined && val !== null && String(val).trim() !== '' ? val : fallback);
    setForm((f) => ({
      ...f,
      registration_number: pick(v.registration_number, f.registration_number),
      vehicle_type: pick(v.vehicle_type, f.vehicle_type),
      owner_name: pick(v.owner_name, f.owner_name),
      passenger_count: profile.last_inspection?.passenger_count ?? f.passenger_count,
      purpose_of_travel: pick(profile.last_inspection?.purpose_of_travel, f.purpose_of_travel),
      origin_location: pick(profile.last_inspection?.origin_location, f.origin_location),
      destination: pick(profile.last_inspection?.destination, f.destination),
      driver_name: pick(d?.full_name, f.driver_name),
      driver_id_type: pick(d?.id_type, f.driver_id_type),
      driver_id_number: pick(d?.id_number, f.driver_id_number),
      driver_licence: pick(d?.licence_number, f.driver_licence),
      driver_licence_expiry: pick(d?.licence_expiry, f.driver_licence_expiry),
      driver_licence_issue_date: pick(d?.licence_issue_date, f.driver_licence_issue_date),
      driver_dob: pick(d?.date_of_birth, f.driver_dob),
      driver_blood_group: pick(d?.blood_group, f.driver_blood_group),
      driver_relation_name: pick(d?.relation_name, f.driver_relation_name),
      driver_contact: pick(d?.contact, f.driver_contact),
      driver_address: pick(d?.address_summary, f.driver_address),
    }));

    setDocs((prev) => {
      const next = [...prev];
      const upsert = (docCategory: 'VEHICLE' | 'IDENTITY', docType: string, source: any) => {
        if (!source) return;
        const idx = next.findIndex((r) => r.doc_category === docCategory && r.document_type.toLowerCase() === docType.toLowerCase());
        const row = {
          doc_category: docCategory,
          document_type: docType,
          document_number: source.document_number || '',
          expiry_date: source.expiry_date || '',
          verification_status: (source.verification_status && ['PENDING','VERIFIED','EXPIRED','MISSING','INCONSISTENT','REQUIRES_MANUAL_REVIEW'].includes(source.verification_status))
            ? source.verification_status
            : 'PENDING',
          remarks: source.remarks || (source.inspection_ref ? `Auto-filled from ${source.inspection_ref}` : 'Auto-filled from vehicle record'),
        } as any;
        if (idx >= 0) next[idx] = { ...next[idx], ...row, document_number: row.document_number || next[idx].document_number, expiry_date: row.expiry_date || next[idx].expiry_date };
        else next.push(row);
      };
      upsert('VEHICLE', 'RC', docsFromProfile.rc);
      upsert('VEHICLE', 'Insurance', docsFromProfile.insurance);
      upsert('VEHICLE', 'Permit', docsFromProfile.permit);
      upsert('VEHICLE', 'Fitness', docsFromProfile.fitness);
      upsert('VEHICLE', 'PUC', docsFromProfile.puc);
      const dlDoc = (docsFromProfile.latest_identity_documents || []).find((x: any) => {
        const t = String(x.document_type || '').toLowerCase();
        return t.includes('driving') || t === 'dl' || t.includes('licence') || t.includes('license');
      });
      upsert('IDENTITY', 'Driving Licence', dlDoc);
      return next;
    });
    const parts = [];
    const vName = [v.make, v.model].filter(Boolean).join(' ');
    if (v.registration_number) parts.push(`Vehicle: ${vName || v.vehicle_type || 'record found'}`);
    if (d?.full_name) parts.push(`Driver: ${d.full_name}${d.licence_number ? ' / ' + d.licence_number : ''}`);
    if (docsFromProfile.insurance?.document_number) parts.push(`Insurance: ${docsFromProfile.insurance.document_number}`);
    if (profile.photo) parts.push('Photo available');
    setDlLookupNote(parts.length ? `Auto-fetched from central records. ${parts.join(' · ')}` : 'Auto-fetched vehicle record found.');
  };

  const lookupVehicle = async (reg: string, cpId: string) => {
    const cleaned = reg.trim();
    if (cleaned.length < 4) {
      setHistoryPreview(null);
      setDupCheck(null);
      setVehicleProfile(null);
      return;
    }
    setProfileLoading(true);
    try {
      const [histRes, dupRes, profileRes] = await Promise.allSettled([
        apiFetch(`/api/inspections/vehicle-history/${encodeURIComponent(cleaned)}`),
        apiFetch(`/api/inspections/check-duplicate?reg=${encodeURIComponent(cleaned)}&check_post_id=${encodeURIComponent(cpId || '')}`),
        apiFetch(`/api/inspections/vehicle-profile/${encodeURIComponent(cleaned)}`),
      ]);
      const hist = histRes.status === 'fulfilled' ? histRes.value : null;
      const dup = dupRes.status === 'fulfilled' ? dupRes.value : null;
      const profile = profileRes.status === 'fulfilled' ? profileRes.value : null;
      if (hist) setHistoryPreview(hist);
      if (dup) setDupCheck(dup);
      if (profile) {
        setVehicleProfile(profile);
        if (profile.found) applyVehicleProfile(profile);
        else setDlLookupNote('No prior central vehicle record found. Enter details manually.');
      }
    } catch {
      // ignore lookup errors
    } finally {
      setProfileLoading(false);
    }
  };

  const resetNewForm = (prefill?: { registration_number?: string; check_post_id?: string }) => {
    const base = emptyForm();
    base.check_post_id = prefill?.check_post_id || form.check_post_id || (checkPosts[0] ? String(checkPosts[0].id) : '');
    base.registration_number = prefill?.registration_number || '';
    setForm(base);
    setPassengers([]);
    setDocs(defaultDocs());
    setViolationFlag(false);
    setViolation({ category: VIOLATION_CATEGORIES[0], severity: 'MEDIUM', description: '' });
    setDupCheck(null);
    setHistoryPreview(null);
    setVehicleProfile(null);
    setInspectionPhoto(null);
    setInspectionPhotoPreview('');
    setOcrNote('');
    setOcrReview(null);
    setObsCategory('');
    setDlLookupNote('');
    liveCameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    liveCameraStreamRef.current = null;
    setLiveCameraOpen(false);
  };

  const openNew = (prefill?: { registration_number?: string; check_post_id?: string }) => {
    resetNewForm(prefill);
    setNewOpen(true);
    if (prefill?.registration_number) {
      setTimeout(() => lookupVehicle(prefill.registration_number || '', prefill.check_post_id || form.check_post_id), 0);
    }
  };

  useEffect(() => {
    if (params.get('new') !== '1') return;
    const registration = params.get('reg')?.trim();
    if (!registration) return;
    openNew({ registration_number: registration, check_post_id: form.check_post_id || (checkPosts[0] ? String(checkPosts[0].id) : '') });
  }, [params, checkPosts.length]);

  const [inspectionPhoto, setInspectionPhoto] = useState<File | null>(null);
  const [inspectionPhotoPreview, setInspectionPhotoPreview] = useState('');
  const inspectionCameraRef = useRef<HTMLInputElement | null>(null);
  const inspectionUploadRef = useRef<HTMLInputElement | null>(null);
  const liveCameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveCameraCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveCameraStreamRef = useRef<MediaStream | null>(null);
  const [liveCameraOpen, setLiveCameraOpen] = useState(false);
  const [liveCameraError, setLiveCameraError] = useState('');
  const [dlLookupNote, setDlLookupNote] = useState<string>('');

  useEffect(() => {
    if (!liveCameraOpen || !liveCameraVideoRef.current || !liveCameraStreamRef.current) return;
    liveCameraVideoRef.current.srcObject = liveCameraStreamRef.current;
    liveCameraVideoRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [liveCameraOpen]);

  useEffect(() => {
    return () => {
      liveCameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const openLiveCamera = async () => {
    setLiveCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setLiveCameraError('Live camera is not supported by this browser. Use Upload Existing Photo.');
      return;
    }
    try {
      liveCameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      liveCameraStreamRef.current = stream;
      setLiveCameraOpen(true);
    } catch (err: any) {
      setLiveCameraError(err?.name === 'NotAllowedError'
        ? 'Camera permission denied. Allow camera access or use Upload Existing Photo.'
        : 'Could not open the camera. Check another app is not using it.');
    }
  };

  const closeLiveCamera = () => {
    liveCameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    liveCameraStreamRef.current = null;
    setLiveCameraOpen(false);
  };

  const captureLivePhoto = () => {
    const video = liveCameraVideoRef.current;
    const canvas = liveCameraCanvasRef.current;
    if (!video || !canvas || video.videoWidth === 0) {
      setLiveCameraError('Camera is not ready yet. Wait a moment and try again.');
      return;
    }
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) {
        setLiveCameraError('Photo capture failed. Try again or upload an existing photo.');
        return;
      }
      const file = new File([blob], `vehicle-inspection-${Date.now()}.jpg`, { type: 'image/jpeg' });
      setInspectionPhoto(file);
      if (inspectionPhotoPreview) URL.revokeObjectURL(inspectionPhotoPreview);
      setInspectionPhotoPreview(URL.createObjectURL(blob));
      closeLiveCamera();
      handleOcrUpload(file);
    }, 'image/jpeg', 0.92);
  };

  const lookupDriverByDl = async (dl: string) => {
    if (dl.trim().length < 4) {
      setDlLookupNote('');
      return;
    }
    try {
      const res = await apiFetch(`/api/persons/dl-lookup?dl=${encodeURIComponent(dl.trim())}`);
      if (res.found && res.driver) {
        setForm((f) => ({
          ...f,
          driver_name: res.driver.full_name || f.driver_name,
          driver_id_type: res.driver.id_type || f.driver_id_type,
          driver_id_number: res.driver.id_number || f.driver_id_number,
          driver_licence_expiry: res.driver.licence_expiry || f.driver_licence_expiry,
          driver_contact: res.driver.contact || f.driver_contact,
          driver_address: res.driver.address_summary || f.driver_address,
        }));
        setDlLookupNote(`Auto-filled from local records (${res.driver.full_name}).`);
      } else {
        setDlLookupNote('No prior local record for this DL; enter details manually.');
      }
    } catch {
      // ignore
    }
  };

  const handleOcrUpload = async (file: File) => {
    setOcrLoading(true);
    setInspectionPhoto(file);
    if (inspectionPhotoPreview) URL.revokeObjectURL(inspectionPhotoPreview);
    setInspectionPhotoPreview(URL.createObjectURL(file));
    setOcrNote('Scanning image text locally and generating candidate details. Officer verification is required.');
    const fd = new FormData();
    fd.append('file', file);
    fd.append('mode', 'DOCUMENT');
    fd.append('document_category', photoCategory);
    try {
      const res = await apiFetch('/api/ai/ocr', { method: 'POST', body: fd });
      console.info('[DL OCR] Raw OCR response:', res);
      console.info('[DL OCR] Raw extracted text:', res.raw_preview || '');
      console.info('[DL OCR] Structured fields:', res.extracted_fields || {});
      const ex = res.extracted_fields || {};
      setOcrDebugRawText(res.raw_preview || '');
      setOcrReview({
        source: file.name,
        confidence: Number.isFinite(res.ocr_confidence) ? res.ocr_confidence : null,
        engine: res.engine || 'Candidate extraction',
        image_ocr_used: Boolean(res.image_ocr_used),
        raw_preview: res.raw_preview || '',
        fields: ex,
        low_confidence: Boolean(res.low_confidence),
      });
      const applied: string[] = [];
      const isDl = String(ex.document_type || '').toLowerCase().includes('lic');
      const licence = ex.licence_number || (isDl ? ex.document_number : '');
      setForm((f) => ({
        ...f,
        registration_number: ex.registration_number || f.registration_number,
        owner_name: ex.owner_name || f.owner_name,
        vehicle_type: ex.vehicle_type || f.vehicle_type,
        driver_name: ex.driver_name || f.driver_name,
        driver_licence: licence || f.driver_licence,
        driver_licence_expiry: isDl && ex.expiry_date ? ex.expiry_date : f.driver_licence_expiry,
        driver_licence_issue_date: ex.issue_date || f.driver_licence_issue_date,
        driver_address: ex.driver_address || f.driver_address,
        driver_relation_name: ex.relation_name || f.driver_relation_name,
        driver_id_number: ex.licence_number || ex.document_number || f.driver_id_number,
        driver_id_type: ex.document_type || f.driver_id_type,
        driver_contact: ex.contact || f.driver_contact,
        driver_dob: ex.date_of_birth || f.driver_dob,
        driver_blood_group: ex.blood_group || f.driver_blood_group,
      }));
      if (ex.make) applied.push(`Make ${ex.make}`);
      if (ex.model) applied.push(`Model ${ex.model}`);
      if (ex.color) applied.push(`Color ${ex.color}`);
      if (ex.owner_name) applied.push(`Owner ${ex.owner_name}`);
      if (ex.vehicle_type) applied.push(`Type ${ex.vehicle_type}`);
      if (ex.registration_number) {
        lookupVehicle(ex.registration_number, form.check_post_id);
        applied.push(`Plate ${ex.registration_number}`);
      }
      if (ex.driver_name) applied.push(`Driver ${ex.driver_name}`);
      if (ex.relation_name) applied.push(`S/D/W/O ${ex.relation_name}`);
      if (ex.driver_address) applied.push(`Address ${ex.driver_address}`);
      if (ex.date_of_birth) applied.push(`DOB ${ex.date_of_birth}`);
      if (ex.blood_group) applied.push(`Blood group ${ex.blood_group}`);
      if (ex.licence_number || ex.document_number) applied.push(`ID Number ${ex.licence_number || ex.document_number}`);
      if (ex.issue_date) applied.push(`Issue ${ex.issue_date}`);
      if (ex.expiry_date) applied.push(`Expiry ${ex.expiry_date}`);
      if (ex.contact) applied.push(`Contact ${ex.contact}`);
      if (licence) {
        lookupDriverByDl(licence);
        applied.push(`Licence ${licence}`);
      }
      if (ex.document_type || ex.document_number) {
        const docType = ex.document_type || 'Other Document';
        const docCategory = ex.doc_category || (isDl ? 'IDENTITY' : 'VEHICLE');
        setDocs((prev) => {
          const next = [...prev];
          const idx = next.findIndex((r) => r.doc_category === docCategory && r.document_type.toLowerCase() === docType.toLowerCase());
          const row: DocRow = {
            doc_category: docCategory,
            document_type: docType,
            document_number: ex.document_number || ex.licence_number || '',
            expiry_date: ex.expiry_date || '',
            verification_status: 'PENDING',
            remarks: 'Auto-filled from photo OCR — verify manually.',
          };
          if (idx >= 0) {
            next[idx] = {
              ...next[idx],
              ...row,
              document_number: row.document_number || next[idx].document_number,
              expiry_date: row.expiry_date || next[idx].expiry_date,
            };
          } else {
            next.push(row);
          }
          if (isDl && licence) {
            const dlIdx = next.findIndex((r) => r.doc_category === 'IDENTITY' && r.document_type.toLowerCase().includes('lic'));
            if (dlIdx >= 0) {
              next[dlIdx] = {
                ...next[dlIdx],
                document_number: next[dlIdx].document_number || licence,
                expiry_date: next[dlIdx].expiry_date || ex.expiry_date || '',
              };
            }
          }
          return next;
        });
        applied.push(`${docType}${ex.document_number ? ' ' + ex.document_number : ''}${ex.expiry_date ? ' (expiry ' + ex.expiry_date + ')' : ''}`);
      }
      const confidenceNote = Number.isFinite(res.ocr_confidence) ? ` OCR confidence: ${res.ocr_confidence}%.` : '';
      setOcrNote(applied.length
        ? `Candidate extraction detected: ${applied.join(' · ')} — verify manually before saving.${confidenceNote}`
        : `${res.note || 'No details detected in this photo; enter them manually.'}${confidenceNote}`);
    } catch (err: any) {
      const message = err.status === 422
        ? 'OCR could not read any text from this image. Use a clearer, well-lit, front-facing photo.'
        : err.message || 'OCR processing failed. Try a clearer image or upload again.';
      setOcrNote(message);
      setOcrDebugRawText('');
      console.error('[DL OCR] Processing failed:', err);
      toast(message, 'error');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleObsBlur = async () => {
    if (!form.observations.trim()) return;
    try {
      const res = await apiFetch('/api/ai/categorize-observation', {
        method: 'POST',
        body: JSON.stringify({ text: form.observations }),
      });
      setObsCategory(res.category);
    } catch {
      // ignore
    }
  };

  const handleCreate = async (submit: boolean) => {
    if (!form.check_post_id) {
      toast('Select the check post first.', 'error');
      return;
    }
    if (form.registration_number.trim().length < 4) {
      toast('Enter a valid vehicle registration number.', 'error');
      return;
    }
    setSaving(true);
    try {
      const cleanDocs = docs
        .filter((d) => d.document_type.trim().length >= 2)
        .map((d) => ({
          doc_category: d.doc_category,
          document_type: d.document_type.trim(),
          document_number: d.document_number.trim() || null,
          expiry_date: d.expiry_date || null,
          verification_status: d.verification_status || 'PENDING',
          remarks: d.remarks.trim() || null,
        }));
      const payload = {
        check_post_id: Number(form.check_post_id),
        registration_number: form.registration_number.trim().toUpperCase(),
        vehicle_type: form.vehicle_type,
        owner_name: form.owner_name || null,
        purpose_of_travel: form.purpose_of_travel || null,
        origin_location: form.origin_location || null,
        destination: form.destination || null,
        passenger_count: Number(form.passenger_count) || 0,
        observations: form.observations || null,
        submit,
        driver: form.driver_name.trim().length >= 2
          ? {
              full_name: form.driver_name.trim(),
              id_type: form.driver_id_type,
              id_number: form.driver_id_number || null,
              licence_number: form.driver_licence || null,
              licence_expiry: form.driver_licence_expiry || null,
              licence_issue_date: form.driver_licence_issue_date || null,
              date_of_birth: form.driver_dob || null,
              blood_group: form.driver_blood_group || null,
              relation_name: form.driver_relation_name || null,
              contact: form.driver_contact || null,
              address_summary: form.driver_address || null,
            }
          : null,
        passengers: passengers.filter((p) => p.full_name.trim().length >= 2),
        documents: cleanDocs,
        suspected_violation: violationFlag && violation.description.trim().length >= 5
          ? {
              category: violation.category,
              severity: violation.severity,
              description: violation.description.trim(),
            }
          : null,
      };
      const res = await apiFetch('/api/inspections', { method: 'POST', body: JSON.stringify(payload) });
      if (inspectionPhoto && res.id) {
        const fd = new FormData();
        fd.append('file', inspectionPhoto);
        fd.append('entity_type', 'INSPECTION');
        fd.append('entity_id', String(res.id));
        fd.append('inspection_id', String(res.id));
        fd.append('evidence_type', 'VEHICLE_PHOTO');
        fd.append('description', `Inspection photo for ${res.reference_no}`);
        await apiFetch('/api/evidence/upload', { method: 'POST', body: fd });
      }
      if (res.unresolved_case_alert?.has_unresolved_cases) {
        toast(`Alert: ${form.registration_number} has unresolved case(s): ${res.unresolved_case_alert.message}`, 'error');
      }
      if (res.previous_inspection) {
        toast(`Linked to prior inspection ${res.previous_inspection.reference_no} (${res.previous_inspection.check_post_name}). Previous records are preserved.`);
      }
      toast(res.message || `Inspection ${res.reference_no} saved.`);
      setInspectionPhoto(null);
      setInspectionPhotoPreview('');
      setOcrReview(null);
      setDlLookupNote('');
      liveCameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      liveCameraStreamRef.current = null;
      setLiveCameraOpen(false);
      setNewOpen(false);
      await fetchList(true);
      if (res.id) openDetail(res.id, true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const openHistory = async (reg: string) => {
    try {
      const res = await apiFetch(`/api/inspections/vehicle-history/${encodeURIComponent(reg)}`);
      setHistoryData(res);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const submitInspection = async (id: number) => {
    setActionBusy(true);
    try {
      const res = await apiFetch(`/api/inspections/${id}/submit`, { method: 'POST' });
      toast(res.message || `Inspection ${res.reference_no} submitted for verification.`);
      await fetchList(true);
      await openDetail(id, true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const startVerification = async (id: number) => {
    setActionBusy(true);
    try {
      const res = await apiFetch(`/api/inspections/${id}/start-verification`, { method: 'POST' });
      toast(res.message || 'Verification started.');
      await fetchList(true);
      await openDetail(id, true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const decide = async (id: number, decision: string) => {
    if (verifyRemarks.trim().length < 3) {
      toast('Enter verification remarks (minimum 3 characters).', 'error');
      return;
    }
    setActionBusy(true);
    try {
      const res = await apiFetch(`/api/inspections/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision, remarks: verifyRemarks.trim() }),
      });
      const syncNote = res.sync
        ? ` Sync: ${res.sync.sync_status} (${res.sync.synced}/${res.sync.total_targets} posts delivered).`
        : '';
      toast(`${res.message || `Inspection marked ${decision}.`}${syncNote}`);
      setVerifyRemarks('');
      await fetchList(true);
      await openDetail(id, true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const addCorrection = async (id: number) => {
    if (correctionText.trim().length < 5) {
      toast('Enter a correction note of at least 5 characters.', 'error');
      return;
    }
    setActionBusy(true);
    try {
      const res = await apiFetch(`/api/inspections/${id}/corrections`, {
        method: 'POST',
        body: JSON.stringify({ correction: correctionText.trim() }),
      });
      toast(res.message || 'Correction appended to audit history.');
      setCorrectionText('');
      await fetchList(true);
      await openDetail(id, true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const canSubmitRow = (i: any) => {
    if (!hasPerm('inspections:update')) return false;
    if (!['DRAFT', 'REJECTED'].includes(i.status)) return false;
    if (!user || hasRole('ADMIN', 'SENIOR_OFFICER')) return true;
    return i.inspecting_officer_id === user.id || (user.assignedCheckPostIds || []).includes(i.check_post_id);
  };

  const detailInsp = detailData?.inspection;
  const canVerify = hasPerm('inspections:verify');
  const awaiting = detailInsp && ['SUBMITTED', 'UNDER_VERIFICATION', 'FLAGGED_FOR_REVIEW'].includes(detailInsp.status);

  return (
    <div>
      <PageHeader
        title="Centralized Vehicle Inspections"
        subtitle="Every check is saved to the central district database with a unique reference ID. Verified inspections synchronize automatically to all authorized check posts."
        actions={
          hasPerm('inspections:create') && (
            <button onClick={() => openNew()} className="btn-primary">
              <Plus className="h-4 w-4" />
              New Vehicle Inspection
            </button>
          )
        }
      />

      {/* Filter Bar */}
      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchList()}
              placeholder="Search reg no, reference ID, officer..."
              className="input pl-9"
            />
          </div>
          <select value={cpFilter} onChange={(e) => setCpFilter(e.target.value)} className="input md:col-span-2">
            <option value="">All Check Posts</option>
            {checkPosts.map((cp) => (
              <option key={cp.id} value={cp.id}>{cp.name}</option>
            ))}
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input md:col-span-2">
            <option value="">All Verification Statuses</option>
            {VERIFICATION_STATUSES.map((s) => (
              <option key={s} value={s}>{humanizeLabel(s)}</option>
            ))}
          </select>
          <select value={syncFilter} onChange={(e) => setSyncFilter(e.target.value)} className="input md:col-span-2">
            <option value="">All Sync Statuses</option>
            {['PENDING', 'SYNCED', 'PARTIAL', 'FAILED', 'NOT_APPLICABLE'].map((s) => (
              <option key={s} value={s}>{humanizeLabel(s)}</option>
            ))}
          </select>
          <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="input md:col-span-2" />
          <button onClick={() => fetchList()} className="btn-secondary md:col-span-1">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : inspections.length === 0 ? (
        <EmptyState title="No inspection records found" description="Adjust filters or record a new vehicle inspection." />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Reference ID</th>
                  <th className="th">Vehicle</th>
                  <th className="th">Check Post &amp; Officer</th>
                  <th className="th">Date / Time</th>
                  <th className="th">Documents / Violations</th>
                  <th className="th">Verification</th>
                  <th className="th">Sync</th>
                  <th className="th text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {inspections.map((i) => (
                  <tr key={i.id} className="hover:bg-slate-50">
                    <td className="td">
                      <div className="font-mono text-xs font-bold text-slate-900">{i.reference_no}</div>
                      <div className="mt-0.5 flex flex-wrap gap-1">
                        {i.previous_reference_no && (
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                            Linked · {i.previous_reference_no}
                          </span>
                        )}
                        {i.possible_duplicate && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">Possible Dup</span>
                        )}
                        {i.is_demo && (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600">Demo</span>
                        )}
                      </div>
                    </td>
                    <td className="td">
                      <div className="font-semibold text-slate-900">{i.registration_number}</div>
                      <div className="text-xs text-slate-500">{i.vehicle_type} {i.make ? `· ${i.make}` : ''} {i.color ? `(${i.color})` : ''}</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{i.check_post_name}</div>
                      <div className="text-slate-500">{i.officer_name}</div>
                    </td>
                    <td className="td whitespace-nowrap text-xs">
                      <div>{formatDate(i.inspection_date)}</div>
                      <div className="font-mono text-slate-500">{i.inspection_time}</div>
                    </td>
                    <td className="td text-xs">
                      <div>{i.doc_count} docs{Number(i.pending_doc_count) > 0 ? ` · ${i.pending_doc_count} pending` : ''}</div>
                      {Number(i.violation_count) > 0 && (
                        <div className={Number(i.unresolved_violation_count) > 0 ? 'font-semibold text-rose-600' : 'text-slate-500'}>
                          {i.violation_count} violation(s){Number(i.unresolved_violation_count) > 0 ? ` · ${i.unresolved_violation_count} unresolved` : ''}
                        </div>
                      )}
                      {Number(i.max_cash_observed) > 0 && (
                        <div className="font-semibold text-amber-700">{formatINR(i.max_cash_observed)}</div>
                      )}
                    </td>
                    <td className="td">
                      <Badge status={i.status} />
                      {i.verified_by_name && (
                        <div className="mt-1 text-[11px] text-emerald-700">By {i.verified_by_name}</div>
                      )}
                      {i.verification_remarks && i.status !== 'VERIFIED' && (
                        <div className="mt-1 max-w-[180px] truncate text-[11px] text-slate-500" title={i.verification_remarks}>{i.verification_remarks}</div>
                      )}
                    </td>
                    <td className="td">
                      {i.status === 'VERIFIED' ? (
                        <Badge status={i.sync_status} />
                      ) : (
                        <span className="text-[11px] text-slate-400">Awaiting verification</span>
                      )}
                    </td>
                    <td className="td whitespace-nowrap text-right">
                      <div className="inline-flex gap-1">
                        {canSubmitRow(i) && (
                          <button
                            onClick={() => submitInspection(i.id)}
                            className="btn-primary !px-2 !py-1 text-xs"
                            title="Submit for authorized verification"
                          >
                            <Send className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button onClick={() => openHistory(i.registration_number)} className="btn-secondary !px-2 !py-1 text-xs" title="Cross-post vehicle history">
                          <History className="h-3.5 w-3.5" />
                        </button>
                        <button onClick={() => openDetail(i.id)} className="btn-secondary !px-2 !py-1 text-xs" title="View full details">
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Inspection Modal */}
      <Modal
        open={newOpen}
        onClose={() => {
          setNewOpen(false);
          setInspectionPhoto(null);
          setInspectionPhotoPreview('');
          liveCameraStreamRef.current?.getTracks().forEach((track) => track.stop());
          liveCameraStreamRef.current = null;
          setLiveCameraOpen(false);
        }}
        title="Record Vehicle Inspection at Check Post"
        subtitle="Auto-captured: check post, police station, inspecting officer, date/time and unique inspection reference. Vehicle history is linked automatically."
        size="xl"
      >
        <form onSubmit={(e) => { e.preventDefault(); handleCreate(false); }} className="space-y-5">
          {/* OCR Assist Bar */}
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/70 p-3 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5 text-xs text-blue-900">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
              <div>
                <p className="font-bold">Candidate Extraction — Vehicle, Driver & Document Details (Manual Confirmation Required)</p>
                <p className="text-blue-700">{ocrNote || 'Upload a vehicle or document photo to auto-fetch details into the form and document checklist.'}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={photoCategory}
                onChange={(e) => setPhotoCategory(e.target.value as typeof photoCategory)}
                className="input !w-auto !py-1.5 text-xs"
                aria-label="Photo document category"
              >
                <option value="DRIVING_LICENCE">Driving Licence</option>
                <option value="VEHICLE">Vehicle Photo</option>
                <option value="RC">Registration Certificate</option>
                <option value="INSURANCE">Insurance Document</option>
                <option value="OTHER">Other Document</option>
              </select>
              <button type="button" disabled={ocrLoading} onClick={openLiveCamera} className="btn-secondary shrink-0 !py-1.5 text-xs">
              {ocrLoading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
                {ocrLoading ? 'Scanning...' : 'Open Camera'}
              </button>
            </div>
          </div>

          {ocrReview && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Photo Candidate Review</p>
                  <p className="mt-1 text-[11px] text-amber-800">Source: {ocrReview.source} · Engine: {ocrReview.engine}</p>
                </div>
                {ocrReview.low_confidence && (
                  <span className="w-full rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                    Low OCR confidence. Verify or blank out every extracted field before saving.
                  </span>
                )}
                {ocrReview.confidence !== null && (
                  <span className="rounded-full border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-amber-800">
                    OCR confidence: {ocrReview.confidence}%
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  ['Registration', ocrReview.fields.registration_number],
                  ['Make', ocrReview.fields.make],
                  ['Model', ocrReview.fields.model],
                  ['Color', ocrReview.fields.color],
                  ['Vehicle Type', ocrReview.fields.vehicle_type],
                  ['Owner', ocrReview.fields.owner_name],
                  ['Driver', ocrReview.fields.driver_name],
                  ['Relation Name', ocrReview.fields.relation_name],
                  ['Address', ocrReview.fields.driver_address],
                  ['Date of Birth', ocrReview.fields.date_of_birth],
                  ['Blood Group', ocrReview.fields.blood_group],
                  ['ID Number', ocrReview.fields.licence_number || ocrReview.fields.document_number],
                  ['Licence', ocrReview.fields.licence_number],
                  ['Contact', ocrReview.fields.contact],
                  ['Document', ocrReview.fields.document_type],
                  ['Document No.', ocrReview.fields.document_number],
                  ['Issue Date', ocrReview.fields.issue_date],
                  ['Expiry', ocrReview.fields.expiry_date],
                  ['Detected Dates', ocrReview.fields.detected_dates?.join(', ')],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-amber-200 bg-white p-2">
                    <p className="text-[10px] font-bold uppercase text-slate-500">{label}</p>
                    <p className="mt-0.5 text-xs font-semibold text-slate-900">{value || 'Not detected'}</p>
                  </div>
                ))}
              </div>

              <details className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-2.5">
                <summary className="cursor-pointer text-xs font-bold text-blue-800">OCR Debug — Raw Text</summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-slate-700">{ocrDebugRawText || 'No raw text returned.'}</pre>
              </details>

              {ocrReview.raw_preview && (
                <details className="mt-3 rounded-lg border border-amber-200 bg-white p-2.5">
                  <summary className="cursor-pointer text-xs font-bold text-slate-700">View extracted text</summary>
                  <pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-slate-600">{ocrReview.raw_preview}</pre>
                </details>
              )}

              <p className="mt-3 text-[11px] font-medium text-amber-900">
                All candidate values are advisory. Review the photo and verify or edit every field below before saving.
              </p>
            </div>
          )}

          {user?.role_code === 'CHECKPOST_OFFICER' && form.check_post_id && (() => {
            const assignedPost = checkPosts.find((cp) => String(cp.id) === form.check_post_id);
            return assignedPost ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">Assigned Check Post</p>
                  <p className="mt-0.5 text-sm font-bold text-slate-900">{assignedPost.name} ({assignedPost.code})</p>
                  <p className="mt-0.5 text-xs text-slate-600">{assignedPost.location_desc} · {assignedPost.taluk}</p>
                </div>
                <div className="rounded-lg bg-white px-3 py-2 text-xs font-mono font-semibold text-slate-700 ring-1 ring-emerald-200">
                  {assignedPost.latitude.toFixed(6)}, {assignedPost.longitude.toFixed(6)}
                </div>
              </div>
            ) : null;
          })()}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="label">Check Post *</label>
              <select required value={form.check_post_id} onChange={(e) => setForm({ ...form, check_post_id: e.target.value })} className="input">
                {checkPosts.map((cp) => (
                  <option key={cp.id} value={cp.id}>{cp.name} ({cp.code})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Vehicle Registration No * <span className="normal-case font-normal text-slate-500">(auto-fetch on blur)</span></label>
              <input
                required
                value={form.registration_number}
                onChange={(e) => setForm({ ...form, registration_number: e.target.value.toUpperCase() })}
                onBlur={() => lookupVehicle(form.registration_number, form.check_post_id)}
                placeholder="KA-14-AB-1234"
                className="input font-mono uppercase"
              />
            </div>
            <div>
              <label className="label">Vehicle Type *</label>
              <select value={form.vehicle_type} onChange={(e) => setForm({ ...form, vehicle_type: e.target.value })} className="input">
                {['Car', 'SUV', 'Two-Wheeler', 'LCV', 'Truck', 'Bus', 'Auto', 'Other'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Automatic arrival history detection */}
          {historyPreview && historyPreview.vehicle && (
            <div className={`rounded-xl border p-3 text-xs ${historyPreview.has_unresolved_cases ? 'border-rose-300 bg-rose-50 text-rose-900' : 'border-blue-200 bg-blue-50/70 text-blue-900'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold">
                  {historyPreview.has_unresolved_cases ? <AlertTriangle className="h-4 w-4 text-rose-600" /> : <History className="h-4 w-4 text-blue-700" />}
                  Prior central history detected for {historyPreview.searched_registration_number}
                </div>
                <button
                  type="button"
                  onClick={() => openHistory(historyPreview.searched_registration_number)}
                  className="font-semibold text-blue-700 hover:underline"
                >
                  View full history
                </button>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg bg-white/70 p-2">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Previous inspections</div>
                  <div className="text-base font-bold">{historyPreview.total_previous_inspections}</div>
                </div>
                <div className="rounded-lg bg-white/70 p-2">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Verified records</div>
                  <div className="text-base font-bold">{historyPreview.total_verified_inspections}</div>
                </div>
                <div className="rounded-lg bg-white/70 p-2">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Pending docs</div>
                  <div className="text-base font-bold">{historyPreview.pending_document_verifications?.length || 0}</div>
                </div>
                <div className="rounded-lg bg-white/70 p-2">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Unresolved cases</div>
                  <div className={`text-base font-bold ${historyPreview.has_unresolved_cases ? 'text-rose-700' : ''}`}>
                    {(historyPreview.unresolved_violations?.length || 0) + (historyPreview.unresolved_cases?.length || 0)}
                  </div>
                </div>
              </div>
              {historyPreview.previous_check_posts?.length > 0 && (
                <p className="mt-2 text-[11px]">
                  Previous check posts: <strong>{historyPreview.previous_check_posts.map((p: any) => `${p.name} (${p.visits})`).join(', ')}</strong>
                </p>
              )}
              {historyPreview.last_inspection && (
                <p className="mt-1 text-[11px]">
                  Last inspection: <strong>{historyPreview.last_inspection.reference_no}</strong> at {historyPreview.last_inspection.check_post_name} on {formatDate(historyPreview.last_inspection.inspection_date)} {historyPreview.last_inspection.inspection_time} — <Badge status={historyPreview.last_inspection.status} />
                </p>
              )}
              {historyPreview.has_unresolved_cases && (
                <div className="mt-2 space-y-1 rounded-lg border border-rose-200 bg-white/80 p-2 text-[11px] text-rose-800">
                  <p className="font-bold">Unresolved violations / cases for this vehicle — review before proceeding:</p>
                  {historyPreview.unresolved_violations?.slice(0, 3).map((v: any) => (
                    <div key={`v-${v.id}`}>• {v.reference_no} · {v.category} · Case: {humanizeLabel(v.case_status)} · {v.check_post_name}</div>
                  ))}
                  {historyPreview.unresolved_cases?.slice(0, 3).map((c: any) => (
                    <div key={`c-${c.id}`}>• {c.incident_code} · {c.title} · {humanizeLabel(c.status)}</div>
                  ))}
                </div>
              )}
              <p className="mt-2 text-[10px] text-slate-600">
                A new inspection will be linked to this vehicle's existing history. Previous records are never overwritten.
              </p>
            </div>
          )}
          {historyPreview && !historyPreview.vehicle && form.registration_number.trim().length >= 4 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
              No prior centralized inspection records found for <strong>{form.registration_number.toUpperCase()}</strong>. A new vehicle record will be created.
            </div>
          )}

          {dupCheck?.matches?.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              <div className="flex items-center gap-2 font-bold">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Decision-Support: {dupCheck.has_possible_duplicate ? 'Possible Duplicate Entry Detected' : 'Previous Sighting Found Across District'}
              </div>
              <div className="mt-1.5 space-y-1">
                {dupCheck.matches.slice(0, 3).map((m: any) => (
                  <div key={m.id} className="text-[11px]">
                    • <strong>{m.reference_no}</strong> at {m.check_post_name} ({m.inspection_date} {m.inspection_time}) — {m.reason}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-2">
            <div><label className="label">Owner Name</label><input value={form.owner_name} onChange={(e) => setForm({ ...form, owner_name: e.target.value })} className="input" /></div>
            <div><label className="label">Passenger Count</label><input type="number" min={0} max={120} value={form.passenger_count} onChange={(e) => setForm({ ...form, passenger_count: Number(e.target.value) })} className="input" /></div>
          </div>

          {profileLoading && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">Looking up vehicle details from central records…</div>
          )}
          {vehicleProfile?.found && vehicleProfile.vehicle && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">Auto-fetched vehicle record</p>
                  <p className="mt-1 text-sm font-semibold text-emerald-950">
                    {vehicleProfile.vehicle.make || ''} {vehicleProfile.vehicle.model || ''} {vehicleProfile.vehicle.vehicle_type ? `· ${vehicleProfile.vehicle.vehicle_type}` : ''}
                  </p>
                  <p className="text-[11px] text-emerald-800">
                    Owner: {vehicleProfile.vehicle.owner_name || '—'} · Reg: {vehicleProfile.vehicle.registration_number} · Color: {vehicleProfile.vehicle.color || '—'}
                  </p>
                  {vehicleProfile.last_inspection && (
                    <p className="mt-1 text-[11px] text-emerald-800">
                      Last inspection: {vehicleProfile.last_inspection.reference_no} ({formatDate(vehicleProfile.last_inspection.inspection_date)}) at {vehicleProfile.last_inspection.check_post_name}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                    <span className="rounded-full bg-white px-2 py-1 text-slate-700">RC: {vehicleProfile.documents?.rc?.document_number || 'Not found'}</span>
                    <span className="rounded-full bg-white px-2 py-1 text-slate-700">Insurance: {vehicleProfile.documents?.insurance?.document_number || 'Not found'}</span>
                    <span className="rounded-full bg-white px-2 py-1 text-slate-700">Permit: {vehicleProfile.documents?.permit?.document_number || 'Not found'}</span>
                    <span className="rounded-full bg-white px-2 py-1 text-slate-700">Fitness: {vehicleProfile.documents?.fitness?.document_number || 'Not found'}</span>
                  </div>
                  <p className="mt-2 text-[10px] text-emerald-700">Auto-filled fields are editable. Confirm details before saving/submitting. {vehicleProfile.source?.masked ? 'Sensitive IDs shown masked for this role.' : ''}</p>
                </div>
                {vehicleProfile.photo?.url && (
                  <div className="w-40 shrink-0">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">Vehicle photo (record)</p>
                    <img
                      src={buildAuthFileUrl(vehicleProfile.photo.url)}
                      alt={`Vehicle ${vehicleProfile.vehicle.registration_number}`}
                      className="h-24 w-full rounded-lg border border-emerald-200 object-cover bg-white"
                    />
                    <p className="mt-1 text-[10px] text-emerald-700 truncate" title={vehicleProfile.photo.original_name}>{vehicleProfile.photo.original_name}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div><label className="label">Origin</label><input value={form.origin_location} onChange={(e) => setForm({ ...form, origin_location: e.target.value })} placeholder="e.g. Bhadravathi" className="input" /></div>
            <div><label className="label">Destination</label><input value={form.destination} onChange={(e) => setForm({ ...form, destination: e.target.value })} placeholder="e.g. Shivamogga" className="input" /></div>
            <div><label className="label">Purpose of Travel</label><input value={form.purpose_of_travel} onChange={(e) => setForm({ ...form, purpose_of_travel: e.target.value })} placeholder="Business / Transit / Personal" className="input" /></div>
          </div>

          {/* Driver Section */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-700">Driver Details (ID data encrypted at rest, masked on standard views)</p>
              {dlLookupNote && <span className="text-[11px] font-medium text-blue-700">{dlLookupNote}</span>}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="label">Driving Licence No (Auto-Fetch)</label>
                <input
                  value={form.driver_licence}
                  onChange={(e) => setForm({ ...form, driver_licence: e.target.value.toUpperCase() })}
                  onBlur={() => lookupDriverByDl(form.driver_licence)}
                  placeholder="e.g. KA14 20180001234"
                  className="input font-mono uppercase"
                />
              </div>
              <div><label className="label">Driver Name</label><input value={form.driver_name} onChange={(e) => setForm({ ...form, driver_name: e.target.value })} placeholder="Full name" className="input" /></div>
              <div>
                <label className="label">ID Type</label>
                <select value={form.driver_id_type} onChange={(e) => setForm({ ...form, driver_id_type: e.target.value })} className="input">
                  <option value="Driving Licence">Driving Licence</option>
                  <option value="Voter ID">Voter ID</option>
                  <option value="Passport">Passport</option>
                  <option value="Government ID">Government ID</option>
                </select>
              </div>
              <div><label className="label">ID Number</label><input value={form.driver_id_number} onChange={(e) => setForm({ ...form, driver_id_number: e.target.value })} placeholder="Stored encrypted" className="input" /></div>
              <div><label className="label">Licence Issue Date</label><input type="date" value={form.driver_licence_issue_date} onChange={(e) => setForm({ ...form, driver_licence_issue_date: e.target.value })} className="input" /></div>
              <div><label className="label">Licence Expiry</label><input type="date" value={form.driver_licence_expiry} onChange={(e) => setForm({ ...form, driver_licence_expiry: e.target.value })} className="input" /></div>
              <div><label className="label">Date of Birth</label><input type="date" value={form.driver_dob} onChange={(e) => setForm({ ...form, driver_dob: e.target.value })} className="input" /></div>
              <div><label className="label">Blood Group</label><input value={form.driver_blood_group} onChange={(e) => setForm({ ...form, driver_blood_group: e.target.value.toUpperCase() })} placeholder="e.g. O+" className="input" /></div>
              <div className="sm:col-span-3"><label className="label">Father / Mother / Spouse Name</label><input value={form.driver_relation_name} onChange={(e) => setForm({ ...form, driver_relation_name: e.target.value })} placeholder="Relationship name from licence" className="input" /></div>
              <div><label className="label">Contact (Authorized)</label><input value={form.driver_contact} onChange={(e) => setForm({ ...form, driver_contact: e.target.value })} className="input" /></div>
            </div>
          </div>

          {/* Inspection Photo Capture / Upload */}
          <div className="rounded-xl border border-slate-200 p-4">
            <label className="label">Vehicle / Inspection Photo (Saved as Protected Evidence · Details Auto-Extracted)</label>
            <canvas ref={liveCameraCanvasRef} className="hidden" />
            <input
              ref={inspectionUploadRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,.pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0] || null;
                setInspectionPhoto(file);
                if (inspectionPhotoPreview) URL.revokeObjectURL(inspectionPhotoPreview);
                setInspectionPhotoPreview(file && file.type.startsWith('image/') ? URL.createObjectURL(file) : '');
                if (file && file.type.startsWith('image/')) handleOcrUpload(file);
              }}
            />
            {liveCameraError && (
              <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{liveCameraError}</div>
            )}

            {liveCameraOpen ? (
              <div className="mb-3 rounded-lg border border-slate-300 bg-slate-950 p-3">
                <video ref={liveCameraVideoRef} autoPlay muted playsInline className="aspect-video w-full rounded-md bg-black object-contain" />
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button type="button" onClick={captureLivePhoto} className="btn-primary justify-center">
                    <Camera className="h-4 w-4" /> Capture Photo
                  </button>
                  <button type="button" onClick={closeLiveCamera} className="btn-secondary justify-center">Close Camera</button>
                </div>
              </div>
            ) : (
              <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button type="button" onClick={openLiveCamera} className="btn-secondary justify-center py-3">
                  <Camera className="h-4 w-4" /> Open Live Camera
                </button>
                <button type="button" onClick={() => inspectionUploadRef.current?.click()} className="btn-secondary justify-center py-3">
                  <Upload className="h-4 w-4" /> Upload Existing Photo
                </button>
              </div>
            )}
            {inspectionPhotoPreview && (
              <div className="mt-3">
                <img src={inspectionPhotoPreview} alt="Inspection vehicle preview" className="h-52 w-full rounded-lg border border-slate-200 bg-slate-900 object-contain" />
              </div>
            )}
            {inspectionPhoto && !inspectionPhotoPreview && (
              <p className="mt-2 text-xs font-medium text-slate-600">Selected: {inspectionPhoto.name}</p>
            )}
            <p className="mt-2 flex items-center gap-1.5 text-xs text-blue-700">
              {ocrLoading && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              {ocrLoading
                ? 'Scanning photo and generating vehicle, driver and document candidates...'
                : ocrNote || 'Uploading a photo auto-fetches readable details into the form and document checklist (manual confirmation required).'}
            </p>
          </div>

          {/* Passengers Section */}
          <div className="rounded-xl border border-slate-200 p-4">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-700">Passengers (captured only where authorized by procedure)</p>
              <button
                type="button"
                onClick={() => setPassengers([...passengers, { full_name: '', relation_or_role: 'Co-passenger', id_type: 'Voter ID', id_number: '' }])}
                className="text-xs font-semibold text-blue-700 hover:underline"
              >
                + Add Passenger
              </button>
            </div>
            {passengers.length === 0 ? (
              <p className="text-xs text-slate-400">No individual passenger records added.</p>
            ) : (
              <div className="space-y-2">
                {passengers.map((p, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <input value={p.full_name} onChange={(e) => { const next = [...passengers]; next[idx].full_name = e.target.value; setPassengers(next); }} placeholder="Passenger name" className="input" />
                    <input value={p.relation_or_role} onChange={(e) => { const next = [...passengers]; next[idx].relation_or_role = e.target.value; setPassengers(next); }} placeholder="Role / relation" className="input" />
                    <input value={p.id_type} onChange={(e) => { const next = [...passengers]; next[idx].id_type = e.target.value; setPassengers(next); }} placeholder="ID type" className="input" />
                    <div className="flex gap-2">
                      <input value={p.id_number} onChange={(e) => { const next = [...passengers]; next[idx].id_number = e.target.value; setPassengers(next); }} placeholder="ID number" className="input" />
                      <button type="button" onClick={() => setPassengers(passengers.filter((_, i) => i !== idx))} className="btn-secondary !px-2 text-xs text-rose-600">×</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Document Verification Checklist */}
          <div className="rounded-xl border border-slate-200 p-4">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-700">Document Verification Checklist</p>
              <button
                type="button"
                onClick={() => setDocs([...docs, { doc_category: 'VEHICLE', document_type: '', document_number: '', expiry_date: '', verification_status: 'PENDING', remarks: '' }])}
                className="text-xs font-semibold text-blue-700 hover:underline"
              >
                + Add Document
              </button>
            </div>
            <div className="space-y-2">
              {docs.map((d, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <select
                    value={d.doc_category}
                    onChange={(e) => { const next = [...docs]; next[idx].doc_category = e.target.value as 'IDENTITY' | 'VEHICLE'; setDocs(next); }}
                    className="input sm:col-span-2"
                  >
                    <option value="VEHICLE">Vehicle</option>
                    <option value="IDENTITY">Identity</option>
                  </select>
                  <input
                    value={d.document_type}
                    onChange={(e) => { const next = [...docs]; next[idx].document_type = e.target.value; setDocs(next); }}
                    placeholder="Document type"
                    className="input sm:col-span-3"
                  />
                  <input
                    value={d.document_number}
                    onChange={(e) => { const next = [...docs]; next[idx].document_number = e.target.value; setDocs(next); }}
                    placeholder="Document number"
                    className="input sm:col-span-3"
                  />
                  <input
                    type="date"
                    value={d.expiry_date}
                    onChange={(e) => { const next = [...docs]; next[idx].expiry_date = e.target.value; setDocs(next); }}
                    className="input sm:col-span-2"
                    title="Expiry date"
                  />
                  <div className="flex gap-1 sm:col-span-2">
                    <select
                      value={d.verification_status}
                      onChange={(e) => { const next = [...docs]; next[idx].verification_status = e.target.value; setDocs(next); }}
                      className="input"
                    >
                      {DOC_STATUSES.map((s) => (
                        <option key={s} value={s}>{humanizeLabel(s)}</option>
                      ))}
                    </select>
                    <button type="button" onClick={() => setDocs(docs.filter((_, i) => i !== idx))} className="btn-secondary !px-2 text-xs text-rose-600" title="Remove">×</button>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">Documents marked PENDING, EXPIRED, MISSING, INCONSISTENT or REQUIRES_MANUAL_REVIEW are surfaced as pending document verification in cross-post history.</p>
          </div>

          {/* Suspected Violation */}
          <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-4">
            <label className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-rose-800">
              <input type="checkbox" checked={violationFlag} onChange={(e) => setViolationFlag(e.target.checked)} />
              Report a suspected violation (optional)
            </label>
            <p className="mt-1 text-[11px] text-rose-700">
              A suspected violation is recorded as PENDING_REVIEW. It is never treated as a confirmed violation until an authorized officer reviews the case.
            </p>
            {violationFlag && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="label">Category</label>
                  <select value={violation.category} onChange={(e) => setViolation({ ...violation, category: e.target.value })} className="input">
                    {VIOLATION_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Severity (suspected)</label>
                  <select value={violation.severity} onChange={(e) => setViolation({ ...violation, severity: e.target.value })} className="input">
                    {['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((s) => (
                      <option key={s} value={s}>{humanizeLabel(s)}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <label className="label">Factual description *</label>
                  <textarea rows={2} value={violation.description} onChange={(e) => setViolation({ ...violation, description: e.target.value })} placeholder="Describe what was observed. Do not record assumptions as facts." className="input" />
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="label">Inspection Observations {obsCategory && <span className="ml-2 text-blue-700">({humanizeLabel(obsCategory)})</span>}</label>
            <textarea rows={3} value={form.observations} onChange={(e) => setForm({ ...form, observations: e.target.value })} onBlur={handleObsBlur} placeholder="Record factual observations from the inspection..." className="input" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
            <p className="text-[11px] text-slate-500">Save as draft to continue later. Submit to send for authorized verification and district-wide sync.</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setNewOpen(false)} className="btn-secondary">Cancel</button>
              <button type="submit" disabled={saving} className="btn-secondary">{saving ? 'Saving...' : 'Save Draft'}</button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleCreate(true)}
                className="btn-primary"
              >
                <Send className="h-4 w-4" />
                {saving ? 'Submitting...' : 'Submit for Verification'}
              </button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Detail Modal */}
      <Modal
        open={Boolean(detailData)}
        onClose={() => { setDetailData(null); setVerifyRemarks(''); setCorrectionText(''); }}
        title={`Inspection — ${detailInsp?.reference_no || ''}`}
        subtitle={`${detailInsp?.registration_number || ''} · ${detailInsp?.check_post_name || ''} · ${detailInsp?.police_station_name || 'Police station not mapped'}`}
        size="xl"
      >
        {detailData && detailInsp && (
          <div className="space-y-4 text-sm">
            {detailData.ai_inconsistencies?.length > 0 && (
              <AdvisoryBanner
                text={`AI Decision-Support Flags (${detailData.ai_inconsistencies.length}): ${detailData.ai_inconsistencies.map((f: any) => f.message).join(' | ')}`}
              />
            )}

            {detailData.has_unresolved_cases && (
              <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900">
                <div className="flex items-center gap-2 font-bold">
                  <AlertTriangle className="h-4 w-4" /> Unresolved violations / cases exist for this vehicle
                </div>
                {detailData.unresolved_violations?.map((v: any) => (
                  <div key={`uv-${v.id}`} className="mt-1 text-[11px]">
                    • {v.reference_no} · {v.category} · Case: {humanizeLabel(v.case_status)} · {v.check_post_name} ({v.inspection_ref})
                  </div>
                ))}
                {detailData.unresolved_cases?.map((c: any) => (
                  <div key={`uc-${c.id}`} className="mt-1 text-[11px]">• {c.incident_code} · {c.title} · {humanizeLabel(c.status)} · {c.check_post_name || '—'}</div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 text-xs sm:grid-cols-4">
              <div>
                <span className="block text-slate-500">Verification Status</span>
                <Badge status={detailInsp.status} />
              </div>
              <div>
                <span className="block text-slate-500">Synchronization</span>
                {detailInsp.status === 'VERIFIED' ? (
                  <Badge status={detailData.sync_summary?.sync_status || detailInsp.sync_status} />
                ) : (
                  <span className="text-slate-600">Applies after verification</span>
                )}
              </div>
              <div>
                <span className="block text-slate-500">Inspecting Officer</span>
                <strong>{detailInsp.officer_name}</strong>
                <div className="text-slate-500">{detailInsp.badge_number || ''}</div>
              </div>
              <div>
                <span className="block text-slate-500">Date / Time</span>
                <strong>{detailInsp.inspection_date} {detailInsp.inspection_time}</strong>
              </div>
              <div>
                <span className="block text-slate-500">Check Post</span>
                <strong>{detailInsp.check_post_name}</strong> ({detailInsp.check_post_code})
              </div>
              <div>
                <span className="block text-slate-500">Police Station</span>
                <strong>{detailInsp.police_station_name || '—'}</strong>
              </div>
              <div>
                <span className="block text-slate-500">Verified By</span>
                <strong>{detailInsp.verified_by_name || '—'}</strong>
                <div className="text-slate-500">{detailInsp.verified_at ? formatDateTime(detailInsp.verified_at) : ''}</div>
              </div>
              <div>
                <span className="block text-slate-500">Route</span>
                <strong>{detailInsp.origin_location || '—'} → {detailInsp.destination || '—'}</strong>
              </div>
            </div>

            {detailInsp.verification_remarks && (
              <div>
                <h4 className="mb-1 text-xs font-bold uppercase text-slate-600">Verification Remarks</h4>
                <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">{detailInsp.verification_remarks}</p>
              </div>
            )}

            {/* Linked history */}
            {(detailData.previous_inspection || (detailData.linked_next_inspections || []).length > 0 || detailData.prior_history_summary?.total_prior_inspections > 0) && (
              <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs">
                <div className="flex items-center gap-2 font-bold text-blue-900">
                  <Link2 className="h-4 w-4" /> Linked vehicle history
                </div>
                <div className="mt-1.5 space-y-1 text-slate-700">
                  {detailData.previous_inspection && (
                    <div>
                      Previous inspection: <strong className="font-mono">{detailData.previous_inspection.reference_no}</strong> · {detailData.previous_inspection.check_post_name} · {formatDate(detailData.previous_inspection.inspection_date)} · <Badge status={detailData.previous_inspection.status} />
                    </div>
                  )}
                  {detailData.prior_history_summary?.total_prior_inspections > 0 && (
                    <div>
                      Vehicle has <strong>{detailData.prior_history_summary.total_prior_inspections}</strong> prior inspection(s) across <strong>{detailData.prior_history_summary.prior_check_posts_count}</strong> check post(s). Earlier records remain unchanged.
                    </div>
                  )}
                  {(detailData.linked_next_inspections || []).map((n: any) => (
                    <div key={n.id}>
                      Linked subsequent inspection: <strong className="font-mono">{n.reference_no}</strong> · {n.check_post_name} · {formatDate(n.inspection_date)} · <Badge status={n.status} />
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => openHistory(detailInsp.registration_number)}
                  className="mt-2 text-[11px] font-semibold text-blue-700 hover:underline"
                >
                  Open full cross-post vehicle history
                </button>
              </div>
            )}

            <div>
              <h4 className="mb-1 text-xs font-bold uppercase text-slate-600">Observations</h4>
              <p className="rounded-lg border border-slate-200 p-3 text-xs text-slate-700">{detailInsp.observations || 'No remarks recorded.'}</p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 p-3">
                <h4 className="mb-2 text-xs font-bold uppercase text-slate-600">Drivers ({detailData.drivers.length})</h4>
                {detailData.drivers.length === 0 && <span className="text-xs text-slate-400">No driver details recorded.</span>}
                {detailData.drivers.map((d: any) => (
                  <div key={d.id} className="space-y-0.5 text-xs">
                    <div className="font-semibold">{d.full_name}</div>
                    <div className="text-slate-500">ID: {d.id_type} · {d.id_number_masked || '—'}</div>
                    <div className="text-slate-500">DL: {d.licence_number || '—'} (Exp: {d.licence_expiry || '—'})</div>
                  </div>
                ))}
                <h4 className="mb-2 mt-3 text-xs font-bold uppercase text-slate-600">Passengers ({detailData.passengers.length})</h4>
                {detailData.passengers.length === 0 && <span className="text-xs text-slate-400">No passenger details recorded.</span>}
                {detailData.passengers.map((p: any) => (
                  <div key={p.id} className="text-xs">
                    <span className="font-semibold">{p.full_name}</span> <span className="text-slate-500">· {p.relation_or_role || 'Passenger'} · {p.id_type || 'ID'}: {p.id_number_masked || '—'}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <h4 className="mb-2 text-xs font-bold uppercase text-slate-600">Documents ({detailData.identity_documents.length + detailData.vehicle_documents.length})</h4>
                <div className="space-y-1.5">
                  {[...detailData.identity_documents, ...detailData.vehicle_documents].map((doc: any, i: number) => (
                    <div key={i} className="flex items-center justify-between gap-2 text-xs">
                      <span>{doc.document_type} ({doc.document_number || '—'})</span>
                      <Badge status={doc.verification_status} />
                    </div>
                  ))}
                  {detailData.identity_documents.length + detailData.vehicle_documents.length === 0 && (
                    <span className="text-xs text-slate-400">No documents attached yet.</span>
                  )}
                </div>
                {detailData.violations?.length > 0 && (
                  <>
                    <h4 className="mb-2 mt-3 text-xs font-bold uppercase text-rose-700">Reported Violations ({detailData.violations.length})</h4>
                    <div className="space-y-2">
                      {detailData.violations.map((v: any) => (
                        <div key={v.id} className="rounded-lg border border-rose-200 bg-rose-50/50 p-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold">{v.category}</span>
                            <div className="flex gap-1">
                              <Badge status={v.severity} />
                              <Badge status={v.case_status} />
                            </div>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-600">{v.description}</p>
                          {v.supervisory_remarks && (
                            <p className="mt-1 text-[11px] text-slate-700"><strong>Supervisory remarks:</strong> {v.supervisory_remarks}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            {detailData.cash_inspections.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3">
                <h4 className="mb-1 text-xs font-bold uppercase text-amber-800">Cash Inspection</h4>
                {detailData.cash_inspections.map((c: any) => (
                  <div key={c.id} className="text-xs text-slate-700">
                    Declared: <strong>{formatINR(c.declared_amount)}</strong> · Observed: <strong>{formatINR(c.observed_amount)}</strong> · {c.remarks}
                  </div>
                ))}
              </div>
            )}

            {/* Sync status */}
            {detailInsp.status === 'VERIFIED' && (
              <div className="rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="flex items-center gap-2 text-xs font-bold uppercase text-slate-700">
                    <RefreshCw className="h-3.5 w-3.5" /> Cross-Post Synchronization
                  </h4>
                  <div className="flex flex-wrap gap-1 text-[11px]">
                    <span className="rounded bg-slate-100 px-2 py-0.5">Targets: {detailData.sync_summary?.total_targets ?? 0}</span>
                    <span className="rounded bg-emerald-50 px-2 py-0.5 text-emerald-700">Synced: {detailData.sync_summary?.synced ?? 0}</span>
                    <span className="rounded bg-amber-50 px-2 py-0.5 text-amber-800">Pending: {detailData.sync_summary?.pending ?? 0}</span>
                    <span className="rounded bg-rose-50 px-2 py-0.5 text-rose-700">Failed: {detailData.sync_summary?.failed ?? 0}</span>
                  </div>
                </div>
                <div className="mt-2 space-y-1.5">
                  {(detailData.sync_logs || []).map((l: any) => (
                    <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px]">
                      <span>
                        <strong>{l.target_check_post_name}</strong>
                        {l.last_synced_at ? ` · delivered ${formatDateTime(l.last_synced_at)}` : ''}
                        {l.attempts > 0 ? ` · attempts: ${l.attempts}` : ''}
                        {l.last_error ? ` · ${l.last_error}` : ''}
                      </span>
                      <Badge status={l.status} />
                    </div>
                  ))}
                  {(detailData.sync_logs || []).length === 0 && (
                    <p className="text-[11px] text-slate-400">No sync targets were queued for this record.</p>
                  )}
                </div>
              </div>
            )}

            {/* Verification action panel */}
            {detailInsp.status === 'DRAFT' && hasPerm('inspections:update') && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3">
                <p className="text-xs text-blue-900">This inspection is still a draft. Submit it when the check is complete to start authorized verification.</p>
                <button disabled={actionBusy} onClick={() => submitInspection(detailInsp.id)} className="btn-primary text-xs">
                  <Send className="h-3.5 w-3.5" /> Submit for Verification
                </button>
              </div>
            )}

            {canVerify && awaiting && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                <h4 className="flex items-center gap-2 text-xs font-bold uppercase text-amber-900">
                  <ShieldCheck className="h-4 w-4" /> Authorized Officer Verification
                </h4>
                <p className="mt-1 text-[11px] text-amber-800">
                  Only authorized officers with verification rights may mark a record VERIFIED. Verification locks the record across all check posts and triggers automatic synchronization.
                </p>
                <textarea
                  rows={2}
                  value={verifyRemarks}
                  onChange={(e) => setVerifyRemarks(e.target.value)}
                  placeholder="Record verification remarks (required)..."
                  className="input mt-2"
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  {['SUBMITTED', 'FLAGGED_FOR_REVIEW'].includes(detailInsp.status) && (
                    <button disabled={actionBusy} onClick={() => startVerification(detailInsp.id)} className="btn-secondary text-xs">
                      Start Verification
                    </button>
                  )}
                  <button
                    disabled={actionBusy}
                    onClick={() => decide(detailInsp.id, 'VERIFIED')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Verify &amp; Synchronize
                  </button>
                  <button disabled={actionBusy} onClick={() => decide(detailInsp.id, 'FLAGGED_FOR_REVIEW')} className="btn-secondary text-xs">
                    <Flag className="h-3.5 w-3.5" /> Flag for Review
                  </button>
                  <button disabled={actionBusy} onClick={() => decide(detailInsp.id, 'REJECTED')} className="btn-danger text-xs">
                    <XCircle className="h-3.5 w-3.5" /> Reject
                  </button>
                </div>
              </div>
            )}

            {canVerify && detailInsp.status === 'VERIFIED' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <h4 className="text-xs font-bold uppercase text-slate-700">Verified Record — Authorized Correction Entry</h4>
                <p className="mt-1 text-[11px] text-slate-500">
                  Verified records are immutable. A correction appends a new audit history entry without modifying the original verification record.
                </p>
                <textarea
                  rows={2}
                  value={correctionText}
                  onChange={(e) => setCorrectionText(e.target.value)}
                  placeholder="Describe the correction or clarification..."
                  className="input mt-2"
                />
                <button disabled={actionBusy} onClick={() => addCorrection(detailInsp.id)} className="btn-secondary mt-2 text-xs">
                  <FilePlus2 className="h-3.5 w-3.5" /> Add Authorized Correction
                </button>
              </div>
            )}

            {/* Status history timeline */}
            <div>
              <h4 className="mb-2 text-xs font-bold uppercase text-slate-600">Verification &amp; Audit History</h4>
              <div className="space-y-2">
                {(detailData.history || []).map((h: any) => (
                  <div key={h.id} className="rounded-lg border border-slate-200 px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        {humanizeLabel(h.event_type)}
                        {h.from_status && h.to_status && h.from_status !== h.to_status ? ` · ${humanizeLabel(h.from_status)} → ${humanizeLabel(h.to_status)}` : ''}
                      </span>
                      <span className="text-[11px] text-slate-500">{formatDateTime(h.created_at)}</span>
                    </div>
                    {h.remarks && <p className="mt-1 text-[11px] text-slate-600">{h.remarks}</p>}
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      {h.actor_name ? `${h.actor_name}${h.actor_role ? ` (${humanizeLabel(h.actor_role)})` : ''}${h.actor_badge ? ` · ${h.actor_badge}` : ''}` : 'System'}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-xs text-slate-500">
              <span><CheckCircle2 className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />PII masking: {detailData.pii_masked ? 'Active for your role' : 'Supervisory view enabled'}</span>
              <span>Evidence files linked: {detailData.evidence.length}</span>
            </div>
          </div>
        )}
      </Modal>

      {/* Cross-Post Vehicle History Modal */}
      <Modal
        open={Boolean(historyData)}
        onClose={() => setHistoryData(null)}
        title={`Vehicle Cross-Post History — ${historyData?.vehicle?.registration_number || historyData?.searched_registration_number || ''}`}
        subtitle={`${historyData?.vehicle?.vehicle_type || ''} · ${historyData?.vehicle?.make || ''} ${historyData?.vehicle?.model || ''} · Available across all authorized check posts`}
        size="xl"
      >
        {historyData && (
          <div className="space-y-4 text-sm">
            {!historyData.vehicle ? (
              <EmptyState title="No prior centralized records" description="This vehicle has no inspection records in the central district database yet." />
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[10px] font-semibold uppercase text-slate-500">Previous inspections</div>
                    <div className="text-xl font-bold text-slate-900">{historyData.total_previous_inspections}</div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[10px] font-semibold uppercase text-slate-500">Verified records</div>
                    <div className="text-xl font-bold text-emerald-700">{historyData.total_verified_inspections}</div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[10px] font-semibold uppercase text-slate-500">Pending docs</div>
                    <div className="text-xl font-bold text-amber-700">{historyData.pending_document_verifications?.length || 0}</div>
                  </div>
                  <div className={`rounded-xl border p-3 ${historyData.has_unresolved_cases ? 'border-rose-300 bg-rose-50' : 'border-slate-200 bg-slate-50'}`}>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">Unresolved cases</div>
                    <div className={`text-xl font-bold ${historyData.has_unresolved_cases ? 'text-rose-700' : 'text-slate-900'}`}>
                      {(historyData.unresolved_violations?.length || 0) + (historyData.unresolved_cases?.length || 0)}
                    </div>
                  </div>
                </div>

                {historyData.has_unresolved_cases && (
                  <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900">
                    <div className="flex items-center gap-2 font-bold">
                      <AlertTriangle className="h-4 w-4" /> Unresolved violations / pending cases for this vehicle
                    </div>
                    <div className="mt-1.5 space-y-1">
                      {historyData.unresolved_violations?.map((v: any) => (
                        <div key={`hv-${v.id}`} className="text-[11px]">
                          • <strong>{v.reference_no}</strong> · {v.category} · Case: {humanizeLabel(v.case_status)} · {v.check_post_name} · Inspection {v.inspection_ref}
                          {v.supervisory_remarks ? ` · Remarks: ${v.supervisory_remarks}` : ''}
                        </div>
                      ))}
                      {historyData.unresolved_cases?.map((c: any) => (
                        <div key={`hc-${c.id}`} className="text-[11px]">
                          • Case <strong>{c.incident_code}</strong> · {c.title} · {humanizeLabel(c.status)} · {c.check_post_name || '—'}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(historyData.previous_check_posts || []).length > 0 && (
                  <div className="rounded-xl border border-slate-200 p-3 text-xs">
                    <p className="font-bold uppercase text-slate-600">Previous check posts</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {historyData.previous_check_posts.map((p: any) => (
                        <span key={p.id} className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-800 ring-1 ring-inset ring-blue-200">
                          {p.name} ({p.code}) · {p.visits} visit(s)
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {(historyData.pending_document_verifications || []).length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs">
                    <p className="font-bold uppercase text-amber-900">Pending document verifications from earlier checks</p>
                    <div className="mt-1.5 space-y-1">
                      {historyData.pending_document_verifications.map((d: any, idx: number) => (
                        <div key={idx} className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-700">
                          <span>
                            <strong>{d.document_type}</strong> · {d.inspection_ref} ({d.check_post_name}) · Inspection status: {humanizeLabel(d.inspection_status)}
                          </span>
                          <Badge status={d.verification_status} />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase text-slate-600">Complete inspection history ({historyData.history.length})</h4>
                    {hasPerm('inspections:create') && (
                      <button
                        onClick={() => {
                          const reg = historyData.vehicle.registration_number;
                          setHistoryData(null);
                          openNew({ registration_number: reg, check_post_id: form.check_post_id || (checkPosts[0] ? String(checkPosts[0].id) : '') });
                        }}
                        className="btn-primary !py-1.5 text-xs"
                      >
                        <Plus className="h-3.5 w-3.5" /> New Inspection for this Vehicle
                      </button>
                    )}
                  </div>
                  <div className="space-y-2.5">
                    {historyData.history.map((h: any) => (
                      <div key={h.id} className="rounded-xl border border-slate-200 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs font-bold text-blue-700">{h.reference_no}</span>
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge status={h.status} />
                            {h.status === 'VERIFIED' && <Badge status={h.sync_status} />}
                          </div>
                        </div>
                        <p className="mt-1 text-xs font-semibold text-slate-800">
                          {h.check_post_name} ({h.check_post_code}) {h.police_station_name ? `· ${h.police_station_name}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {formatDate(h.inspection_date)} {h.inspection_time} · Officer: {h.officer_name}
                          {h.verified_by_name ? ` · Verified by: ${h.verified_by_name}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Route: {h.origin_location || '—'} → {h.destination || '—'} · Driver: {h.driver?.full_name || 'Not logged'}
                          {h.previous_reference_no ? ` · Linked after ${h.previous_reference_no}` : ''}
                        </p>
                        {h.observations && <p className="mt-1 text-[11px] text-slate-700">{h.observations}</p>}
                        {h.verification_remarks && (
                          <p className="mt-1 text-[11px] text-emerald-800"><strong>Verification remarks:</strong> {h.verification_remarks}</p>
                        )}
                        {h.pending_documents?.length > 0 && (
                          <p className="mt-1 text-[11px] font-semibold text-amber-700">
                            Pending docs: {h.pending_documents.map((d: any) => `${d.document_type} (${humanizeLabel(d.verification_status)})`).join(', ')}
                          </p>
                        )}
                        {h.violations?.length > 0 && (
                          <div className="mt-1.5 space-y-1">
                            {h.violations.map((v: any) => (
                              <div key={v.id} className="rounded-lg bg-rose-50 px-2 py-1 text-[11px] text-rose-800">
                                <strong>{v.category}</strong> · Case: {humanizeLabel(v.case_status)} {v.review_status ? `· Review: ${humanizeLabel(v.review_status)}` : ''}
                                {v.supervisory_remarks ? ` · Remarks: ${v.supervisory_remarks}` : ''}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
