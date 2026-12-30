import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, Clock, Wifi, Send, Search } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/socket';
import { formatDateTime, humanizeLabel } from '../lib/format';
import { PageHeader, Badge, KpiCard, LoadingSpinner, EmptyState } from '../components/ui';
import { useToast } from '../components/ui/Toast';

export const SynchronizationPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const { toast } = useToast();

  const [summary, setSummary] = useState<any | null>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [logSummary, setLogSummary] = useState<any>({ total: 0, SYNCED: 0, PENDING: 0, FAILED: 0 });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [entityType, setEntityType] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (entityType) qs.set('entity_type', entityType);
      if (status) qs.set('status', status);
      if (q.trim()) qs.set('q', q.trim());
      qs.set('limit', '300');
      const [sRes, lRes] = await Promise.all([
        apiFetch('/api/sync/summary'),
        apiFetch(`/api/sync/logs?${qs.toString()}`),
      ]);
      setSummary(sRes);
      setLogs(lRes.logs || []);
      setLogSummary(lRes.summary || { total: 0, SYNCED: 0, PENDING: 0, FAILED: 0 });
    } catch (err: any) {
      if (!silent) toast(err.message, 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [entityType, status, q]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const onSync = () => load(true);
    socket.on('sync:status', onSync);
    socket.on('inspection:verified', onSync);
    socket.on('inspection:updated', onSync);
    socket.on('violation:created', onSync);
    socket.on('violation:updated', onSync);
    return () => {
      socket.off('sync:status', onSync);
      socket.off('inspection:verified', onSync);
      socket.off('inspection:updated', onSync);
      socket.off('violation:created', onSync);
      socket.off('violation:updated', onSync);
    };
  }, [load]);

  const retryAll = async () => {
    setBusyId('all');
    try {
      const res = await apiFetch('/api/sync/retry', { method: 'POST', body: JSON.stringify({}) });
      toast(res.message);
      await load(true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const retryOne = async (log: any) => {
    const key = `${log.entity_type}-${log.entity_id}`;
    setBusyId(key);
    try {
      const res = await apiFetch('/api/sync/retry', {
        method: 'POST',
        body: JSON.stringify({ entity_type: log.entity_type, entity_id: log.entity_id }),
      });
      toast(res.message);
      await load(true);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const canManage = hasPerm('sync:manage');
  const pendingOrFailed = (logSummary.PENDING || 0) + (logSummary.FAILED || 0);
  const logStats = summary?.logs || {};
  const inspStats = summary?.inspections || {};

  return (
    <div>
      <PageHeader
        title="Real-Time Data Synchronization"
        subtitle="Central synchronization log for verified inspections and reported violations across all authorized check posts. Failed deliveries retry automatically with exponential backoff."
        actions={
          <div className="flex gap-2">
            <button onClick={() => load()} className="btn-secondary">
              <RefreshCw className="h-4 w-4" /> Refresh
            </button>
            {canManage && (
              <button onClick={retryAll} disabled={busyId === 'all'} className="btn-primary">
                <Send className="h-4 w-4" /> {busyId === 'all' ? 'Retrying...' : 'Retry Pending / Failed'}
              </button>
            )}
          </div>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          title="Total Sync Targets"
          value={logStats.total_targets ?? 0}
          subtitle={`${logStats.synced_targets ?? 0} delivered successfully`}
          icon={<Wifi className="h-5 w-5" />}
          accent="blue"
        />
        <KpiCard
          title="Pending Delivery"
          value={logStats.pending_targets ?? 0}
          subtitle="Queued for delivery or retry"
          icon={<Clock className="h-5 w-5" />}
          accent="amber"
        />
        <KpiCard
          title="Failed Delivery"
          value={logStats.failed_targets ?? 0}
          subtitle="Auto-retry scheduled with backoff"
          icon={<AlertTriangle className="h-5 w-5" />}
          accent="rose"
        />
        <KpiCard
          title="Synchronized Inspections"
          value={inspStats.synchronized_records ?? 0}
          subtitle={`${inspStats.verified_inspections ?? 0} verified · ${inspStats.retrying_records ?? 0} retrying · ${inspStats.failed_records ?? 0} failed`}
          icon={<CheckCircle2 className="h-5 w-5" />}
          accent="emerald"
        />
      </div>

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="card p-4 text-xs">
          <p className="font-bold uppercase tracking-wide text-slate-500">Connected Real-Time Clients</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">{summary?.connected_socket_clients ?? 0}</p>
          <p className="mt-1 text-slate-500">Authorized check post sessions receiving live updates.</p>
        </div>
        <div className="card p-4 text-xs">
          <p className="font-bold uppercase tracking-wide text-slate-500">Last Successful Sync</p>
          <p className="mt-1 text-lg font-bold text-slate-900">{formatDateTime(logStats.last_successful_sync)}</p>
          <p className="mt-1 text-slate-500">Latest confirmed cross-post delivery timestamp.</p>
        </div>
        <div className="card p-4 text-xs">
          <p className="font-bold uppercase tracking-wide text-slate-500">Auto-Retry Worker</p>
          <p className="mt-1 text-lg font-bold text-slate-900">Every {summary?.worker_interval_seconds ?? 5}s</p>
          <p className="mt-1 text-slate-500">Backoff ladder: 5s, 15s, 30s, 60s, 120s, 300s.</p>
        </div>
      </div>

      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && load()}
              placeholder="Search reference no, origin/target check post, error..."
              className="input pl-9"
            />
          </div>
          <select value={entityType} onChange={(e) => setEntityType(e.target.value)} className="input md:col-span-3">
            <option value="">All Entity Types</option>
            <option value="INSPECTION">Inspections</option>
            <option value="VIOLATION">Violations</option>
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="input md:col-span-2">
            <option value="">All Log Statuses</option>
            <option value="SYNCED">Synced</option>
            <option value="PENDING">Pending</option>
            <option value="FAILED">Failed</option>
          </select>
          <div className="md:col-span-2">
            <button onClick={() => load()} className="btn-secondary w-full">
              <RefreshCw className="h-4 w-4" /> Filter
            </button>
          </div>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">
          Showing {logs.length} of {logSummary.total} synchronization log entries · Pending: {logSummary.PENDING} · Failed: {logSummary.FAILED} · Synced: {logSummary.SYNCED}
        </p>
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : logs.length === 0 ? (
        <EmptyState title="No synchronization logs found" description="Logs appear when a verified inspection or reported violation is fanned out to other authorized check posts." />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Reference / Entity</th>
                  <th className="th">Event</th>
                  <th className="th">Origin Check Post</th>
                  <th className="th">Target Check Post</th>
                  <th className="th">Status</th>
                  <th className="th">Delivery Details</th>
                  <th className="th text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50">
                    <td className="td">
                      <div className="font-mono text-xs font-bold text-slate-900">{l.reference_no || `#${l.entity_id}`}</div>
                      <div className="text-[11px] text-slate-500">{humanizeLabel(l.entity_type)} #{l.entity_id}</div>
                    </td>
                    <td className="td text-xs">{humanizeLabel(l.event_type)}</td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{l.origin_check_post_name || '—'}</div>
                      <div className="text-[11px] text-slate-500">Queued {formatDateTime(l.created_at)}</div>
                    </td>
                    <td className="td text-xs">
                      <div className="font-medium text-slate-800">{l.target_check_post_name || '—'}</div>
                      <div className="text-[11px] text-slate-500">Target post #{l.target_check_post_id ?? '—'}</div>
                    </td>
                    <td className="td">
                      <Badge status={l.status} />
                    </td>
                    <td className="td text-[11px] text-slate-600">
                      <div>Attempts: {l.attempts}</div>
                      {l.status === 'SYNCED' && <div className="text-emerald-700">Delivered {formatDateTime(l.synced_at)}</div>}
                      {l.next_retry_at && l.status !== 'SYNCED' && <div className="text-amber-700">Next retry {formatDateTime(l.next_retry_at)}</div>}
                      {l.last_error && <div className="text-rose-700">{l.last_error}</div>}
                    </td>
                    <td className="td text-right">
                      {canManage && l.status !== 'SYNCED' ? (
                        <button
                          onClick={() => retryOne(l)}
                          disabled={busyId === `${l.entity_type}-${l.entity_id}`}
                          className="btn-secondary !px-2 !py-1 text-xs"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Retry
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">{l.status === 'SYNCED' ? 'Delivered' : 'Supervisor only'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!canManage && (
        <p className="mt-3 text-[11px] text-slate-500">
          Manual retry controls are restricted to authorized supervisory officers. Failed deliveries continue to retry automatically in the background.
        </p>
      )}
      {pendingOrFailed > 0 && canManage && (
        <p className="mt-3 text-[11px] text-amber-700">
          {pendingOrFailed} log entries are pending or failed. The background worker retries due entries automatically; use “Retry Pending / Failed” to force an immediate attempt.
        </p>
      )}
    </div>
  );
};
