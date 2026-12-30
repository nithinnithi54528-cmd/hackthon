import React, { useEffect, useState } from 'react';
import { Radio, Send, RefreshCw, Zap, MessageSquare } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/socket';
import { formatDateTime } from '../lib/format';
import { PageHeader, Badge, DemoBadge, LoadingSpinner } from '../components/ui';
import { useToast } from '../components/ui/Toast';

export const LiveMonitoringPage: React.FC = () => {
  const { user, hasRole } = useAuth();
  const { toast } = useToast();

  const [snapshot, setSnapshot] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);

  const [updateForm, setUpdateForm] = useState({
    check_post_id: '',
    update_type: 'ROUTINE_STATUS',
    priority: 'NORMAL',
    message: '',
  });
  const [msgText, setMsgText] = useState('');

  const load = async () => {
    try {
      const res = await apiFetch('/api/monitoring/snapshot');
      setSnapshot(res);
      if (!updateForm.check_post_id && res.check_posts[0]) {
        const preferred = user?.assignedCheckPostIds?.[0] || res.check_posts[0].id;
        setUpdateForm((f) => ({ ...f, check_post_id: String(preferred) }));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const socket = getSocket();
    if (!socket) return;
    setConnected(socket.connected);
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    const onRefresh = () => load();
    const onMsg = (m: any) => {
      setSnapshot((prev: any) => (prev ? { ...prev, messages: [...prev.messages, m] } : prev));
    };
    const onUpdate = (u: any) => {
      setSnapshot((prev: any) => (prev ? { ...prev, updates: [u, ...prev.updates] } : prev));
      load();
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('inspection:created', onRefresh);
    socket.on('inspection:updated', onRefresh);
    socket.on('inspection:verified', onRefresh);
    socket.on('incident:created', onRefresh);
    socket.on('violation:created', onRefresh);
    socket.on('sync:status', onRefresh);
    socket.on('checkpost:status', onRefresh);
    socket.on('monitoring:message', onMsg);
    socket.on('monitoring:update', onUpdate);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('inspection:created', onRefresh);
      socket.off('inspection:updated', onRefresh);
      socket.off('inspection:verified', onRefresh);
      socket.off('incident:created', onRefresh);
      socket.off('violation:created', onRefresh);
      socket.off('sync:status', onRefresh);
      socket.off('checkpost:status', onRefresh);
      socket.off('monitoring:message', onMsg);
      socket.off('monitoring:update', onUpdate);
    };
  }, []);

  const submitUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/monitoring/updates', {
        method: 'POST',
        body: JSON.stringify({
          check_post_id: Number(updateForm.check_post_id),
          update_type: updateForm.update_type,
          priority: updateForm.priority,
          message: updateForm.message,
        }),
      });
      toast('Operational update broadcast live.');
      setUpdateForm((f) => ({ ...f, message: '' }));
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgText.trim()) return;
    try {
      await apiFetch('/api/monitoring/messages', {
        method: 'POST',
        body: JSON.stringify({
          check_post_id: updateForm.check_post_id ? Number(updateForm.check_post_id) : null,
          body: msgText.trim(),
        }),
      });
      setMsgText('');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  const triggerSimulatedPulse = async () => {
    try {
      const res = await apiFetch('/api/monitoring/simulate-pulse', { method: 'POST' });
      toast(res.message, 'info');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };

  if (loading) return <LoadingSpinner label="Establishing real-time command feed..." />;

  return (
    <div>
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
        <strong>Demo / simulated monitoring:</strong> Any pulse marked <strong>SIMULATED</strong> is test data, not a real vehicle or incident.
      </div>

      <PageHeader
        title="Live Check Post Monitoring"
        subtitle="Real-time operational status, inspection throughput, updates, and officer-command coordination."
        badge={
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${connected ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-amber-50 text-amber-700 ring-1 ring-amber-200'}`}>
            <Radio className={`h-3 w-3 ${connected ? 'animate-pulse' : ''}`} />
            {connected ? 'WebSocket Live' : 'Sync Mode'}
          </span>
        }
        actions={
          <>
            {hasRole('ADMIN', 'SENIOR_OFFICER') && (
              <button onClick={triggerSimulatedPulse} className="btn-secondary" title="Clearly labelled simulated test inspection">
                <Zap className="h-4 w-4 text-indigo-600" />
                Simulate Demo Pulse
              </button>
            )}
            <button onClick={load} className="btn-primary">
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </>
        }
      />

      {/* Live Check Post Board */}
      <div className="card mb-6 overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">District Check Post Live Board</h3>
          <DemoBadge text="Sample Coordinates" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className="th">Check Post</th>
                <th className="th">Status</th>
                <th className="th text-right">Total</th>
                <th className="th text-right">Verified</th>
                <th className="th text-right">Pending Verif.</th>
                <th className="th text-right">Synchronized</th>
                <th className="th text-right">Violations</th>
                <th className="th text-right">Open Cases</th>
                <th className="th">Last Activity</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.check_posts.map((cp: any) => (
                <tr key={cp.id} className="hover:bg-slate-50">
                  <td className="td text-xs">
                    <div className="font-semibold text-slate-900">{cp.name}</div>
                    <div className="text-slate-500">{cp.code} · {cp.taluk}</div>
                  </td>
                  <td className="td"><Badge status={cp.operational_status} /></td>
                  <td className="td text-right font-bold tabular-nums text-blue-700">{cp.total_inspections}</td>
                  <td className="td text-right tabular-nums text-emerald-700">{cp.verified_inspections ?? cp.completed_inspections}</td>
                  <td className="td text-right tabular-nums text-amber-700">{cp.pending_verifications ?? cp.pending_inspections}</td>
                  <td className="td text-right tabular-nums text-blue-700">{cp.synchronized_inspections ?? 0}</td>
                  <td className="td text-right tabular-nums text-rose-600">{cp.reported_violations}</td>
                  <td className="td text-right tabular-nums font-semibold">{cp.pending_cases}</td>
                  <td className="td text-xs text-slate-500">{cp.last_activity_at ? formatDateTime(cp.last_activity_at) : 'No entries yet'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom Split: Operational Updates + Officer↔Command Comms */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card p-5 flex flex-col">
          <h3 className="text-sm font-bold text-slate-900 mb-3">Operational Updates Feed</h3>
          <form onSubmit={submitUpdate} className="mb-4 space-y-2.5 rounded-xl bg-slate-50 p-3.5 border border-slate-200">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select value={updateForm.check_post_id} onChange={(e) => setUpdateForm({ ...updateForm, check_post_id: e.target.value })} className="input !py-1.5 text-xs sm:col-span-2">
                {snapshot.check_posts.map((cp: any) => <option key={cp.id} value={cp.id}>{cp.name}</option>)}
              </select>
              <select value={updateForm.priority} onChange={(e) => setUpdateForm({ ...updateForm, priority: e.target.value })} className="input !py-1.5 text-xs">
                <option value="NORMAL">Normal</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </select>
            </div>
            <div className="flex gap-2">
              <input required value={updateForm.message} onChange={(e) => setUpdateForm({ ...updateForm, message: e.target.value })} placeholder="Submit shift/traffic/staffing update..." className="input !py-1.5 text-xs" />
              <button type="submit" className="btn-primary !py-1.5 !px-3 text-xs shrink-0">Post</button>
            </div>
          </form>

          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {snapshot.updates.map((u: any) => (
              <div key={u.id} className="rounded-lg border border-slate-200 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{u.check_post_name}</span>
                  <div className="flex items-center gap-1">
                    {u.is_simulated ? <DemoBadge text="Simulated" /> : null}
                    <Badge status={u.priority === 'URGENT' ? 'CRITICAL' : u.priority === 'HIGH' ? 'WARNING' : 'INFO'} label={u.priority} />
                  </div>
                </div>
                <p className="mt-1 text-slate-700">{u.message}</p>
                <p className="mt-1 text-[10px] text-slate-400">{u.submitted_by_name} · {formatDateTime(u.created_at)}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Live Coordination Messaging */}
        <div className="card p-5 flex flex-col">
          <div className="mb-3 flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-blue-700" />
            <h3 className="text-sm font-bold text-slate-900">Officer ↔ Command Coordination Channel</h3>
          </div>
          <div className="flex-1 space-y-2.5 max-h-[380px] overflow-y-auto rounded-xl bg-slate-50 p-3 border border-slate-200 mb-3">
            {snapshot.messages.map((m: any) => {
              const mine = m.sender_id === user?.id;
              return (
                <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] rounded-xl px-3.5 py-2 text-xs shadow-sm ${mine ? 'bg-navy-900 text-white' : 'bg-white border border-slate-200 text-slate-800'}`}>
                    <div className={`text-[10px] font-semibold mb-0.5 ${mine ? 'text-blue-300' : 'text-blue-700'}`}>
                      {m.sender_name} · {m.check_post_name || 'Command'}
                    </div>
                    <p>{m.body}</p>
                    <div className={`mt-1 text-[9px] ${mine ? 'text-slate-400' : 'text-slate-400'}`}>{formatDateTime(m.created_at)}</div>
                  </div>
                </div>
              );
            })}
          </div>
          <form onSubmit={sendMessage} className="flex gap-2">
            <input value={msgText} onChange={(e) => setMsgText(e.target.value)} placeholder="Type operational message to command / officers..." className="input" />
            <button type="submit" className="btn-primary shrink-0">
              <Send className="h-4 w-4" />
              Send
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
