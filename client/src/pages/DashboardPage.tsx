import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  Car,
  CheckCircle2,
  Clock,
  AlertTriangle,
  ClipboardList,
  Banknote,
  Package,
  RefreshCw,
  MapPin,
  Sparkles,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/socket';
import { formatINR, humanizeLabel } from '../lib/format';
import { KpiCard, PageHeader, LoadingSpinner, DemoBadge, Badge, AdvisoryBanner } from '../components/ui';

const PIE_COLORS = ['#1d4ed8', '#0d9488', '#6366f1', '#f59e0b', '#e11d48', '#64748b', '#0891b2'];

export const DashboardPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isOfficer = user?.role_code === 'CHECKPOST_OFFICER';
  const [data, setData] = useState<any | null>(null);
  const [patterns, setPatterns] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const [dash, ai] = await Promise.all([
        apiFetch('/api/reports/dashboard'),
        apiFetch('/api/ai/unusual-patterns'),
      ]);
      setData(dash);
      setPatterns(ai);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const socket = getSocket();
    if (!socket) return;
    const refresh = () => load();
    const events = [
      'inspection:created',
      'inspection:updated',
      'inspection:submitted',
      'inspection:verified',
      'inspection:correction',
      'incident:created',
      'incident:updated',
      'violation:created',
      'violation:updated',
      'checkpost:status',
      'sync:status',
      'vehicle:unresolved-alert',
    ];
    events.forEach((ev) => socket.on(ev, refresh));
    return () => {
      events.forEach((ev) => socket.off(ev, refresh));
    };
  }, []);

  if (loading) return <LoadingSpinner label="Loading Shivamogga command analytics..." />;
  if (!data) return null;

  const { kpis, charts } = data;

  if (isOfficer) {
    return (
      <div className="space-y-6">
        <PageHeader
          title={`Welcome, ${user?.full_name || 'Officer'}`}
          subtitle={
            user?.assignedCheckPosts?.length
              ? `Assigned Check Post: ${user.assignedCheckPosts.map((c) => c.name).join(', ')}`
              : 'Check Post Officer Workspace'
          }
          actions={
            <button onClick={load} className="btn-secondary">
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          }
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            title="Assigned Check Posts"
            value={kpis.total_active_check_posts}
            subtitle="Active posts"
            icon={<ShieldCheck className="h-5 w-5" />}
            accent="emerald"
          />
          <KpiCard
            title="Vehicles Inspected"
            value={kpis.total_vehicles_inspected}
            subtitle="Total logged"
            icon={<Car className="h-5 w-5" />}
            accent="blue"
          />
          <KpiCard
            title="Completed"
            value={kpis.total_completed_inspections}
            subtitle="Cleared checks"
            icon={<CheckCircle2 className="h-5 w-5" />}
            accent="emerald"
          />
          <KpiCard
            title="Pending"
            value={kpis.pending_inspections}
            subtitle="Needs attention"
            icon={<Clock className="h-5 w-5" />}
            accent="amber"
          />
        </div>

        <div className="card p-6">
          <h3 className="text-sm font-bold text-slate-900">Quick Actions</h3>
          <p className="mt-1 text-xs text-slate-500">Jump straight to your daily check post tasks.</p>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <button onClick={() => navigate('/inspections')} className="btn-primary justify-start py-3">
              <Car className="h-4 w-4" />
              New Vehicle Inspection
            </button>
            <button onClick={() => navigate('/documents')} className="btn-secondary justify-start py-3">
              <ClipboardList className="h-4 w-4" />
              Verify Documents
            </button>
            <button onClick={() => navigate('/cash-goods')} className="btn-secondary justify-start py-3">
              <Banknote className="h-4 w-4" />
              Cash &amp; Goods
            </button>
            <button onClick={() => navigate('/violations')} className="btn-secondary justify-start py-3">
              <AlertTriangle className="h-4 w-4" />
              Report Violation
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
        <strong>Demo data notice:</strong> Dashboard values include seeded, approximate, and simulated records. They are not official operational statistics.
      </div>
      <PageHeader
        title="Command Dashboard"
        subtitle="District-wide operational visibility across election check posts, inspections, and incidents."
        badge={<DemoBadge text="Includes Sample / Demo Data" />}
        actions={
          <>
            <button onClick={() => navigate('/gis-map')} className="btn-secondary">
              <MapPin className="h-4 w-4" />
              Open GIS Map
            </button>
            <button onClick={load} className="btn-primary">
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </>
        }
      />

      {/* 8 Mandatory KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Active Check Posts"
          value={`${kpis.total_active_check_posts} / ${kpis.total_check_posts}`}
          subtitle="Operational across district"
          icon={<ShieldCheck className="h-5 w-5" />}
          accent="emerald"
        />
        <KpiCard
          title="Vehicles Inspected"
          value={kpis.total_vehicles_inspected}
          subtitle={`${kpis.possible_duplicates} possible duplicate flagged`}
          icon={<Car className="h-5 w-5" />}
          accent="blue"
        />
        <KpiCard
          title="Verified Inspections"
          value={kpis.total_verified_inspections}
          subtitle="Authoritative, locked records"
          icon={<CheckCircle2 className="h-5 w-5" />}
          accent="emerald"
        />
        <KpiCard
          title="Pending Verifications"
          value={kpis.total_pending_verifications}
          subtitle={`${kpis.draft_inspections} draft · ${kpis.flagged_inspections} flagged`}
          icon={<Clock className="h-5 w-5" />}
          accent="amber"
        />
        <KpiCard
          title="Reported Violations"
          value={kpis.total_reported_violations}
          subtitle="Suspected for legal review"
          icon={<AlertTriangle className="h-5 w-5" />}
          accent="rose"
        />
        <KpiCard
          title="Pending Cases"
          value={kpis.pending_cases}
          subtitle={`${kpis.total_seizures_pending} seizure approvals waiting`}
          icon={<ClipboardList className="h-5 w-5" />}
          accent="indigo"
        />
        <KpiCard
          title="Cash-Related Incidents"
          value={kpis.cash_related_incidents}
          subtitle="Monitoring threshold escalations"
          icon={<Banknote className="h-5 w-5" />}
          accent="amber"
        />
        <KpiCard
          title="Goods-Related Records"
          value={kpis.goods_related_incidents}
          subtitle="Commercial / material entries"
          icon={<Package className="h-5 w-5" />}
          accent="slate"
        />
      </div>

      {/* Centralized Verification & Synchronization KPIs */}
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Synchronized Records"
          value={kpis.total_synchronized_records}
          subtitle={`${kpis.total_sync_targets} target deliveries · ${kpis.failed_sync_targets} failed`}
          icon={<RefreshCw className="h-5 w-5" />}
          accent="blue"
        />
        <KpiCard
          title="Draft Inspections"
          value={kpis.draft_inspections}
          subtitle="Saved, not yet submitted"
          icon={<Clock className="h-5 w-5" />}
          accent="amber"
        />
        <KpiCard
          title="Unresolved Violation Cases"
          value={kpis.unresolved_violations}
          subtitle={`${kpis.violations_pending_review} awaiting · ${kpis.violations_confirmed} confirmed`}
          icon={<AlertTriangle className="h-5 w-5" />}
          accent="rose"
        />
        <KpiCard
          title="Last Successful Sync"
          value={kpis.last_successful_sync ? new Date(kpis.last_successful_sync.replace(' ', 'T')).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—'}
          subtitle={`${kpis.synced_sync_targets} synced · ${kpis.pending_sync_targets} pending · ${kpis.failed_sync_targets} failed`}
          icon={<ShieldCheck className="h-5 w-5" />}
          accent="emerald"
        />
      </div>

      {/* Primary Charts Row */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="card p-5 lg:col-span-8">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Daily Vehicle Inspection Trend</h3>
              <p className="text-xs text-slate-500">Total, verified, pending verification, and flagged inspections across Shivamogga</p>
            </div>
          </div>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={charts.dailyInspections}>
                <defs>
                  <linearGradient id="totGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#1d4ed8" stopOpacity={0.25} />
                    <stop offset="95%" stopColor="#1d4ed8" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} stroke="#64748b" />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} stroke="#64748b" />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="total" name="Total Inspected" stroke="#1d4ed8" fill="url(#totGrad)" strokeWidth={2} />
                <Area type="monotone" dataKey="verified" name="Verified" stroke="#059669" fillOpacity={0} strokeWidth={2} />
                <Area type="monotone" dataKey="pending_verifications" name="Pending Verification" stroke="#d97706" fillOpacity={0} strokeWidth={2} />
                <Area type="monotone" dataKey="flagged" name="Flagged for Review" stroke="#e11d48" fillOpacity={0} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card p-5 lg:col-span-4">
          <h3 className="text-sm font-bold text-slate-900">Vehicle Category Statistics</h3>
          <p className="mb-3 text-xs text-slate-500">Distribution of inspected vehicle types</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={charts.byVehicleType} dataKey="value" nameKey="name" innerRadius={55} outerRadius={88} paddingAngle={3}>
                  {charts.byVehicleType.map((_: any, i: number) => (
                    <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Verification Pipeline + Highest Activity Check Posts */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="card p-5 lg:col-span-4">
          <h3 className="text-sm font-bold text-slate-900">Verification Status Breakdown</h3>
          <p className="mb-3 text-xs text-slate-500">Six-state centralized verification workflow</p>
          <div className="space-y-2">
            {(charts.byVerificationStatus || []).map((row: any) => (
              <div key={row.status} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                <Badge status={row.status} />
                <span className="text-sm font-bold tabular-nums text-slate-900">{row.count}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 rounded-lg border border-slate-200 p-3 text-[11px] text-slate-600">
            <p className="font-semibold text-slate-800">Synchronization delivery targets</p>
            <p className="mt-1">Synced: <strong className="text-emerald-700">{kpis.synced_sync_targets}</strong> · Pending: <strong className="text-amber-700">{kpis.pending_sync_targets}</strong> · Failed: <strong className="text-rose-700">{kpis.failed_sync_targets}</strong></p>
          </div>
        </div>

        <div className="card p-5 lg:col-span-8">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Highest Activity Check Posts</h3>
              <p className="text-xs text-slate-500">Top performing check posts by verified throughput</p>
            </div>
            <button onClick={() => navigate('/sync')} className="text-xs font-semibold text-blue-700 hover:underline">Open sync log</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">#</th>
                  <th className="th">Check Post</th>
                  <th className="th">Taluk</th>
                  <th className="th text-right">Inspections</th>
                  <th className="th text-right">Verified</th>
                  <th className="th text-right">Synchronized</th>
                  <th className="th text-right">Pending</th>
                  <th className="th text-right">Violations</th>
                </tr>
              </thead>
              <tbody>
                {(charts.highestActivityPosts || []).map((p: any) => (
                  <tr key={p.code} className="hover:bg-slate-50">
                    <td className="td text-xs font-bold text-slate-500">{p.rank}</td>
                    <td className="td">
                      <div className="font-semibold text-slate-900">{p.name}</div>
                      <div className="font-mono text-[11px] text-slate-500">{p.code}</div>
                    </td>
                    <td className="td text-xs">{p.taluk}</td>
                    <td className="td text-right font-semibold tabular-nums text-blue-700">{p.inspections}</td>
                    <td className="td text-right tabular-nums text-emerald-700">{p.verified}</td>
                    <td className="td text-right tabular-nums">{p.synchronized ?? p.verified}</td>
                    <td className="td text-right tabular-nums text-amber-700">{p.pending_verifications}</td>
                    <td className="td text-right tabular-nums text-rose-600">{p.violations}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Second Charts Row */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <h3 className="text-sm font-bold text-slate-900">Check Post-Wise Inspection Comparison</h3>
          <p className="mb-4 text-xs text-slate-500">Verified, pending, and reported violations by check post</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.byCheckPost}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="code" tick={{ fontSize: 10 }} stroke="#64748b" />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} stroke="#64748b" />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="verified" name="Verified" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="pending_verifications" name="Pending Verification" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="violations" name="Violations" fill="#e11d48" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card p-5">
          <h3 className="text-sm font-bold text-slate-900">Reported Violation Categories</h3>
          <p className="mb-4 text-xs text-slate-500">Breakdown of suspected violations logged for review</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.byViolationCategory} layout="vertical" margin={{ left: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} stroke="#64748b" />
                <YAxis type="category" dataKey="name" width={175} tick={{ fontSize: 10 }} stroke="#64748b" />
                <Tooltip />
                <Bar dataKey="count" name="Reports" fill="#0b1628" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Third Row: Cash vs Goods + Police Station Performance */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <h3 className="text-sm font-bold text-slate-900">Cash-Related Analytics (Declared vs Observed)</h3>
          <p className="mb-4 text-xs text-slate-500">Aggregate INR amounts by check post</p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.cashAnalytics}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="check_post" tick={{ fontSize: 11 }} />
                <YAxis tickFormatter={(v) => `₹${Math.round(v / 1000)}k`} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(val: any) => formatINR(val)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="declared" name="Declared Cash" fill="#64748b" radius={[4, 4, 0, 0]} />
                <Bar dataKey="observed" name="Observed Cash" fill="#d97706" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="card p-5">
          <h3 className="text-sm font-bold text-slate-900">Police Station-Wise Performance</h3>
          <p className="mb-4 text-xs text-slate-500">Consolidated inspections &amp; reported violations</p>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">Police Station</th>
                  <th className="th">Taluk</th>
                  <th className="th text-right">Posts</th>
                  <th className="th text-right">Inspected</th>
                  <th className="th text-right">Verified</th>
                  <th className="th text-right">Pending</th>
                  <th className="th text-right">Violations</th>
                </tr>
              </thead>
              <tbody>
                {charts.byPoliceStation.map((s: any) => (
                  <tr key={s.name} className="hover:bg-slate-50">
                    <td className="td font-medium text-slate-800">{s.name}</td>
                    <td className="td text-xs">{s.taluk}</td>
                    <td className="td text-right tabular-nums">{s.check_posts}</td>
                    <td className="td text-right font-semibold tabular-nums text-blue-700">{s.inspections}</td>
                    <td className="td text-right tabular-nums text-emerald-700">{s.verified}</td>
                    <td className="td text-right tabular-nums text-amber-700">{s.pending_verifications}</td>
                    <td className="td text-right tabular-nums text-rose-600">{s.violations}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Incident Pipeline + AI Decision Support Patterns */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="card p-5 lg:col-span-5">
          <h3 className="text-sm font-bold text-slate-900">Incident Status Breakdown</h3>
          <p className="mb-3 text-xs text-slate-500">Pending vs closed workflow distribution</p>
          <div className="space-y-2.5 mt-4">
            {charts.byIncidentStatus.map((row: any) => (
              <div key={row.name} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
                <Badge status={row.name} label={humanizeLabel(row.name)} />
                <span className="text-sm font-bold tabular-nums text-slate-900">{row.count}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card p-5 lg:col-span-7">
          <div className="mb-3 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-700" />
            <h3 className="text-sm font-bold text-slate-900">AI Decision-Support: Unusual Inspection Patterns</h3>
          </div>
          <AdvisoryBanner
            text={
              patterns?.disclaimer ||
              'Decision-support observations only. Final decisions must be made by authorized officers following due process.'
            }
          />
          <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
            {(patterns?.patterns || []).slice(0, 6).map((p: any, idx: number) => (
              <div key={idx} className="rounded-lg border border-slate-200 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-900">{p.title}</p>
                  <Badge status={p.severity} />
                </div>
                <p className="mt-1 text-xs text-slate-600">{p.description}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
