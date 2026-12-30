import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Layers, Plus, MapPin, RefreshCw, Navigation } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/socket';
import { CheckPost, GisOverlays } from '../types';
import { ShivamoggaMap } from '../components/ShivamoggaMap';
import { PageHeader, Badge, DemoBadge, LoadingSpinner, AdvisoryBanner } from '../components/ui';

export const GisMapPage: React.FC = () => {
  const navigate = useNavigate();
  const [checkPosts, setCheckPosts] = useState<CheckPost[]>([]);
  const [overlays, setOverlays] = useState<GisOverlays | null>(null);
  const [violations, setViolations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [search, setSearch] = useState('');
  const [showBoundary, setShowBoundary] = useState(true);
  const [showRoutes, setShowRoutes] = useState(true);
  const [showViolations, setShowViolations] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [officerLocations, setOfficerLocations] = useState<any[]>([]);
  const [gps, setGps] = useState<{ status: 'idle' | 'tracking' | 'error'; message: string; latitude?: number; longitude?: number }>({ status: 'idle', message: '' });
  const { hasPerm, hasRole, user } = useAuth();

  const load = async () => {
    setLoading(true);
    try {
      const [cpRes, ovRes, vRes] = await Promise.all([
        apiFetch<{ check_posts: CheckPost[] }>('/api/check-posts?scope=map'),
        apiFetch<GisOverlays>('/api/check-posts/gis-overlays'),
        apiFetch('/api/violations').catch(() => ({ violations: [] })),
      ]);
      setCheckPosts(cpRes.check_posts);
      setOverlays(ovRes);
      setViolations(vRes.violations || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    const loadLocations = async () => {
      try {
        const res = await apiFetch<{ locations: any[] }>('/api/monitoring/locations');
        setOfficerLocations(res.locations || []);
      } catch {
        setOfficerLocations([]);
      }
    };
    loadLocations();

    const socket = getSocket();
    if (!socket) return;
    const onLocation = (location: any) => {
      setOfficerLocations((previous) => {
        const next = previous.filter((item) => item.officer_id !== location.officer_id);
        return [location, ...next];
      });
    };
    socket.on('officer:location', onLocation);
    return () => {
      socket.off('officer:location', onLocation);
    };
  }, []);

  useEffect(() => {
    if (!hasRole('CHECKPOST_OFFICER') || !navigator.geolocation) {
      if (!navigator.geolocation) setGps({ status: 'error', message: 'GPS location is not supported by this device.' });
      return;
    }

    setGps({ status: 'tracking', message: 'Starting live GPS tracking...' });
    const watchId = navigator.geolocation.watchPosition(
      async (position) => {
        const latitude = position.coords.latitude;
        const longitude = position.coords.longitude;
        setGps({
          status: 'tracking',
          message: 'Live location shared with command.',
          latitude,
          longitude,
        });
        try {
          await apiFetch('/api/monitoring/location', {
            method: 'POST',
            body: JSON.stringify({
              latitude,
              longitude,
              accuracy_meters: position.coords.accuracy,
              check_post_id: user?.assignedCheckPostIds?.[0] || null,
            }),
          });
        } catch (err: any) {
          setGps({ status: 'error', message: err.message || 'Could not share live location.' });
        }
      },
      (error) => {
        const message = error.code === 1
          ? 'Location permission denied. Allow GPS access to share arrival status.'
          : 'Unable to obtain your current location.';
        setGps({ status: 'error', message });
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [hasRole, user]);

  const filtered = checkPosts.filter((cp) => {
    if (statusFilter && cp.operational_status !== statusFilter) return false;
    if (categoryFilter && cp.category !== categoryFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        cp.name.toLowerCase().includes(q) ||
        cp.code.toLowerCase().includes(q) ||
        cp.taluk.toLowerCase().includes(q) ||
        cp.jurisdiction?.toLowerCase().includes(q) ||
        cp.location_desc.toLowerCase().includes(q)
      );
    }
    return true;
  });

  if (loading) return <LoadingSpinner label="Loading Shivamogga GIS layers..." />;

  return (
    <div>
      <PageHeader
        title={hasRole('CHECKPOST_OFFICER') ? 'My Assigned Check Post Map' : 'GIS Check Post Map View'}
        subtitle={hasRole('CHECKPOST_OFFICER') ? 'View only your allocated check-post location and live coordinates.' : 'Interactive spatial view of election check posts, key connecting corridors, and reported incidents.'}
        badge={<DemoBadge text="Sample Coordinates" />}
        actions={
          <>
            <button onClick={load} className="btn-secondary">
              <RefreshCw className="h-4 w-4" />
              Reload
            </button>
            {hasPerm('checkposts:manage') && (
              <button onClick={() => navigate('/check-posts?new=1')} className="btn-primary">
                <Plus className="h-4 w-4" />
                Register Check Post
              </button>
            )}
          </>
        }
      />

      <AdvisoryBanner text="All check post coordinates, district boundary polygon, and highway corridor overlays shown in this prototype are clearly labelled sample/approximate demonstration locations until verified official Shivamogga District Police GIS data is loaded." />

      {hasRole('CHECKPOST_OFFICER') && (
        <div className={`card mb-4 flex flex-wrap items-center justify-between gap-3 p-4 ${gps.status === 'error' ? 'border-rose-200 bg-rose-50' : gps.status === 'tracking' ? 'border-emerald-200 bg-emerald-50' : ''}`}>
          <div className="flex items-center gap-3">
            <Navigation className={`h-5 w-5 ${gps.status === 'tracking' ? 'text-emerald-700' : gps.status === 'error' ? 'text-rose-700' : 'text-slate-500'}`} />
            <div>
              <p className="text-sm font-bold text-slate-900">Your live GPS location</p>
              <p className="text-xs text-slate-600">{gps.message || 'Waiting for GPS...'}</p>
            </div>
          </div>
          {gps.latitude != null && gps.longitude != null && (
            <div className="rounded-lg bg-white px-3 py-2 font-mono text-xs font-semibold text-slate-700 ring-1 ring-slate-200">
              {gps.latitude.toFixed(6)}, {gps.longitude.toFixed(6)}
            </div>
          )}
        </div>
      )}

      {/* Controls Bar */}
      <div className="card mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12 items-center">
          <div className="relative md:col-span-4">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search check post, code, taluk, jurisdiction..."
              className="input pl-9"
            />
          </div>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input md:col-span-2">
            <option value="">All Statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="BUSY">Busy</option>
            <option value="FREE">Free</option>
            <option value="INACTIVE">Inactive</option>
            <option value="LOW_STAFF">Low Staff</option>
            <option value="TEMPORARILY_CLOSED">Temporarily Closed</option>
            <option value="OFFLINE">Offline</option>
          </select>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="input md:col-span-2">
            <option value="">All Categories</option>
            <option value="INTER_DISTRICT_BORDER">Inter-District Border</option>
            <option value="HIGHWAY_MAJOR">Highway Major</option>
            <option value="URBAN_ENTRY">Urban Entry</option>
            <option value="RURAL_CONNECTOR">Rural Connector</option>
            <option value="SENSITIVE_ZONE">Sensitive Zone</option>
          </select>
          <div className="flex flex-wrap items-center gap-3 md:col-span-4 text-xs font-medium text-slate-700">
            {hasRole('ADMIN', 'SENIOR_OFFICER') && (
              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'ACTIVE' ? '' : 'ACTIVE')}
                className={`rounded-md border px-2 py-1 ${statusFilter === 'ACTIVE' ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-white text-slate-700'}`}
              >
                Active Posts
              </button>
            )}
            <Layers className="h-4 w-4 text-slate-400" />
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showBoundary} onChange={(e) => setShowBoundary(e.target.checked)} className="rounded text-blue-700" />
              Boundary
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showRoutes} onChange={(e) => setShowRoutes(e.target.checked)} className="rounded text-blue-700" />
              Roads & Corridors
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={showViolations} onChange={(e) => setShowViolations(e.target.checked)} className="rounded text-rose-600" />
              Violations ({violations.length})
            </label>
          </div>
        </div>
      </div>

      {/* Map + Side Directory */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <ShivamoggaMap
            checkPosts={filtered}
            overlays={overlays}
            violations={violations}
            showBoundary={showBoundary}
            showRoutes={showRoutes}
            showViolations={showViolations}
            selectedId={selectedId}
            heightClass="h-[580px]"
            onSelectCheckPost={(cp) => setSelectedId(cp.id)}
            officerLocations={officerLocations}
          />
          <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-emerald-600" /> Active</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-amber-600" /> Busy</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-green-500" /> Free</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-slate-400" /> Inactive</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-blue-600" /> Low Staff</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-slate-500" /> Closed / Offline</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-rose-600" /> Reported Violation / Incident</span>
          </div>
        </div>

        <div className="card flex flex-col lg:col-span-4 max-h-[615px] overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3">
            <p className="text-sm font-bold text-slate-900">Check Posts ({filtered.length})</p>
            <p className="text-xs text-slate-500">Click any post to zoom and inspect live statistics</p>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {filtered.map((cp) => (
              <button
                key={cp.id}
                onClick={() => setSelectedId(cp.id)}
                className={`w-full px-4 py-3 text-left transition hover:bg-slate-50 ${
                  selectedId === cp.id ? 'bg-blue-50/70 border-l-4 border-l-blue-700' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-slate-900">{cp.name}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                      <MapPin className="h-3 w-3" /> {cp.taluk} · {cp.code}
                    </p>
                    <p className="mt-1 text-[10px] font-medium text-slate-600">Jurisdiction: {cp.jurisdiction || 'Not specified'}</p>
                  </div>
                  <Badge status={cp.operational_status} />
                </div>
                <div className="mt-2 flex items-center gap-3 text-[11px] text-slate-600">
                  <span><strong className="text-blue-700">{cp.total_inspections}</strong> insp</span>
                  <span><strong className="text-emerald-700">{cp.verified_inspections ?? cp.completed_inspections}</strong> verified</span>
                  <span><strong className="text-amber-700">{cp.pending_verifications ?? cp.pending_inspections}</strong> pending</span>
                  <span><strong className="text-rose-600">{cp.reported_violations}</strong> violations</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
