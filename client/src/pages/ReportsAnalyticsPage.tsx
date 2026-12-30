import React, { useEffect, useState } from 'react';
import { Download, Printer, BarChart3 } from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { apiFetch, buildAuthFileUrl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { CheckPost, PoliceStation } from '../types';
import { humanizeLabel } from '../lib/format';
import { PageHeader, LoadingSpinner, EmptyState, DemoBadge } from '../components/ui';

const REPORT_TYPES = [
  { id: 'daily', label: 'Daily Operational Report' },
  { id: 'weekly', label: 'Weekly Summary Report' },
  { id: 'monthly', label: 'Monthly Consolidated Report' },
  { id: 'custom', label: 'Custom Date Range Report' },
  { id: 'checkpost', label: 'Check Post-Wise Report' },
  { id: 'station', label: 'Police Station-Wise Report' },
  { id: 'vehicle', label: 'Vehicle-Wise Report' },
  { id: 'violation', label: 'Violation-Wise Report' },
  { id: 'historical', label: 'Historical Check Post Records' },
];

export const ReportsAnalyticsPage: React.FC = () => {
  const { hasPerm } = useAuth();
  const [type, setType] = useState('daily');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [cpId, setCpId] = useState('');
  const [stationId, setStationId] = useState('');
  const [reg, setReg] = useState('');

  const [checkPosts, setCheckPosts] = useState<CheckPost[]>([]);
  const [stations, setStations] = useState<PoliceStation[]>([]);
  const [report, setReport] = useState<any | null>(null);
  const [comparison, setComparison] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      apiFetch<{ check_posts: CheckPost[] }>('/api/check-posts'),
      apiFetch<{ stations: PoliceStation[] }>('/api/check-posts/stations'),
      apiFetch('/api/ai/checkpost-comparison'),
    ]).then(([cpRes, stRes, cmp]) => {
      setCheckPosts(cpRes.check_posts);
      setStations(stRes.stations);
      setComparison(cmp);
    });
  }, []);

  const buildQuery = () => {
    const qs = new URLSearchParams({ type });
    if (dateFrom) qs.set('date_from', dateFrom);
    if (dateTo) qs.set('date_to', dateTo);
    if (cpId) qs.set('check_post_id', cpId);
    if (stationId) qs.set('station_id', stationId);
    if (reg.trim()) qs.set('reg', reg.trim());
    return qs.toString();
  };

  const generate = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/reports/generate?${buildQuery()}`);
      setReport(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    generate();
  }, [type]);

  const exportJson = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ecpms-${type}-report.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
        <strong>Report data notice:</strong> This report can include seeded and simulated records. Verify source labels before operational use.
      </div>

      <PageHeader
        title="Reports & Analytics"
        subtitle="Generate operational, date-range, check post-wise, station-wise, vehicle-wise, and violation-wise reports."
        badge={<DemoBadge text="Live DB + Sample Records" />}
        actions={
          <div className="no-print flex flex-wrap gap-2">
            {hasPerm('reports:export') && (
              <>
                <a href={buildAuthFileUrl(`/api/reports/generate?${buildQuery()}&export=csv`)} className="btn-primary">
                  <Download className="h-4 w-4" />
                  Export CSV
                </a>
                <button onClick={exportJson} className="btn-secondary">
                  <Download className="h-4 w-4" />
                  JSON
                </button>
              </>
            )}
            <button onClick={() => window.print()} className="btn-secondary">
              <Printer className="h-4 w-4" />
              Print
            </button>
          </div>
        }
      />

      {/* Filters */}
      <div className="card no-print mb-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label className="label">Report Type</label>
            <select value={type} onChange={(e) => setType(e.target.value)} className="input">
              {REPORT_TYPES.map((rt) => <option key={rt.id} value={rt.id}>{rt.label}</option>)}
            </select>
          </div>
          <div>
            <label className="label">From Date</label>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="input" />
          </div>
          <div>
            <label className="label">To Date</label>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="input" />
          </div>
          <div>
            <label className="label">Check Post</label>
            <select value={cpId} onChange={(e) => setCpId(e.target.value)} className="input">
              <option value="">All Check Posts</option>
              {checkPosts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="flex items-end">
            <button onClick={generate} className="btn-primary w-full">
              <BarChart3 className="h-4 w-4" />
              Generate
            </button>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <select value={stationId} onChange={(e) => setStationId(e.target.value)} className="input">
            <option value="">Filter by Police Station (All)</option>
            {stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input value={reg} onChange={(e) => setReg(e.target.value.toUpperCase())} placeholder="Filter by Vehicle Reg No (e.g. KA-14)" className="input font-mono uppercase" />
        </div>
      </div>

      {/* Performance Comparison Visual */}
      {comparison && (
        <div className="card mb-5 p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Check Post Activity Comparison</h3>
              <p className="text-xs text-slate-500">District average: {comparison.average_inspections} inspections/post</p>
            </div>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={comparison.check_posts}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="code" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="total_inspections" name="Total Inspections" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
                <Bar dataKey="verified_inspections" name="Verified" fill="#059669" radius={[4, 4, 0, 0]} />
                <Bar dataKey="pending_verifications" name="Pending Verification" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Report Data Table */}
      <div className="card overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              {REPORT_TYPES.find((r) => r.id === type)?.label} ({report?.total_rows || 0} rows)
            </h3>
            <span className="text-xs text-slate-500">{report?.notice}</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Period: {report?.date_from || 'Beginning'} → {report?.date_to || 'Latest'} · Verified, pending verification, and synchronized counts reflect the centralized verification workflow.
          </p>
        </div>
        {loading ? (
          <LoadingSpinner />
        ) : !report?.rows?.length ? (
          <EmptyState title="No records match the selected report filters" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  {report.columns.map((col: string) => (
                    <th key={col} className="th">{humanizeLabel(col)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row: any, idx: number) => (
                  <tr key={idx} className="hover:bg-slate-50">
                    {report.columns.map((col: string) => (
                      <td key={col} className="td text-xs whitespace-nowrap">
                        {row[col] === null || row[col] === undefined || row[col] === '' ? '—' : String(row[col])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
