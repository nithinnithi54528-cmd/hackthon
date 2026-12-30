import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, UserPlus, Edit3, Trash2, MapPin } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { CheckPost, PoliceStation } from '../types';
import { ShivamoggaMap } from '../components/ShivamoggaMap';
import { PageHeader, Badge, DemoBadge, Modal, LoadingSpinner, EmptyState } from '../components/ui';
import { useToast } from '../components/ui/Toast';
import { humanizeLabel } from '../lib/format';

export const CheckPostsPage: React.FC = () => {
  const { hasPerm, hasRole } = useAuth();
  const canAssignOfficers = hasRole('ADMIN', 'SENIOR_OFFICER');
  const canManageCheckPosts = hasPerm('checkposts:manage');
  const { toast } = useToast();
  const [params] = useSearchParams();
  const [checkPosts, setCheckPosts] = useState<CheckPost[]>([]);
  const [stations, setStations] = useState<PoliceStation[]>([]);
  const [officers, setOfficers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CheckPost | null>(null);
  const [assignModalCp, setAssignModalCp] = useState<CheckPost | null>(null);
  const [statusModalCp, setStatusModalCp] = useState<CheckPost | null>(null);

  const [form, setForm] = useState({
    code: '',
    name: '',
    category: 'INTER_DISTRICT_BORDER',
    importance_level: 'HIGH',
    location_desc: '',
    taluk: 'Shivamogga',
    jurisdiction: '',
    latitude: '13.9299',
    longitude: '75.5681',
    police_station_id: '',
    operational_status: 'ACTIVE',
    shift_timing: '24x7 (3 Shifts)',
    remarks: '',
    is_sample_coords: true,
  });

  const [assignForm, setAssignForm] = useState({
    user_id: '',
    assignment_role: 'POST_INCHARGE',
    shift: 'MORNING',
  });

  const [statusForm, setStatusForm] = useState({
    operational_status: 'ACTIVE',
    remarks: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const cpPromise = apiFetch<{ check_posts: CheckPost[] }>('/api/check-posts');
      const stationPromise = apiFetch<{ stations: PoliceStation[] }>('/api/check-posts/stations');
      if (hasRole('CHECKPOST_OFFICER')) {
        const [cpRes, stRes] = await Promise.all([cpPromise, stationPromise]);
        setCheckPosts(cpRes.check_posts);
        setStations(stRes.stations);
      } else {
        const [cpRes, stRes, offRes] = await Promise.all([
          cpPromise,
          stationPromise,
          apiFetch<{ officers: any[] }>('/api/admin/officers-directory'),
        ]);
        setCheckPosts(cpRes.check_posts);
        setStations(stRes.stations);
        setOfficers(offRes.officers);
      }
    } catch (err: any) {
      toast(err.message || 'Unable to load check posts.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    if (params.get('new') === '1' && hasPerm('checkposts:manage')) {
      openCreate();
    }
  }, []);

  const openCreate = () => {
    setEditing(null);
    setForm({
      code: '',
      name: '',
      category: 'INTER_DISTRICT_BORDER',
      importance_level: 'HIGH',
      location_desc: '',
      taluk: 'Shivamogga',
      jurisdiction: '',
      latitude: '13.9299',
      longitude: '75.5681',
      police_station_id: stations[0]?.id ? String(stations[0].id) : '',
      operational_status: 'ACTIVE',
      shift_timing: '24x7 (3 Shifts)',
      remarks: '',
      is_sample_coords: true,
    });
    setFormOpen(true);
  };

  const openEdit = (cp: CheckPost) => {
    setEditing(cp);
    setForm({
      code: cp.code,
      name: cp.name,
      category: cp.category,
      importance_level: cp.importance_level,
      location_desc: cp.location_desc,
      taluk: cp.taluk,
      jurisdiction: cp.jurisdiction,
      latitude: String(cp.latitude),
      longitude: String(cp.longitude),
      police_station_id: cp.police_station_id ? String(cp.police_station_id) : '',
      operational_status: cp.operational_status,
      shift_timing: cp.shift_timing || '',
      remarks: cp.remarks || '',
      is_sample_coords: cp.is_sample_coords,
    });
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      ...form,
      latitude: Number(form.latitude),
      longitude: Number(form.longitude),
      police_station_id: form.police_station_id ? Number(form.police_station_id) : null,
    };
    try {
      if (editing) {
        await apiFetch(`/api/check-posts/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast('Check post updated successfully.');
      } else {
        await apiFetch('/api/check-posts', { method: 'POST', body: JSON.stringify(payload) });
        toast('New check post registered and added to GIS map.');
      }
      setFormOpen(false);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModalCp) return;
    try {
      await apiFetch(`/api/check-posts/${assignModalCp.id}/assignments`, {
        method: 'POST',
        body: JSON.stringify({
          user_id: Number(assignForm.user_id),
          assignment_role: assignForm.assignment_role,
          shift: assignForm.shift,
        }),
      });
      toast('Officer assigned successfully.');
      setAssignModalCp(null);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleUnassign = async (cpId: number, assignmentId: number) => {
    try {
      await apiFetch(`/api/check-posts/${cpId}/assignments/${assignmentId}`, { method: 'DELETE' });
      toast('Officer assignment removed.');
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const handleStatusUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusModalCp) return;
    try {
      await apiFetch(`/api/check-posts/${statusModalCp.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify(statusForm),
      });
      toast('Operational status broadcast live.');
      setStatusModalCp(null);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  if (loading) return <LoadingSpinner label="Loading check posts..." />;

  return (
    <div>
      <PageHeader
        title={hasRole('CHECKPOST_OFFICER') ? 'My Assigned Check Posts' : 'Check Post Management'}
        subtitle={hasRole('CHECKPOST_OFFICER') ? 'View assigned posts, register new check posts, capture coordinates, and update operational status.' : 'Register election check posts, capture coordinates, allocate police stations, and assign officers.'}
        badge={<DemoBadge text="Sample Locations" />}
        actions={
          hasPerm('checkposts:manage') && (
            <button onClick={openCreate} className="btn-primary">
              <Plus className="h-4 w-4" />
              Register Check Post
            </button>
          )
        }
      />

      {hasRole('CHECKPOST_OFFICER') && checkPosts.length > 0 && (
        <div className="mb-4 grid gap-3 md:grid-cols-2">
          {checkPosts.map((cp) => (
            <div key={cp.id} className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
              <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-700">Your Assigned Check Post</p>
              <p className="mt-1 text-sm font-bold text-slate-900">{cp.name} ({cp.code})</p>
              <p className="mt-1 text-xs text-slate-600">{cp.location_desc} · {cp.taluk}</p>
              <p className="mt-2 font-mono text-xs font-semibold text-slate-700">{cp.latitude.toFixed(6)}, {cp.longitude.toFixed(6)}</p>
              <p className="mt-1 text-xs text-slate-600">Jurisdiction: {cp.jurisdiction || 'Not specified'}</p>
              <div className="mt-3"><Badge status={cp.operational_status} /></div>
            </div>
          ))}
        </div>
      )}

      {checkPosts.length === 0 ? (
        <EmptyState title="No check posts assigned or registered" description="Use Register Check Post to add a new check post, or contact a Senior Officer or Administrator to allocate one." />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Code &amp; Name</th>
                  <th className="th">Category / Taluk</th>
                  <th className="th">Police Station</th>
                  <th className="th">Jurisdiction</th>
                  <th className="th">Coordinates</th>
                  <th className="th">Assigned Officers</th>
                  <th className="th">Status</th>
                  <th className="th text-right">Stats</th>
                  <th className="th text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {checkPosts.map((cp) => (
                  <tr key={cp.id} className="hover:bg-slate-50">
                    <td className="td">
                      <div className="font-semibold text-slate-900">{cp.name}</div>
                      <div className="text-xs font-mono text-slate-500">{cp.code} · {cp.shift_timing}</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{humanizeLabel(cp.category)}</div>
                      <div className="text-slate-500">{cp.taluk} · {cp.importance_level}</div>
                    </td>
                    <td className="td text-xs">{cp.police_station_name || <span className="text-slate-400">Unassigned</span>}</td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{cp.jurisdiction || 'Not specified'}</div>
                      <div className="text-slate-500">Taluk: {cp.taluk}</div>
                    </td>
                    <td className="td font-mono text-xs whitespace-nowrap">
                      <MapPin className="inline h-3.5 w-3.5 mr-1 text-blue-600" />
                      {cp.latitude.toFixed(4)}, {cp.longitude.toFixed(4)}
                      {cp.is_sample_coords && <span className="ml-1 text-[10px] text-indigo-600">(Sample)</span>}
                    </td>
                    <td className="td">
                      <div className="flex flex-col gap-1">
                        {cp.assigned_officers?.length ? (
                          cp.assigned_officers.map((o) => (
                            <div key={o.assignment_id} className="flex items-center justify-between gap-2 rounded bg-slate-100 px-2 py-0.5 text-[11px]">
                              <span className="font-medium text-slate-800">{o.full_name}</span>
                              {canAssignOfficers && (
                                <button onClick={() => handleUnassign(cp.id, o.assignment_id)} className="text-slate-400 hover:text-rose-600" title="Remove">
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          ))
                        ) : (
                          <span className="text-xs text-slate-400">None assigned</span>
                        )}
                      </div>
                    </td>
                    <td className="td">
                      <Badge status={cp.operational_status} />
                      {hasRole('CHECKPOST_OFFICER') && hasPerm('checkposts:status') && (
                        <select
                          value={cp.operational_status}
                          onChange={async (e) => {
                            const operational_status = e.target.value;
                            try {
                              await apiFetch(`/api/check-posts/${cp.id}/status`, {
                                method: 'PATCH',
                                body: JSON.stringify({ operational_status, remarks: `Check post status set to ${operational_status}.` }),
                              });
                              toast(`Status updated to ${humanizeLabel(operational_status)}.`);
                              load();
                            } catch (err: any) {
                              toast(err.message, 'error');
                            }
                          }}
                          className="input mt-2 !py-1 text-xs"
                          aria-label={`Update status for ${cp.name}`}
                        >
                          <option value="ACTIVE">Active</option>
                          <option value="BUSY">Busy</option>
                          <option value="FREE">Free</option>
                          <option value="INACTIVE">Inactive</option>
                          <option value="LOW_STAFF">Low Staff</option>
                          <option value="TEMPORARILY_CLOSED">Temporarily Closed</option>
                          <option value="OFFLINE">Offline</option>
                        </select>
                      )}
                    </td>
                    <td className="td text-right text-xs whitespace-nowrap tabular-nums">
                      <div><strong>{cp.total_inspections}</strong> insp</div>
                      <div className="text-rose-600">{cp.reported_violations} viol</div>
                    </td>
                    <td className="td text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {hasPerm('checkposts:status') && (
                          <button
                            onClick={() => {
                              setStatusModalCp(cp);
                              setStatusForm({ operational_status: cp.operational_status, remarks: '' });
                            }}
                            className="btn-secondary !px-2.5 !py-1 text-xs"
                          >
                            Status
                          </button>
                        )}
                        {canAssignOfficers && (
                          <button
                            onClick={() => {
                              setAssignModalCp(cp);
                              setAssignForm({ user_id: officers[0]?.id ? String(officers[0].id) : '', assignment_role: 'POST_INCHARGE', shift: 'MORNING' });
                            }}
                            className="btn-secondary !px-2 !py-1 text-xs"
                            title="Assign officer"
                          >
                            <UserPlus className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canManageCheckPosts && (
                          <button onClick={() => openEdit(cp)} className="btn-secondary !px-2 !py-1 text-xs" title="Edit check post">
                            <Edit3 className="h-3.5 w-3.5" />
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

      {/* Create / Edit Check Post Modal with Interactive Map Picker */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? `Edit Check Post: ${editing.code}` : 'Register New Election Check Post'}
        subtitle="Click the map below to automatically capture latitude and longitude."
        size="xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="label">Check Post Code *</label>
              <input required disabled={Boolean(editing)} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="CP-SMG-11" className="input" />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Check Post Name *</label>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Holehonnur Approach Post (Sample)" className="input" />
            </div>
            <div>
              <label className="label">Category</label>
              <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="input">
                <option value="INTER_DISTRICT_BORDER">Inter-District Border</option>
                <option value="HIGHWAY_MAJOR">Highway Major</option>
                <option value="URBAN_ENTRY">Urban Entry</option>
                <option value="RURAL_CONNECTOR">Rural Connector</option>
                <option value="SENSITIVE_ZONE">Sensitive Zone</option>
              </select>
            </div>
            <div>
              <label className="label">Importance Level</label>
              <select value={form.importance_level} onChange={(e) => setForm({ ...form, importance_level: e.target.value })} className="input">
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="STANDARD">Standard</option>
              </select>
            </div>
            <div>
              <label className="label">Police Station</label>
              <select value={form.police_station_id} onChange={(e) => setForm({ ...form, police_station_id: e.target.value })} className="input">
                <option value="">-- Select Station --</option>
                {stations.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Taluk *</label>
              <input required value={form.taluk} onChange={(e) => setForm({ ...form, taluk: e.target.value })} className="input" />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Jurisdiction *</label>
              <input required value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })} placeholder="Sub-division / station limit" className="input" />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Location Description *</label>
              <input required value={form.location_desc} onChange={(e) => setForm({ ...form, location_desc: e.target.value })} placeholder="Road landmark description" className="input" />
            </div>
            <div>
              <label className="label">Operational Status</label>
              <select value={form.operational_status} onChange={(e) => setForm({ ...form, operational_status: e.target.value })} className="input">
                <option value="ACTIVE">Active</option>
                <option value="BUSY">Busy</option>
                <option value="FREE">Free</option>
                <option value="INACTIVE">Inactive</option>
                <option value="LOW_STAFF">Low Staff</option>
                <option value="TEMPORARILY_CLOSED">Temporarily Closed</option>
                <option value="OFFLINE">Offline</option>
              </select>
            </div>
            <div>
              <label className="label">Latitude *</label>
              <input required type="number" step="0.00001" value={form.latitude} onChange={(e) => setForm({ ...form, latitude: e.target.value })} className="input font-mono" />
            </div>
            <div>
              <label className="label">Longitude *</label>
              <input required type="number" step="0.00001" value={form.longitude} onChange={(e) => setForm({ ...form, longitude: e.target.value })} className="input font-mono" />
            </div>
            <div>
              <label className="label">Shift Timing</label>
              <input value={form.shift_timing} onChange={(e) => setForm({ ...form, shift_timing: e.target.value })} className="input" />
            </div>
          </div>

          <ShivamoggaMap
            checkPosts={checkPosts}
            heightClass="h-56"
            showViolations={false}
            pickMode
            onPickCoords={(lat, lng) => setForm((f) => ({ ...f, latitude: String(lat), longitude: String(lng) }))}
          />

          <label className="inline-flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={form.is_sample_coords} onChange={(e) => setForm({ ...form, is_sample_coords: e.target.checked })} />
            Label coordinates as sample / unverified demonstration data
          </label>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <button type="button" onClick={() => setFormOpen(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">{editing ? 'Update Check Post' : 'Save Check Post'}</button>
          </div>
        </form>
      </Modal>

      {/* Assign Officer Modal */}
      <Modal open={Boolean(assignModalCp)} onClose={() => setAssignModalCp(null)} title={`Assign Officer — ${assignModalCp?.name}`} size="md">
        <form onSubmit={handleAssign} className="space-y-4">
          <div>
            <label className="label">Select Officer</label>
            <select required value={assignForm.user_id} onChange={(e) => setAssignForm({ ...assignForm, user_id: e.target.value })} className="input">
              <option value="">-- Choose Officer --</option>
              {officers.map((o) => (
                <option key={o.id} value={o.id}>{o.full_name} ({o.role_code})</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Role at Check Post</label>
              <select value={assignForm.assignment_role} onChange={(e) => setAssignForm({ ...assignForm, assignment_role: e.target.value })} className="input">
                <option value="POST_INCHARGE">Post In-Charge</option>
                <option value="INSPECTING_OFFICER">Inspecting Officer</option>
                <option value="SUPPORT_OFFICER">Support Officer</option>
              </select>
            </div>
            <div>
              <label className="label">Shift</label>
              <select value={assignForm.shift} onChange={(e) => setAssignForm({ ...assignForm, shift: e.target.value })} className="input">
                <option value="MORNING">Morning</option>
                <option value="EVENING">Evening</option>
                <option value="NIGHT">Night</option>
                <option value="ROTATING">Rotating</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAssignModalCp(null)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Assign Officer</button>
          </div>
        </form>
      </Modal>

      {/* Operational Status Modal */}
      <Modal open={Boolean(statusModalCp)} onClose={() => setStatusModalCp(null)} title={`Update Status — ${statusModalCp?.code}`} size="md">
        <form onSubmit={handleStatusUpdate} className="space-y-4">
          <div>
            <label className="label">Operational Status</label>
            <select value={statusForm.operational_status} onChange={(e) => setStatusForm({ ...statusForm, operational_status: e.target.value })} className="input">
              <option value="ACTIVE">Active</option>
              <option value="BUSY">Busy</option>
              <option value="FREE">Free</option>
              <option value="INACTIVE">Inactive</option>
              <option value="LOW_STAFF">Low Staff</option>
              <option value="TEMPORARILY_CLOSED">Temporarily Closed</option>
              <option value="OFFLINE">Offline</option>
            </select>
          </div>
          <div>
            <label className="label">Operational Remark</label>
            <textarea rows={3} value={statusForm.remarks} onChange={(e) => setStatusForm({ ...statusForm, remarks: e.target.value })} placeholder="Optional status note broadcast to Command Center..." className="input" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setStatusModalCp(null)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Update &amp; Broadcast</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
