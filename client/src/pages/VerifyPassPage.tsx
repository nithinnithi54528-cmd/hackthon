import React, { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ShieldCheck, ShieldAlert, Printer, ArrowLeft, Loader2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';

export const VerifyPassPage: React.FC = () => {
  const { code } = useParams<{ code: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || searchParams.get('sig') || '';
  const [state, setState] = useState<
    | { phase: 'loading' }
    | { phase: 'valid' | 'revoked'; pass: any }
    | { phase: 'invalid'; message: string }
  >({ phase: 'loading' });

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!code || !token) {
        setState({ phase: 'invalid', message: 'QR pass link is missing its verification code or signature.' });
        return;
      }
      setState({ phase: 'loading' });
      try {
        const res = await apiFetch(`/api/documents/public/passes/${encodeURIComponent(code)}?token=${encodeURIComponent(token)}`);
        if (cancelled) return;
        setState({ phase: res.valid ? 'valid' : 'revoked', pass: res.pass });
      } catch (err: any) {
        if (cancelled) return;
        setState({ phase: 'invalid', message: err?.message || 'QR pass could not be verified.' });
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [code, token]);

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-start justify-between gap-4 border-b border-slate-100 py-2.5 text-sm last:border-b-0">
      <span className="text-slate-500">{label}</span>
      <span className="text-right font-semibold text-slate-900">{value}</span>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-10">
      <div className="mx-auto max-w-xl">
        <div className="mb-5 text-center">
          <p className="text-xs font-bold uppercase tracking-widest text-blue-800">Shivamogga District Police</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">Identity Verification Pass</h1>
          <p className="mt-1 text-xs text-slate-500">Centralized Check Post Verification · ECPMS</p>
        </div>

        <div className="card overflow-hidden p-0">
          {state.phase === 'loading' && (
            <div className="flex flex-col items-center justify-center gap-3 p-12 text-slate-500">
              <Loader2 className="h-7 w-7 animate-spin text-blue-700" />
              <p className="text-sm font-medium">Verifying signed QR pass...</p>
            </div>
          )}

          {state.phase === 'invalid' && (
            <div className="p-8 text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-rose-100">
                <ShieldAlert className="h-9 w-9 text-rose-700" />
              </div>
              <h2 className="mt-4 text-lg font-bold text-rose-800">Pass Not Verified</h2>
              <p className="mt-2 text-sm text-slate-600">{state.message}</p>
              <p className="mt-3 text-xs text-slate-400">The pass code or signature is invalid or has been tampered with.</p>
            </div>
          )}

          {(state.phase === 'valid' || state.phase === 'revoked') && (
            <div>
              <div className={`flex items-center gap-3 border-b px-6 py-5 ${state.phase === 'valid' ? 'border-emerald-200 bg-emerald-50' : 'border-rose-200 bg-rose-50'}`}>
                <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${state.phase === 'valid' ? 'bg-emerald-100' : 'bg-rose-100'}`}>
                  {state.phase === 'valid' ? <ShieldCheck className="h-7 w-7 text-emerald-700" /> : <ShieldAlert className="h-7 w-7 text-rose-700" />}
                </div>
                <div>
                  <h2 className={`text-base font-bold ${state.phase === 'valid' ? 'text-emerald-900' : 'text-rose-900'}`}>
                    {state.phase === 'valid' ? 'Signature Valid · Verified Aadhaar Match Pass' : 'Pass Revoked / Not Active'}
                  </h2>
                  <p className={`text-xs ${state.phase === 'valid' ? 'text-emerald-800' : 'text-rose-800'}`}>
                    {state.phase === 'valid'
                      ? 'Aadhaar holder name and number matched the person record at manual verification.'
                      : 'This pass is no longer active. Contact the issuing check post for clarification.'}
                  </p>
                </div>
              </div>

              <div className="px-6 py-4">
                {row('Pass Code', <span className="font-mono">{state.pass.pass_code}</span>)}
                {row('Person Name', state.pass.person_name)}
                {row('Aadhaar (Masked)', <span className="font-mono">{state.pass.aadhaar_masked}</span>)}
                {row(
                  'Aadhaar Match',
                  state.pass.match_status === 'MATCHED' ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                      <ShieldCheck className="h-3.5 w-3.5" /> NAME + NUMBER MATCHED
                    </span>
                  ) : (
                    <span className="text-rose-700">{state.pass.match_status}</span>
                  )
                )}
                {row('Pass Status', state.pass.status)}
                {row('Verified By', `${state.pass.verified_by_name || '—'}${state.pass.verified_by_badge ? ` (${state.pass.verified_by_badge})` : ''}`)}
                {row('Check Post', state.pass.check_post_name || '—')}
                {row('Inspection', <span className="font-mono">{state.pass.inspection_ref || '—'}</span>)}
                {row('Vehicle', state.pass.registration_number || '—')}
                {row('Issued At', state.pass.issued_at ? formatDateTime(state.pass.issued_at) : '—')}
              </div>

              <div className="border-t border-slate-100 bg-slate-50 px-6 py-3 text-[11px] text-slate-500">
                Minimal masked details only. Manual verification prototype — no external UIDAI API is connected. Raw Aadhaar is never exposed on this page.
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between">
          <Link to="/login" className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-800 hover:underline">
            <ArrowLeft className="h-3.5 w-3.5" /> ECPMS Officer Login
          </Link>
          {state.phase !== 'loading' && state.phase !== 'invalid' && (
            <button type="button" onClick={() => window.print()} className="btn-secondary text-xs">
              <Printer className="h-4 w-4" /> Print Result
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
