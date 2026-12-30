import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Plus, Eye, EyeOff, Shield } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate } from '../lib/format';
import { PageHeader, Modal, LoadingSpinner, EmptyState } from '../components/ui';
import { useToast } from '../components/ui/Toast';

export const DriverPassengerPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'drivers' | 'passengers'>('drivers');
  const [drivers, setDrivers] = useState<any[]>([]);
  const [passengers, setPassengers] = useState<any[]>([]);
  const [inspections, setInspections] = useState<any[]>([]);
  const [canReveal, setCanReveal] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);

  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({
    inspection_id: '',
    full_name: '',
    relation_or_role: 'Co-passenger',
    id_type: 'Voter ID',
    id_number: '',
    licence_number: '',
    licence_expiry: '',
    licence_issue_date: '',
    date_of_birth: '',
    blood_group: '',
    relation_name: '',
    contact: '',
    address_summary: '',
    remarks: '',
  });

  const load = async (revealPii = reveal) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (revealPii) qs.set('reveal', 'true');
      const [res, inspRes] = await Promise.all([
        apiFetch(`/api/persons?${qs.toString()}`),
        apiFetch('/api/inspections'),
      ]);
      setDrivers(res.drivers);
      setPassengers(res.passengers);
      setCanReveal(Boolean(res.can_reveal_pii));
      setInspections(inspRes.inspections);
      if (!form.inspection_id && inspRes.inspections[0]) {
        setForm((f) => ({ ...f, inspection_id: String(inspRes.inspections[0].id) }));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [reveal]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const path = tab === 'drivers' ? '/api/persons/drivers' : '/api/persons/passengers';
      await apiFetch(path, {
        method: 'POST',
        body: JSON.stringify({
          inspection_id: Number(form.inspection_id),
          full_name: form.full_name,
          relation_or_role: form.relation_or_role,
          id_type: form.id_type,
          id_number: form.id_number || null,
          licence_number: form.licence_number || null,
          licence_expiry: form.licence_expiry || null,
          licence_issue_date: tab === 'drivers' ? form.licence_issue_date || null : null,
          date_of_birth: tab === 'drivers' ? form.date_of_birth || null : null,
          blood_group: tab === 'drivers' ? form.blood_group || null : null,
          relation_name: tab === 'drivers' ? form.relation_name || null : form.relation_or_role || null,
          contact: form.contact || null,
          address_summary: form.address_summary || null,
          remarks: form.remarks || null,
        }),
      });
      toast(`${tab === 'drivers' ? 'Driver' : 'Passenger'} record encrypted & saved.`);
      setAddOpen(false);
      setForm((f) => ({ ...f, full_name: '', relation_or_role: 'Co-passenger', id_type: tab === 'drivers' ? 'Driving Licence' : 'Voter ID', id_number: '', licence_number: '', licence_expiry: '', licence_issue_date: '', date_of_birth: '', blood_group: '', relation_name: '', contact: '', address_summary: '', remarks: '' }));
      load();
    } catch (err: any) {
      if (err.status === 409) {
        const inspection = inspections.find((item) => Number(item.id) === Number(form.inspection_id));
        if (inspection?.registration_number) {
          toast('Verified inspection is immutable. Opening a new linked inspection.', 'info');
          navigate(`/inspections?new=1&reg=${encodeURIComponent(inspection.registration_number)}&previous=${encodeURIComponent(form.inspection_id)}`);
          setAddOpen(false);
          return;
        }
      }
      toast(err.message, 'error');
    }
  };

  return (
    <div>
      <PageHeader
        title="Driver & Passenger Details"
        subtitle="Authorized person records encrypted at rest with AES-256-GCM and role-based PII masking."
        actions={
          <>
            {canReveal && (
              <button
                onClick={() => setReveal((v) => !v)}
                className="btn-secondary"
                title="Unmasked viewing is recorded in audit logs"
              >
                {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                {reveal ? 'Mask PII' : 'Reveal Authorized PII'}
              </button>
            )}
            {hasPerm('persons:write') && (
              <button onClick={() => { setForm((f) => ({ ...f, id_type: tab === 'drivers' ? 'Driving Licence' : 'Voter ID', relation_or_role: tab === 'passengers' ? 'Co-passenger' : f.relation_or_role })); setAddOpen(true); }} className="btn-primary">
                <Plus className="h-4 w-4" />
                Add {tab === 'drivers' ? 'Driver' : 'Passenger'}
              </button>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-xl bg-slate-200/70 p-1">
          <button
            onClick={() => setTab('drivers')}
            className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
              tab === 'drivers' ? 'bg-white text-navy-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Drivers ({drivers.length})
          </button>
          <button
            onClick={() => setTab('passengers')}
            className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
              tab === 'passengers' ? 'bg-white text-navy-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Passengers ({passengers.length})
          </button>
        </div>

        <div className="flex gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && load()}
              placeholder="Search name, licence, vehicle..."
              className="input pl-9 w-64"
            />
          </div>
          <button onClick={() => load()} className="btn-secondary">Search</button>
        </div>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : (
        <div className="card overflow-hidden">
          {tab === 'drivers' ? (
            drivers.length === 0 ? (
              <EmptyState title="No driver records found" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Driver Name</th>
                      <th className="th">Inspection / Vehicle</th>
                      <th className="th">ID Details (Encrypted)</th>
                      <th className="th">Driving Licence</th>
                      <th className="th">Contact</th>
                      <th className="th">Check Post / Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drivers.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50">
                        <td className="td font-semibold text-slate-900">
                          <div>{d.full_name}</div>
                          <div className="text-xs font-normal text-slate-500">{d.address_summary || '—'}</div>
                        </td>
                        <td className="td text-xs">
                          <div className="font-mono font-semibold text-blue-700">{d.inspection_ref}</div>
                          <div className="text-slate-600">{d.registration_number}</div>
                        </td>
                        <td className="td text-xs">
                          <div>{d.id_type || '—'}</div>
                          <div className="font-mono text-slate-600">
                            <Shield className="inline h-3 w-3 mr-1 text-emerald-600" />
                            {d.id_number_display || '—'}
                          </div>
                        </td>
                        <td className="td text-xs">
                          <div className="font-mono">{d.licence_number || '—'}</div>
                          <div className="text-slate-500">Exp: {d.licence_expiry ? formatDate(d.licence_expiry) : '—'}</div>
                        </td>
                        <td className="td font-mono text-xs">{d.contact_display || '—'}</td>
                        <td className="td text-xs">
                          <div>{d.check_post_name}</div>
                          <div className="text-slate-500">{formatDate(d.inspection_date)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : passengers.length === 0 ? (
            <EmptyState title="No passenger records found" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Passenger Name</th>
                    <th className="th">Role / Relation</th>
                    <th className="th">Inspection / Vehicle</th>
                    <th className="th">ID Details (Encrypted)</th>
                    <th className="th">Remarks</th>
                    <th className="th">Check Post / Date</th>
                  </tr>
                </thead>
                <tbody>
                  {passengers.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="td font-semibold text-slate-900">{p.full_name}</td>
                      <td className="td text-xs">{p.relation_or_role || '—'}</td>
                      <td className="td text-xs">
                        <div className="font-mono font-semibold text-blue-700">{p.inspection_ref}</div>
                        <div>{p.registration_number}</div>
                      </td>
                      <td className="td text-xs">
                        <div>{p.id_type || '—'}</div>
                        <div className="font-mono text-slate-600">{p.id_number_display || '—'}</div>
                      </td>
                      <td className="td text-xs text-slate-600">{p.remarks || '—'}</td>
                      <td className="td text-xs">
                        <div>{p.check_post_name}</div>
                        <div className="text-slate-500">{formatDate(p.inspection_date)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={`Add ${tab === 'drivers' ? 'Driver' : 'Passenger'} Record`}
        subtitle="Identification and contact details are encrypted before storage."
        size="lg"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="label">Linked Inspection *</label>
            <select required value={form.inspection_id} onChange={(e) => setForm({ ...form, inspection_id: e.target.value })} className="input">
              {inspections.map((i) => (
                <option key={i.id} value={i.id}>{i.reference_no} — {i.registration_number} ({i.check_post_name})</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div><label className="label">Full Name *</label><input required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="input" /></div>
            <div>
              <label className="label">ID Type</label>
              <select value={form.id_type} onChange={(e) => setForm({ ...form, id_type: e.target.value })} className="input">
                <option value="Driving Licence">Driving Licence</option>
                <option value="Aadhaar">Aadhaar</option>
                <option value="Voter ID">Voter ID</option>
                <option value="Passport">Passport</option>
                <option value="Government ID">Government ID</option>
              </select>
            </div>
            <div>
              <label className="label">ID Number</label>
              <input
                value={form.id_number}
                onChange={(e) => setForm({ ...form, id_number: form.id_type === 'Aadhaar' ? e.target.value.replace(/\D/g, '').slice(0, 12) : e.target.value })}
                placeholder={form.id_type === 'Aadhaar' ? '12-digit Aadhaar number' : ''}
                inputMode={form.id_type === 'Aadhaar' ? 'numeric' : undefined}
                maxLength={form.id_type === 'Aadhaar' ? 12 : undefined}
                className="input font-mono"
              />
            </div>
            <div><label className="label">Contact (Authorized)</label><input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} className="input" /></div>
            {tab === 'drivers' ? (
              <>
                <div><label className="label">Driving Licence No</label><input value={form.licence_number} onChange={(e) => setForm({ ...form, licence_number: e.target.value.toUpperCase() })} className="input font-mono uppercase" /></div>
                <div><label className="label">Licence Issue Date</label><input type="date" value={form.licence_issue_date} onChange={(e) => setForm({ ...form, licence_issue_date: e.target.value })} className="input" /></div>
                <div><label className="label">Licence Expiry</label><input type="date" value={form.licence_expiry} onChange={(e) => setForm({ ...form, licence_expiry: e.target.value })} className="input" /></div>
                <div><label className="label">Date of Birth</label><input type="date" value={form.date_of_birth} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} className="input" /></div>
                <div><label className="label">Blood Group</label><input value={form.blood_group} onChange={(e) => setForm({ ...form, blood_group: e.target.value.toUpperCase() })} placeholder="e.g. O+" className="input" /></div>
                <div><label className="label">Father / Mother / Spouse Name</label><input value={form.relation_name} onChange={(e) => setForm({ ...form, relation_name: e.target.value })} className="input" /></div>
              </>
            ) : (
              <div><label className="label">Relation / Role</label><input value={form.relation_or_role} onChange={(e) => setForm({ ...form, relation_or_role: e.target.value })} className="input" /></div>
            )}
          </div>
          <div>
            <label className="label">{tab === 'drivers' ? 'Address Summary' : 'Remarks'}</label>
            <input
              value={tab === 'drivers' ? form.address_summary : form.remarks}
              onChange={(e) =>
                tab === 'drivers'
                  ? setForm({ ...form, address_summary: e.target.value })
                  : setForm({ ...form, remarks: e.target.value })
              }
              className="input"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAddOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Secure Record</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
