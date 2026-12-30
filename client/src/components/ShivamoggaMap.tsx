import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { CheckPost, GisOverlays } from '../types';

interface ViolationPin {
  id: number;
  reference_no?: string;
  incident_code?: string;
  category: string;
  severity: string;
  latitude: number;
  longitude: number;
  check_post_name?: string;
  description?: string;
}

interface OfficerLocationPin {
  officer_id: number;
  officer_name: string;
  rank_title?: string;
  check_post_name?: string;
  check_post_code?: string;
  latitude: number;
  longitude: number;
  accuracy_meters?: number | null;
  arrival_status: 'AWAY' | 'ARRIVED';
  updated_at: string;
}

interface Props {
  checkPosts: CheckPost[];
  overlays?: GisOverlays | null;
  violations?: ViolationPin[];
  showBoundary?: boolean;
  showRoutes?: boolean;
  showViolations?: boolean;
  heightClass?: string;
  selectedId?: number | null;
  pickMode?: boolean;
  onPickCoords?: (lat: number, lng: number) => void;
  onSelectCheckPost?: (cp: CheckPost) => void;
  officerLocations?: OfficerLocationPin[];
}

const STATUS_COLORS: Record<string, string> = {
  ACTIVE: '#059669',
  BUSY: '#d97706',
  FREE: '#22c55e',
  INACTIVE: '#94a3b8',
  LOW_STAFF: '#2563eb',
  TEMPORARILY_CLOSED: '#64748b',
  OFFLINE: '#475569',
};

