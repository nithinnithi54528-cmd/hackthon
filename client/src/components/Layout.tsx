import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  MapPin,
  ShieldCheck,
  Car,
  Users,
  FileCheck2,
  Banknote,
  AlertTriangle,
  ClipboardList,
  FolderLock,
  Radio,
  Bell,
  BarChart3,
  RefreshCw,
  Settings,
  Search,
  LogOut,
  Menu,
  X,
  ChevronRight,
  Shield,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { apiFetch } from '../lib/api';
import { getSocket } from '../lib/socket';
import { NotificationItem } from '../types';
import { Badge, DemoBadge } from './ui';
import { useToast } from './ui/Toast';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/gis-map', label: 'GIS Map', icon: MapPin },
  { to: '/check-posts', label: 'Check Posts', icon: ShieldCheck },
  { to: '/inspections', label: 'Vehicle Inspections', icon: Car },
  { to: '/persons', label: 'Driver & Passengers', icon: Users },
  { to: '/documents', label: 'Document Verification', icon: FileCheck2 },
  { to: '/cash-goods', label: 'Cash & Goods', icon: Banknote },
  { to: '/violations', label: 'Violations', icon: AlertTriangle },
  { to: '/incidents', label: 'Incidents', icon: ClipboardList },
  { to: '/evidence', label: 'Evidence', icon: FolderLock },
  { to: '/live-monitoring', label: 'Live Monitoring', icon: Radio },
  { to: '/alerts', label: 'Alerts', icon: Bell },
  { to: '/sync', label: 'Data Synchronization', icon: RefreshCw },
  { to: '/reports', label: 'Reports & Analytics', icon: BarChart3 },
  { to: '/admin', label: 'Administration', icon: Settings },
];

