import React, { useEffect, useState } from 'react';
import { Users, Shield, Building2, Settings, ScrollText, Database, Plus, CheckCircle2, Lock, KeyRound } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatBytes, formatDateTime } from '../lib/format';
import { PageHeader, Badge, Modal, LoadingSpinner, AdvisoryBanner } from '../components/ui';
import { useToast } from '../components/ui/Toast';

type AdminTab = 'users' | 'roles' | 'stations' | 'resets' | 'configs' | 'audit' | 'backups';

export const AdministrationPage: React.FC = () => {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  const isAdmin = hasRole('ADMIN');

  const [tab, setTab] = useState<AdminTab>(isAdmin ? 'users' : 'stations');
  const [loading, setLoading] = useState(true);

  const [users, setUsers] = useState<any[]>([]);
  const [rolesData, setRolesData] = useState<any | null>(null);
  const [stations, setStations] = useState<any[]>([]);
  const [configs, setConfigs] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [resetRequests, setResetRequests] = useState<any[]>([]);
  const [resetModal, setResetModal] = useState<any | null>(null);
  const [resetPassword, setResetPassword] = useState('');

  const [userModal, setUserModal] = useState(false);
  const [userForm, setUserForm] = useState({
    username: '',
    email: '',
    full_name: '',
    badge_number: '',
    rank_title: '',
    phone: '',
    password: '',
    role_code: 'CHECKPOST_OFFICER',
    police_station_id: '',
  });

  const [stationModal, setStationModal] = useState(false);
  const [stationForm, setStationForm] = useState({
    code: '',
    name: '',
    taluk: '',
    sub_division: '',
    contact_number: '',
    jurisdiction: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const stRes = await apiFetch('/api/check-posts/stations');
      setStations(stRes.stations);
      if (isAdmin) {
        const [uRes, rRes, cRes, aRes, bRes, rrRes] = await Promise.all([
          apiFetch('/api/admin/users'),
          apiFetch('/api/admin/roles'),
          apiFetch('/api/admin/configs'),
          apiFetch('/api/admin/audit-logs?limit=150'),
          apiFetch('/api/admin/backups'),
          apiFetch('/api/admin/password-reset-requests'),
        ]);
        setUsers(uRes.users);
        setRolesData(rRes);
        setConfigs(cRes.configs);
        setLogs(aRes.logs);
        setBackups(bRes.backups);
        setResetRequests(rrRes.requests);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (!isAdmin && !hasRole('SENIOR_OFFICER')) {
    return (
      <div className="card p-10 text-center">
        <Lock className="mx-auto h-10 w-10 text-slate-400" />
        <h2 className="mt-3 text-lg font-bold text-slate-900">Restricted Administration Console</h2>
        <p className="mt-1 text-sm text-slate-500">
          Access is enforced on the backend. Only System Administrators (and Senior Officers for Police Stations) can access this area.
        </p>
      </div>
    );
  }

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          ...userForm,
          police_station_id: userForm.police_station_id ? Number(userForm.police_station_id) : null,
        }),
      });
      toast('User account created securely.');
      setUserModal(false);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const toggleUserActive = async (u: any) => {
    try {
      await apiFetch(`/api/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      toast(`Account ${u.is_active ? 'deactivated' : 'activated'}.`);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const createStation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/check-posts/stations', { method: 'POST', body: JSON.stringify(stationForm) });
      toast('Police station registered.');
      setStationModal(false);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const updateConfig = async (key: string, value: string) => {
    try {
      await apiFetch(`/api/admin/configs/${key}`, { method: 'PUT', body: JSON.stringify({ value }) });
      toast(`Saved ${key}`);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const createBackup = async () => {
    try {
      const res = await apiFetch('/api/admin/backups', {
        method: 'POST',
        body: JSON.stringify({ notes: 'Administrator manual snapshot' }),
      });
      toast(`Backup created: ${res.filename}`);
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const resolveReset = async (status: 'COMPLETED' | 'REJECTED') => {
    if (!resetModal) return;
    if (status === 'COMPLETED' && resetPassword.length < 8) {
      toast('Temporary password must contain at least 8 characters.', 'error');
      return;
    }
    try {
      await apiFetch(`/api/admin/password-reset-requests/${resetModal.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          temporary_password: status === 'COMPLETED' ? resetPassword : null,
          review_notes: status === 'COMPLETED' ? 'Identity reviewed and temporary password assigned.' : 'Reset request rejected after review.',
        }),
      });
      toast(status === 'COMPLETED' ? 'Temporary password assigned and active sessions revoked.' : 'Reset request rejected.');
      setResetModal(null);
      setResetPassword('');
      load();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const verifyBackup = async (id: number) => {
    try {
      const res = await apiFetch(`/api/admin/backups/${id}/verify`, { method: 'POST' });
      toast(res.verified ? 'Backup SHA-256 verified intact!' : 'Backup integrity mismatch!', res.verified ? 'success' : 'error');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const tabs: Array<{ id: AdminTab; label: string; icon: any; adminOnly?: boolean }> = [
    { id: 'users', label: 'Users', icon: Users, adminOnly: true },
    { id: 'roles', label: 'Roles & Permissions', icon: Shield, adminOnly: true },
    { id: 'stations', label: 'Police Stations', icon: Building2 },
    { id: 'resets', label: 'Password Resets', icon: KeyRound, adminOnly: true },
    { id: 'configs', label: 'System Config', icon: Settings, adminOnly: true },
    { id: 'audit', label: 'Audit Logs', icon: ScrollText, adminOnly: true },
    { id: 'backups', label: 'Backup & Recovery', icon: Database, adminOnly: true },
  ];

  return (
    <div>
      <PageHeader
        title="Administration & Security Console"
        subtitle="Manage users, RBAC permissions, police stations, configurations, audit logs, and verified backups."
      />

      {!isAdmin && (
        <AdvisoryBanner text="You are signed in as Senior Police Officer. Full user, role, audit, and backup controls require Administrator privileges." />
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        {tabs
          .filter((t) => !t.adminOnly || isAdmin)
          .map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition ${
                tab === id ? 'bg-navy-900 text-white shadow' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : (
        <div className="card overflow-hidden">
          {tab === 'users' && isAdmin && (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
                <h3 className="text-sm font-bold text-slate-900">Registered Accounts ({users.length})</h3>
                <button onClick={() => setUserModal(true)} className="btn-primary !py-1.5 text-xs">
                  <Plus className="h-3.5 w-3.5" /> Create User
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">User</th>
                      <th className="th">Role</th>
                      <th className="th">Badge / Station</th>
                      <th className="th">Status</th>
                      <th className="th">Last Login</th>
                      <th className="th text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="td text-xs">
                          <div className="font-semibold text-slate-900">{u.full_name}</div>
                          <div className="font-mono text-slate-500">{u.username} · {u.email}</div>
                        </td>
                        <td className="td"><Badge status="INFO" label={u.role_name} /></td>
                        <td className="td text-xs"><div>{u.badge_number || '—'}</div><div className="text-slate-500">{u.police_station_name || '—'}</div></td>
                        <td className="td"><Badge status={u.is_active ? 'ACTIVE' : 'OFFLINE'} label={u.is_active ? 'Active' : 'Deactivated'} /></td>
                        <td className="td text-xs text-slate-500">{u.last_login_at ? formatDateTime(u.last_login_at) : 'Never'}</td>
                        <td className="td text-right">
                          <button onClick={() => toggleUserActive(u)} className="btn-secondary !px-2.5 !py-1 text-xs">
                            {u.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {tab === 'roles' && rolesData && (
            <div className="p-5 overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Permission Code</th>
                    <th className="th">Module</th>
                    {rolesData.roles.map((r: any) => (
                      <th key={r.id} className="th text-center">{r.code}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rolesData.permissions.map((perm: any) => (
                    <tr key={perm.id} className="hover:bg-slate-50">
                      <td className="td font-mono text-xs font-semibold">{perm.code}</td>
                      <td className="td text-xs text-slate-500">{perm.module}</td>
                      {rolesData.roles.map((r: any) => {
                        const granted = rolesData.mappings.some((m: any) => m.role_id === r.id && m.permission_id === perm.id);
                        return (
                          <td key={r.id} className="td text-center">
                            {granted ? <CheckCircle2 className="inline h-4 w-4 text-emerald-600" /> : <span className="text-slate-300">—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'stations' && (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
                <h3 className="text-sm font-bold text-slate-900">Shivamogga Police Stations ({stations.length})</h3>
                <button onClick={() => setStationModal(true)} className="btn-primary !py-1.5 text-xs">
                  <Plus className="h-3.5 w-3.5" /> Add Station
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Code</th>
                      <th className="th">Station Name</th>
                      <th className="th">Taluk / Sub-Division</th>
                      <th className="th">Jurisdiction</th>
                      <th className="th">Contact</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stations.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="td font-mono text-xs font-bold">{s.code}</td>
                        <td className="td text-xs font-semibold text-slate-900">{s.name}</td>
                        <td className="td text-xs">{s.taluk} · {s.sub_division || '—'}</td>
                        <td className="td text-xs text-slate-600">{s.jurisdiction || '—'}</td>
                        <td className="td font-mono text-xs">{s.contact_number || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {tab === 'resets' && isAdmin && (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Username</th>
                    <th className="th">Identity Details</th>
                    <th className="th">Reason</th>
                    <th className="th">Status</th>
                    <th className="th">Requested</th>
                    <th className="th text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {resetRequests.map((request) => (
                    <tr key={request.id} className="hover:bg-slate-50">
                      <td className="td text-xs font-mono font-semibold">{request.username}</td>
                      <td className="td text-xs"><div>{request.matched_user_name || 'No matched account'}</div><div className="text-slate-500">{request.email || 'No email'} · Badge: {request.badge_number || '—'}</div></td>
                      <td className="td text-xs max-w-xs">{request.reason}</td>
                      <td className="td"><Badge status={request.status === 'COMPLETED' ? 'APPROVED' : request.status} /></td>
                      <td className="td text-xs text-slate-500">{formatDateTime(request.created_at)}</td>
                      <td className="td text-right">
                        {request.status === 'PENDING' && request.user_id && (
                          <button onClick={() => { setResetModal(request); setResetPassword(''); }} className="btn-primary !px-2.5 !py-1 text-xs">
                            <KeyRound className="h-3.5 w-3.5" /> Resolve
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {resetRequests.length === 0 && (
                    <tr><td colSpan={6} className="p-8 text-center text-xs text-slate-400">No password reset requests.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'configs' && isAdmin && (
            <div className="p-5 space-y-3">
              {configs.map((c) => (
                <div key={c.key} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                  <div>
                    <p className="font-mono text-xs font-bold text-slate-900">{c.key}</p>
                    <p className="text-xs text-slate-500">{c.description}</p>
                  </div>
                  <div className="flex gap-2">
                    <input
                      defaultValue={c.value}
                      onBlur={(e) => e.target.value !== c.value && updateConfig(c.key, e.target.value)}
                      className="input w-48 font-mono text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'audit' && isAdmin && (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">Timestamp</th>
                    <th className="th">Actor</th>
                    <th className="th">Action</th>
                    <th className="th">Entity</th>
                    <th className="th">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50">
                      <td className="td text-xs whitespace-nowrap text-slate-500">{formatDateTime(l.created_at)}</td>
                      <td className="td text-xs font-semibold">{l.actor_username} <span className="text-slate-400">({l.actor_role})</span></td>
                      <td className="td"><Badge status="INFO" label={l.action} /></td>
                      <td className="td font-mono text-xs">{l.entity_type} #{l.entity_id}</td>
                      <td className="td font-mono text-[11px] text-slate-500 max-w-xs truncate">{l.details_json || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'backups' && isAdmin && (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Hot Database Backup Snapshots</h3>
                  <p className="text-xs text-slate-500">Uses SQLite VACUUM INTO with SHA-256 verification.</p>
                </div>
                <button onClick={createBackup} className="btn-primary !py-1.5 text-xs">
                  <Database className="h-3.5 w-3.5" /> Create Backup Now
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">Snapshot File</th>
                      <th className="th">Size</th>
                      <th className="th">SHA-256 Hash</th>
                      <th className="th">Created</th>
                      <th className="th text-right">Integrity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backups.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="td font-mono text-xs font-semibold">{b.filename}</td>
                        <td className="td text-xs">{formatBytes(b.size_bytes)}</td>
                        <td className="td font-mono text-[11px] text-slate-500">{b.sha256_hash.slice(0, 20)}…</td>
                        <td className="td text-xs text-slate-500">{formatDateTime(b.created_at)}</td>
                        <td className="td text-right">
                          <button onClick={() => verifyBackup(b.id)} className="btn-secondary !px-2.5 !py-1 text-xs">
                            Verify SHA-256
                          </button>
                        </td>
                      </tr>
                    ))}
                    {backups.length === 0 && (
                      <tr><td colSpan={5} className="p-8 text-center text-xs text-slate-400">No backup snapshots yet. Click “Create Backup Now”.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      <Modal open={Boolean(resetModal)} onClose={() => setResetModal(null)} title={`Resolve Password Reset — ${resetModal?.username || ''}`} size="md">
        <div className="space-y-4">
          <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
            <div><strong>User:</strong> {resetModal?.matched_user_name || resetModal?.username}</div>
            <div><strong>Reason:</strong> {resetModal?.reason}</div>
          </div>
          <div>
            <label className="label">Temporary Password *</label>
            <input type="password" minLength={8} value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} className="input" placeholder="Minimum 8 characters" />
            <p className="mt-1 text-[11px] text-slate-500">This password replaces the account password and revokes active sessions.</p>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => resolveReset('REJECTED')} className="btn-secondary">Reject</button>
            <button type="button" disabled={resetPassword.length < 8} onClick={() => resolveReset('COMPLETED')} className="btn-primary">Assign Temporary Password</button>
          </div>
        </div>
      </Modal>

      {/* Create User Modal */}
      <Modal open={userModal} onClose={() => setUserModal(false)} title="Create New User Account">
        <form onSubmit={createUser} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div><label className="label">Full Name *</label><input required value={userForm.full_name} onChange={(e) => setUserForm({ ...userForm, full_name: e.target.value })} className="input" /></div>
            <div><label className="label">Username *</label><input required value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} className="input" /></div>
            <div><label className="label">Email *</label><input required type="email" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} className="input" /></div>
            <div><label className="label">Temporary Password (min 8) *</label><input required type="password" minLength={8} value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} className="input" /></div>
            <div>
              <label className="label">Role</label>
              <select value={userForm.role_code} onChange={(e) => setUserForm({ ...userForm, role_code: e.target.value })} className="input">
                <option value="CHECKPOST_OFFICER">Check Post Officer</option>
                <option value="SENIOR_OFFICER">Senior Police Officer</option>
                <option value="ADMIN">Administrator</option>
              </select>
            </div>
            <div>
              <label className="label">Police Station</label>
              <select value={userForm.police_station_id} onChange={(e) => setUserForm({ ...userForm, police_station_id: e.target.value })} className="input">
                <option value="">-- Optional --</option>
                {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div><label className="label">Badge Number</label><input value={userForm.badge_number} onChange={(e) => setUserForm({ ...userForm, badge_number: e.target.value })} className="input" /></div>
            <div><label className="label">Rank Title</label><input value={userForm.rank_title} onChange={(e) => setUserForm({ ...userForm, rank_title: e.target.value })} className="input" /></div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setUserModal(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Create Account</button>
          </div>
        </form>
      </Modal>

      {/* Create Police Station Modal */}
      <Modal open={stationModal} onClose={() => setStationModal(false)} title="Register Police Station" size="md">
        <form onSubmit={createStation} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Code *</label><input required value={stationForm.code} onChange={(e) => setStationForm({ ...stationForm, code: e.target.value })} placeholder="SMG-NEW" className="input" /></div>
            <div><label className="label">Taluk *</label><input required value={stationForm.taluk} onChange={(e) => setStationForm({ ...stationForm, taluk: e.target.value })} className="input" /></div>
          </div>
          <div><label className="label">Station Name *</label><input required value={stationForm.name} onChange={(e) => setStationForm({ ...stationForm, name: e.target.value })} className="input" /></div>
          <div className="grid grid-cols-2 gap-4">
            <div><label className="label">Sub-Division</label><input value={stationForm.sub_division} onChange={(e) => setStationForm({ ...stationForm, sub_division: e.target.value })} className="input" /></div>
            <div><label className="label">Contact</label><input value={stationForm.contact_number} onChange={(e) => setStationForm({ ...stationForm, contact_number: e.target.value })} className="input" /></div>
          </div>
          <div><label className="label">Jurisdiction</label><input value={stationForm.jurisdiction} onChange={(e) => setStationForm({ ...stationForm, jurisdiction: e.target.value })} className="input" /></div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setStationModal(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Station</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
