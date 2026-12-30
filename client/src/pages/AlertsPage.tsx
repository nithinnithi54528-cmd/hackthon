import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck, Check } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { getSocket } from '../lib/socket';
import { NotificationItem } from '../types';
import { formatDateTime } from '../lib/format';
import { PageHeader, Badge, LoadingSpinner, EmptyState } from '../components/ui';
import { useToast } from '../components/ui/Toast';

const OPS_CATEGORIES = ['INSPECTION_VERIFIED', 'VERIFICATION', 'VIOLATION', 'VIOLATION_REVIEW', 'VEHICLE_ALERT', 'SYNC'];

export const AlertsPage: React.FC = () => {
  const { toast } = useToast();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread' | 'CRITICAL' | 'VERIFICATION'>('all');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<{ notifications: NotificationItem[] }>('/api/notifications');
      setItems(res.notifications || []);
    } catch {
      // ignore transient error
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const socket = getSocket();
    if (!socket) return;
    const refresh = () => load(true);
    socket.on('notification:new', refresh);
    socket.on('inspection:verified', refresh);
    socket.on('violation:created', refresh);
    socket.on('violation:updated', refresh);
    socket.on('vehicle:unresolved-alert', refresh);
    socket.on('sync:status', refresh);
    return () => {
      socket.off('notification:new', refresh);
      socket.off('inspection:verified', refresh);
      socket.off('violation:created', refresh);
      socket.off('violation:updated', refresh);
      socket.off('vehicle:unresolved-alert', refresh);
      socket.off('sync:status', refresh);
    };
  }, [load]);

  const markRead = async (id: number) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
  };

  const markAll = async () => {
    await apiFetch('/api/notifications/mark-all-read', { method: 'POST' });
    setItems((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
    toast('All alerts marked as read.');
  };

  const filtered = items.filter((n) => {
    if (filter === 'unread') return !n.is_read;
    if (filter === 'CRITICAL') return n.severity === 'CRITICAL';
    if (filter === 'VERIFICATION') return OPS_CATEGORIES.includes(n.category);
    return true;
  });

  return (
    <div>
      <PageHeader
        title="Alerts & Notifications"
        subtitle="Real-time notifications for verified inspections, synchronization status, unresolved vehicle cases, violations, cash thresholds, prohibited items, and incidents."
        actions={
          <div className="flex gap-2">
            <button onClick={() => load()} className="btn-secondary">
              <Bell className="h-4 w-4" />
              Refresh
            </button>
            <button onClick={markAll} className="btn-secondary">
              <CheckCheck className="h-4 w-4" />
              Mark All Read
            </button>
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        {[
          { id: 'all', label: `All (${items.length})` },
          { id: 'unread', label: `Unread (${items.filter((i) => !i.is_read).length})` },
          { id: 'CRITICAL', label: `Critical (${items.filter((i) => i.severity === 'CRITICAL').length})` },
          { id: 'VERIFICATION', label: `Verification & Sync (${items.filter((i) => OPS_CATEGORIES.includes(i.category)).length})` },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setFilter(t.id as any)}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              filter === t.id ? 'bg-navy-900 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingSpinner />
      ) : filtered.length === 0 ? (
        <EmptyState title="No alerts match your filter" />
      ) : (
        <div className="card divide-y divide-slate-100">
          {filtered.map((n) => (
            <div key={n.id} className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 ${!n.is_read ? 'bg-blue-50/40' : ''}`}>
              <div className="flex items-start gap-3">
                <div className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${n.severity === 'CRITICAL' ? 'bg-rose-100 text-rose-700' : n.severity === 'WARNING' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                  <Bell className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-bold text-slate-900">{n.title}</h4>
                    <Badge status={n.severity} />
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{n.category}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{n.message}</p>
                  <p className="mt-1 text-[11px] text-slate-400">{formatDateTime(n.created_at)}</p>
                </div>
              </div>
              {!n.is_read && (
                <button onClick={() => markRead(n.id)} className="btn-secondary !px-3 !py-1.5 text-xs shrink-0 self-start sm:self-center">
                  <Check className="h-3.5 w-3.5" />
                  Acknowledge
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