export const Layout: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<any | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const fetchNotifs = async () => {
    try {
      const data = await apiFetch<{ notifications: NotificationItem[]; unread_count: number }>('/api/notifications');
      setNotifications(data.notifications.slice(0, 8));
      setUnreadCount(data.unread_count);
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    fetchNotifs();
    const socket = getSocket();
    if (!socket) return;
    const onNotif = (item: NotificationItem) => {
      setNotifications((prev) => [item, ...prev].slice(0, 8));
      setUnreadCount((c) => c + 1);
      toast(`${item.title}: ${item.message}`, item.severity === 'CRITICAL' ? 'error' : 'info');
    };
    socket.on('notification:new', onNotif);
    return () => {
      socket.off('notification:new', onNotif);
    };
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const t = setTimeout(async () => {
      if (searchTerm.trim().length < 2) {
        setSearchResults(null);
        return;
      }
      try {
        const res = await apiFetch(`/api/search?q=${encodeURIComponent(searchTerm.trim())}`);
        setSearchResults(res);
        setSearchOpen(true);
      } catch {
        setSearchResults(null);
      }
    }, 280);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-navy-900 text-slate-200">
      <div className="flex items-center gap-3 border-b border-white/10 px-5 py-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-md">
          <Shield className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-bold tracking-tight text-white">ECPMS Shivamogga</p>
          <p className="truncate text-[11px] font-medium text-blue-300">District Police Command</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                isActive
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate flex-1">{label}</span>
            {to === '/alerts' && unreadCount > 0 && (
              <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </NavLink>
        ))}
      </nav>

      <div className="border-t border-white/10 p-4">
        <div className="rounded-lg bg-navy-800/90 p-3">
          <p className="truncate text-xs font-semibold text-white">{user?.full_name}</p>
          <p className="truncate text-[11px] text-blue-300">{user?.role_name}</p>
          {user?.badge_number && (
            <p className="mt-1 text-[10px] font-mono text-slate-400">{user.badge_number}</p>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="no-print hidden lg:block lg:w-64 lg:shrink-0">{sidebarContent}</aside>

      {/* Mobile Sidebar Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-[1200] flex lg:hidden">
          <div className="w-64 shrink-0 shadow-2xl">{sidebarContent}</div>
          <div className="flex-1 bg-navy-950/60" onClick={() => setMobileOpen(false)}>
            <button className="m-3 rounded-lg bg-white/10 p-2 text-white">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header className="no-print z-20 flex h-16 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 shadow-sm sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="hidden sm:block min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-bold text-slate-900">
                  Election Check Post Management System
                </span>
                <DemoBadge text="PS-04 Demo Mode" />
              </div>
              <p className="text-[11px] text-slate-500">Shivamogga District Police, Karnataka</p>
            </div>
          </div>

          {/* Global Search */}
          <div className="relative flex-1 max-w-md hidden md:block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onFocus={() => searchResults && setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
              placeholder="Search vehicle reg, inspection ID, check post, incident..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-9 pr-3 text-sm focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            {searchOpen && searchResults && (
              <div className="absolute left-0 right-0 top-full mt-1.5 max-h-96 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                {!searchResults.check_posts.length &&
                  !searchResults.inspections.length &&
                  !searchResults.incidents.length &&
                  !searchResults.violations.length && (
                    <p className="px-3 py-4 text-center text-xs text-slate-500">No matching records found.</p>
                  )}
                {searchResults.check_posts.length > 0 && (
                  <div className="mb-2">
                    <p className="px-2 py-1 text-[10px] font-bold uppercase text-slate-400">Check Posts</p>
                    {searchResults.check_posts.map((c: any) => (
                      <button
                        key={c.id}
                        onMouseDown={() => navigate('/check-posts')}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs hover:bg-slate-50"
                      >
                        <span className="font-medium text-slate-800">{c.name}</span>
                        <span className="text-slate-400">{c.code}</span>
                      </button>
                    ))}
                  </div>
                )}
                {searchResults.inspections.length > 0 && (
                  <div className="mb-2">
                    <p className="px-2 py-1 text-[10px] font-bold uppercase text-slate-400">Inspections</p>
                    {searchResults.inspections.map((i: any) => (
                      <button
                        key={i.id}
                        onMouseDown={() => navigate(`/inspections?q=${encodeURIComponent(i.reference_no)}`)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs hover:bg-slate-50"
                      >
                        <span className="font-medium text-slate-800">
                          {i.registration_number} · {i.reference_no}
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                      </button>
                    ))}
                  </div>
                )}
                {searchResults.incidents.length > 0 && (
                  <div>
                    <p className="px-2 py-1 text-[10px] font-bold uppercase text-slate-400">Incidents</p>
                    {searchResults.incidents.map((inc: any) => (
                      <button
                        key={inc.id}
                        onMouseDown={() => navigate(`/incidents?q=${encodeURIComponent(inc.incident_code)}`)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs hover:bg-slate-50"
                      >
                        <span className="font-medium text-slate-800">{inc.incident_code} — {inc.title}</span>
                        <Badge status={inc.severity} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="relative">
              <button
                onClick={() => {
                  setNotifOpen((o) => !o);
                  if (!notifOpen) fetchNotifs();
                }}
                className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100"
                title="Notifications"
              >
                <Bell className="h-5 w-5" />
                {unreadCount > 0 && (
                  <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 top-full mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
                    <span className="text-xs font-bold text-slate-800">Command Notifications</span>
                    <button
                      onClick={() => {
                        setNotifOpen(false);
                        navigate('/alerts');
                      }}
                      className="text-xs font-medium text-blue-700 hover:underline"
                    >
                      View all
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <p className="p-4 text-center text-xs text-slate-500">No notifications yet.</p>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          onClick={() => {
                            setNotifOpen(false);
                            navigate('/alerts');
                          }}
                          className={`cursor-pointer px-4 py-3 hover:bg-slate-50 ${!n.is_read ? 'bg-blue-50/40' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate text-xs font-semibold text-slate-900">{n.title}</p>
                            <Badge status={n.severity} />
                          </div>
                          <p className="mt-1 line-clamp-2 text-xs text-slate-600">{n.message}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="hidden sm:flex items-center gap-2 border-l border-slate-200 pl-3">
              <div className="text-right">
                <p className="text-xs font-semibold text-slate-800">{user?.username}</p>
                <span className="inline-block rounded bg-navy-900 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                  {user?.role_code?.replace('_', ' ')}
                </span>
              </div>
            </div>

            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        {/* Scrollable Content */}
        <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-[1440px]">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
};
