export type RoleCode = 'ADMIN' | 'SENIOR_OFFICER' | 'CHECKPOST_OFFICER';

export interface AssignedCheckPost {
  id: number;
  code: string;
  name: string;
  operational_status: string;
  taluk: string;
}

export interface User {
  id: number;
  username: string;
  email: string;
  full_name: string;
  badge_number?: string;
  rank_title?: string;
  role_code: RoleCode;
  role_name: string;
  police_station_id?: number | null;
  police_station_name?: string | null;
  is_demo?: boolean;
  permissions: string[];
  assignedCheckPostIds: number[];
  assignedCheckPosts: AssignedCheckPost[];
}

export interface CheckPost {
  id: number;
  code: string;
  name: string;
  category: string;
  importance_level: string;
  location_desc: string;
  taluk: string;
  jurisdiction: string;
  latitude: number;
  longitude: number;
  police_station_id?: number | null;
  police_station_name?: string | null;
  police_station_code?: string | null;
  operational_status: 'ACTIVE' | 'BUSY' | 'FREE' | 'INACTIVE' | 'LOW_STAFF' | 'TEMPORARILY_CLOSED' | 'OFFLINE';
  shift_timing?: string;
  remarks?: string;
  is_sample_coords: boolean;
  is_demo: boolean;
  total_inspections: number;
  completed_inspections: number;
  pending_inspections: number;
  verified_inspections?: number;
  pending_verifications?: number;
  synchronized_inspections?: number;
  unresolved_violations?: number;
  reported_violations: number;
  active_incidents: number;
  assigned_officers?: Array<{
    assignment_id: number;
    user_id: number;
    assignment_role: string;
    shift: string;
    full_name: string;
    rank_title?: string;
    badge_number?: string;
  }>;
}

export interface PoliceStation {
  id: number;
  code: string;
  name: string;
  taluk: string;
  sub_division?: string;
  jurisdiction?: string;
  contact_number?: string;
  latitude?: number;
  longitude?: number;
  is_demo?: number;
}

export interface NotificationItem {
  id: number;
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  category: string;
  entity_type?: string;
  entity_id?: number;
  is_read: number;
  created_at: string;
}

export interface GisOverlays {
  is_approximate_demo_layer: boolean;
  note: string;
  district_center: [number, number];
  boundary: [number, number][];
  routes: Array<{ name: string; color: string; coords: [number, number][] }>;
}
