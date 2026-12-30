import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Shield, Lock, UserCheck, Eye, EyeOff, ArrowRight, Info, Radio, MapPin, CheckCircle2, LoaderCircle, KeyRound } from 'lucide-react';
import { Modal } from '../components/ui';
import { useAuth } from '../lib/auth';
import { apiFetch } from '../lib/api';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  const [resetForm, setResetForm] = useState({ username: '', email: '', badge_number: '', reason: '' });

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetMessage('');
    setResetSubmitting(true);
    try {
      const res = await apiFetch('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify(resetForm),
      });
      setResetMessage(res.message);
    } catch (err: any) {
      setResetMessage(err.message || 'Unable to submit password reset request.');
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(username.trim(), password);
      navigate('/dashboard');
    } catch (err: any) {
      setError(err.message || 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-navy-950">
      {/* Left Command Branding Panel */}
      <div className="relative hidden lg:flex lg:w-1/2 flex-col justify-between overflow-hidden bg-gradient-to-br from-navy-900 via-navy-950 to-blue-950 p-12 text-white">
        <div
          className="pointer-events-none absolute inset-0 opacity-10"
          style={{
            backgroundImage:
              'radial-gradient(circle at 20% 25%, #3b82f6 0%, transparent 45%), radial-gradient(circle at 80% 75%, #1d4ed8 0%, transparent 45%)',
          }}
        />
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-600 shadow-lg shadow-blue-600/30">
            <Shield className="h-7 w-7 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Shivamogga District Police</h1>
          </div>
        </div>

        <div className="relative z-10 max-w-lg">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-200">
              <Radio className="h-3 w-3 animate-pulse" /> Command Network Online
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-400/30 bg-blue-500/10 px-3 py-1 text-xs font-semibold text-blue-200">
              <MapPin className="h-3 w-3" /> Shivamogga District
            </span>
          </div>
          <h2 className="mt-5 text-4xl font-extrabold leading-tight tracking-tight">
            GIS-Enabled Election Check Post Management System
          </h2>
          <p className="mt-4 text-sm leading-relaxed text-slate-300">
            Real-time district-wide visibility across election check posts, digital vehicle inspection logs,
            manual document verification, cash &amp; goods monitoring, protected evidence custody, and
            supervisory incident workflows.
          </p>

          <div className="mt-8 grid grid-cols-3 gap-3 border-t border-white/10 pt-6">
            {[
              ['Centralized', 'District database'],
              ['Real-Time', 'Status & alerts'],
              ['Protected', 'Evidence custody'],
            ].map(([title, detail]) => (
              <div key={title} className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-3">
                <CheckCircle2 className="mb-2 h-4 w-4 text-blue-300" />
                <p className="text-xs font-bold text-white">{title}</p>
                <p className="mt-0.5 text-[10px] text-slate-400">{detail}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-2 text-xs text-slate-400">
          <Info className="h-4 w-4 shrink-0 text-blue-400" />
          <span>Prototype uses clearly labelled sample Shivamogga District data and coordinates.</span>
        </div>
      </div>

      {/* Right Login Form */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-slate-50 p-6 sm:p-10">
        <div
          className="pointer-events-none absolute inset-0 opacity-70"
          style={{
            backgroundImage:
              'linear-gradient(rgba(148,163,184,0.12) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,0.12) 1px, transparent 1px), radial-gradient(circle at 82% 10%, rgba(59,130,246,0.12), transparent 24%), radial-gradient(circle at 12% 88%, rgba(16,185,129,0.08), transparent 20%)',
            backgroundSize: '32px 32px, 32px 32px, auto, auto',
          }}
        />
        <div className="pointer-events-none absolute left-[8%] top-[11%] h-36 w-36 rounded-full border border-blue-200/70" />
        <div className="pointer-events-none absolute left-[8%] top-[11%] h-36 w-36 rounded-full border border-dashed border-blue-300/60 animate-[spin_24s_linear_infinite]" />
        <div className="pointer-events-none absolute right-[7%] bottom-[12%] h-24 w-24 rounded-full border border-emerald-200/70" />
        <div className="pointer-events-none absolute right-[10%] bottom-[15%] h-2.5 w-2.5 rounded-full bg-emerald-500 shadow-[0_0_0_6px_rgba(16,185,129,0.10)] animate-pulse" />
        <div className="relative w-full max-w-md">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-navy-900 text-white">
              <Shield className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">ECPMS Shivamogga</p>
              <p className="text-xs text-slate-500">District Police Command</p>
            </div>
          </div>

          <div className="card p-7 shadow-xl shadow-slate-900/5 ring-1 ring-slate-200/70">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">Authorized Sign In</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Sign in with your department credentials to access the command platform.
                </p>
              </div>
              <div className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200">
                <Shield className="h-4 w-4" />
              </div>
            </div>

            {error && (
              <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 animate-pulse">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="label">Username or Email</label>
                <div className="relative">
                  <UserCheck className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. sp.shivamogga"
                    className="input pl-9"
                    autoComplete="username"
                  />
                </div>
              </div>

              <div>
                <label className="label">Password</label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    required
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="input pl-9 pr-10"
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="flex justify-end">
                <button type="button" onClick={() => { setResetForm((f) => ({ ...f, username })); setResetOpen(true); }} className="text-xs font-semibold text-blue-700 hover:text-blue-800 hover:underline">
                  Forgot password?
                </button>
              </div>

              <button type="submit" disabled={submitting || !username.trim() || !password} className="btn-primary w-full py-3 text-base">
                {submitting ? (
                  <><LoaderCircle className="h-4 w-4 animate-spin" /> Authenticating...</>
                ) : (
                  <>Sign In to Command Portal <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" /></>
                )}
              </button>
            </form>

          </div>

          <div className="mt-4 flex items-center justify-between rounded-lg border border-slate-200/80 bg-white/75 px-3 py-2 text-[11px] text-slate-500 shadow-sm backdrop-blur-sm">
            <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Secure session</span>
            <span>JWT · Revocable · Encrypted</span>
          </div>
        </div>
      </div>

      <Modal open={resetOpen} onClose={() => setResetOpen(false)} title="Request Password Reset" subtitle="Your identity is reviewed by an Administrator. Password reset requests are audited.">
        <form onSubmit={handleResetRequest} className="space-y-4">
          <div>
            <label className="label">Username *</label>
            <input required value={resetForm.username} onChange={(e) => setResetForm({ ...resetForm, username: e.target.value })} className="input" />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Registered Email</label>
              <input type="email" value={resetForm.email} onChange={(e) => setResetForm({ ...resetForm, email: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Badge Number</label>
              <input value={resetForm.badge_number} onChange={(e) => setResetForm({ ...resetForm, badge_number: e.target.value })} className="input" />
            </div>
          </div>
          <div>
            <label className="label">Reason *</label>
            <textarea required minLength={5} rows={3} value={resetForm.reason} onChange={(e) => setResetForm({ ...resetForm, reason: e.target.value })} placeholder="Brief reason for the reset request" className="input" />
          </div>
          {resetMessage && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">{resetMessage}</div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setResetOpen(false)} className="btn-secondary">Close</button>
            <button type="submit" disabled={resetSubmitting} className="btn-primary">
              {resetSubmitting ? 'Submitting...' : 'Submit Reset Request'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