export const ShivamoggaMap: React.FC<Props> = ({
  checkPosts,
  overlays,
  violations = [],
  showBoundary = true,
  showRoutes = true,
  showViolations = true,
  heightClass = 'h-[520px]',
  selectedId = null,
  pickMode = false,
  onPickCoords,
  onSelectCheckPost,
  officerLocations = [],
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const pickMarkerRef = useRef<L.Marker | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [13.98, 75.38],
      zoom: 10,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors | Sample GIS Demo Layer',
      maxZoom: 18,
    }).addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Coordinate picker mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const handler = (e: L.LeafletMouseEvent) => {
      if (!pickMode || !onPickCoords) return;
      const lat = Number(e.latlng.lat.toFixed(5));
      const lng = Number(e.latlng.lng.toFixed(5));
      if (pickMarkerRef.current) {
        pickMarkerRef.current.setLatLng([lat, lng]);
      } else {
        pickMarkerRef.current = L.marker([lat, lng], {
          icon: L.divIcon({
            className: 'custom-pick-marker',
            html: `<div style="width:18px;height:18px;background:#1d4ed8;border:3px solid white;border-radius:50%;box-shadow:0 2px 8px rgba(0,0,0,0.4);"></div>`,
            iconSize: [18, 18],
            iconAnchor: [9, 9],
          }),
        }).addTo(map);
      }
      onPickCoords(lat, lng);
    };
    map.on('click', handler);
    return () => {
      map.off('click', handler);
    };
  }, [pickMode, onPickCoords]);

  // Draw overlays, markers, and violations
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;
    group.clearLayers();

    if (showBoundary && overlays?.boundary?.length) {
      L.polygon(overlays.boundary, {
        color: '#0b1628',
        weight: 2,
        dashArray: '6, 6',
        fillColor: '#1d4ed8',
        fillOpacity: 0.05,
      })
        .bindTooltip('Shivamogga District (Approximate Boundary Layer)', { sticky: true })
        .addTo(group);
    }

    if (showRoutes && overlays?.routes?.length) {
      for (const route of overlays.routes) {
        L.polyline(route.coords, {
          color: route.color,
          weight: 3.5,
          opacity: 0.75,
        })
          .bindTooltip(route.name, { sticky: true })
          .addTo(group);
      }
    }

    for (const cp of checkPosts) {
      const color = STATUS_COLORS[cp.operational_status] || '#2563eb';
      const isSelected = selectedId === cp.id;
      const officerNames = cp.assigned_officers?.map((o) => o.full_name).join(', ') || 'Unassigned';

      const icon = L.divIcon({
        className: 'custom-cp-marker',
        html: `<div style="
          width:${isSelected ? 34 : 26}px;
          height:${isSelected ? 34 : 26}px;
          background:${color};
          border:3px solid ${isSelected ? '#facc15' : '#ffffff'};
          border-radius:999px;
          box-shadow:0 4px 12px rgba(11,22,40,0.35);
          display:flex;
          align-items:center;
          justify-content:center;
          color:#fff;
          font-size:10px;
          font-weight:800;
        ">CP</div>`,
        iconSize: [isSelected ? 34 : 26, isSelected ? 34 : 26],
        iconAnchor: [isSelected ? 17 : 13, isSelected ? 17 : 13],
      });

      const popupHtml = `
        <div style="min-width:240px;font-size:12px;line-height:1.45;color:#0f172a;">
          <div style="font-weight:700;font-size:13px;color:#0b1628;margin-bottom:2px;">${cp.name}</div>
          <div style="font-size:11px;color:#64748b;margin-bottom:6px;">${cp.code} · ${cp.taluk} · <strong style="color:${color}">${cp.operational_status.replace(/_/g, ' ')}</strong></div>
          <div style="margin-bottom:6px;padding:6px 8px;background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;">
            <div><strong>Location:</strong> ${cp.location_desc}</div>
            <div><strong>Coords:</strong> ${cp.latitude.toFixed(4)}, ${cp.longitude.toFixed(4)} ${cp.is_sample_coords ? '<em>(Sample)</em>' : ''}</div>
            <div><strong>Police Station:</strong> ${cp.police_station_name || 'Not assigned'}</div>
            <div><strong>Jurisdiction:</strong> ${cp.jurisdiction || 'Not specified'}</div>
            <div><strong>Officer(s):</strong> ${officerNames}</div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center;">
            <div style="background:#eff6ff;padding:5px;border-radius:6px;">
              <div style="font-weight:800;color:#1d4ed8;font-size:14px;">${cp.total_inspections}</div>
              <div style="font-size:10px;color:#475569;">Inspected</div>
            </div>
            <div style="background:#fffbeb;padding:5px;border-radius:6px;">
              <div style="font-weight:800;color:#b45309;font-size:14px;">${cp.pending_inspections}</div>
              <div style="font-size:10px;color:#475569;">Pending</div>
            </div>
            <div style="background:#fff1f2;padding:5px;border-radius:6px;">
              <div style="font-weight:800;color:#be123c;font-size:14px;">${cp.reported_violations}</div>
              <div style="font-size:10px;color:#475569;">Violations</div>
            </div>
          </div>
        </div>
      `;

      const marker = L.marker([cp.latitude, cp.longitude], { icon }).bindPopup(popupHtml);
      if (onSelectCheckPost) {
        marker.on('click', () => onSelectCheckPost(cp));
      }
      marker.addTo(group);

      if (isSelected) {
        map.flyTo([cp.latitude, cp.longitude], 12, { duration: 0.6 });
        marker.openPopup();
      }
    }

    for (const location of officerLocations) {
      const arrived = location.arrival_status === 'ARRIVED';
      L.circleMarker([location.latitude, location.longitude], {
        radius: arrived ? 9 : 7,
        color: '#ffffff',
        weight: 2,
        fillColor: arrived ? '#059669' : '#2563eb',
        fillOpacity: 1,
      }).bindPopup(`
        <div style="font-size:12px;min-width:190px;">
          <div style="font-weight:700;color:#0f172a;">${location.officer_name}</div>
          <div style="color:#64748b;">${location.rank_title || 'Police Officer'}</div>
          <div style="margin-top:5px;"><strong>${arrived ? 'ARRIVED' : 'EN ROUTE'}</strong></div>
          <div>${location.check_post_name || 'Assigned check post'} (${location.check_post_code || '-'})</div>
          <div style="color:#64748b;font-size:10px;margin-top:3px;">Updated ${new Date(location.updated_at).toLocaleString()}</div>
        </div>
      `).addTo(group);

      if (location.accuracy_meters) {
        L.circle([location.latitude, location.longitude], {
          radius: location.accuracy_meters,
          color: arrived ? '#059669' : '#2563eb',
          weight: 1,
          fillOpacity: 0.08,
        }).addTo(group);
      }
    }

    if (showViolations && violations.length > 0) {
      for (const v of violations) {
        if (!v.latitude || !v.longitude) continue;
        // Slight visual offset so violation pin stays visible next to check post marker
        L.circleMarker([v.latitude + 0.012, v.longitude + 0.014], {
          radius: v.severity === 'CRITICAL' ? 10 : 7,
          color: '#ffffff',
          weight: 2,
          fillColor: v.severity === 'CRITICAL' ? '#e11d48' : '#f97316',
          fillOpacity: 0.9,
        })
          .bindPopup(
            `<div style="font-size:12px;min-width:180px;">
              <div style="font-weight:700;color:#be123c;">Reported Incident / Violation</div>
              <div><strong>${v.incident_code || v.reference_no || ''}</strong> · ${v.severity}</div>
              <div>${v.category}</div>
              <div style="color:#64748b;font-size:11px;margin-top:3px;">${v.check_post_name || ''}</div>
            </div>`
          )
          .addTo(group);
      }
    }
  }, [checkPosts, overlays, violations, showBoundary, showRoutes, showViolations, selectedId, officerLocations]);

  return (
    <div className={`relative w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100 ${heightClass}`}>
      <div ref={containerRef} className="h-full w-full" />
      {pickMode && (
        <div className="pointer-events-none absolute left-3 top-3 z-[400] rounded-lg bg-navy-900/90 px-3 py-1.5 text-xs font-medium text-white shadow">
          Click anywhere on the map to capture latitude & longitude
        </div>
      )}
    </div>
  );
};
