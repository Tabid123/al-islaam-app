import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { CheckCircle2, ChevronDown, RefreshCw, TriangleAlert } from 'lucide-react';

// Dhaqdhaqaaqa Server-ka: hal eegmo oo fudud. Kaarka weyn wuxuu
// sheegayaa Fiican ama Digniin, 4 tiro oo waaweyn, faahfaahintu waa
// qarsoon tahay ilaa la taabto. 30 ilbiriqsi kasta waa cusboonaadaa.
export function ServerMonitorView(_props: { isSo: boolean }) {
  const isSo = true; // Boggan mar walba Af-Soomaali fudud
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);

  const load = useCallback(async () => {
    const { data: res, error: err } = await supabase.functions.invoke('server-monitor');
    if (err) setError(err.message);
    else { setData(res); setError(''); }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    timer.current = window.setInterval(load, 30_000);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [load]);

  const fmtBytes = (n: number | null | undefined) => {
    if (n == null || isNaN(Number(n))) return '—';
    const v = Number(n);
    if (v >= 1e9) return `${(v / 1e9).toFixed(1)} GB`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(0)} MB`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(0)} KB`;
    return `${v} B`;
  };

  const rawDb = data?.database ?? data?.db ?? data?.stats?.database ?? data?.stats?.db;
  const db = Array.isArray(rawDb) ? rawDb[0] : rawDb;
  const mgmt = data?.management ?? data?.mgmt ?? {};
  const dbSize = db?.database_size_bytes ?? db?.database_size ?? db?.size_bytes ?? db?.db_size_bytes;
  const connActive = db?.connections_active ?? db?.active_connections ?? db?.connections?.active;
  const connTotal = db?.connections_total ?? db?.total_connections ?? db?.connections?.total;
  const connMax = db?.max_connections ?? db?.connections?.max ?? db?.connections_max;
  const cacheHit = db?.cache_hit_ratio ?? db?.cache_hit_pct ?? db?.cache_hit_percent;

  // Digniin haddii: khalad jiro, xiriirradu buuxaan (80%+), ama
  // xawaaruhu hooseeyo (<90%).
  const connPct = connMax ? (Number(connTotal || 0) / Number(connMax)) * 100 : 0;
  const warnings: string[] = [];
  if (error) warnings.push(isSo ? 'Server-ka lama gaari karo' : 'Cannot reach the server');
  if (!error && (!db || db.error)) warnings.push(isSo ? 'Xogta kaydka lama helin' : 'Database stats unavailable');
  if (connPct >= 80) warnings.push(isSo ? 'Xiriirrada furan waa buuxaan' : 'Connections are nearly full');
  if (cacheHit != null && Number(cacheHit) < 90) warnings.push(isSo ? 'Xawaaraha kaydku waa hooseeyaa' : 'Cache speed is low');
  const ok = warnings.length === 0;

  if (loading) return <div className="py-16 text-center text-slate-400">…</div>;

  const big = [
    { value: fmtBytes(dbSize), label: isSo ? 'Kaydka xogta' : 'Stored data' },
    { value: mgmt?.token_required ? '—' : fmtBytes(mgmt?.egress?.summary?.total ?? mgmt?.egress?.total ?? mgmt?.egress_bytes ?? mgmt?.egress?.bytes), label: isSo ? 'Xogta baxday · 30 maalmood' : 'Data out · 30 days' },
    { value: `${connActive ?? '—'}`, label: isSo ? 'Xiriir furan hadda' : 'Open connections' },
    { value: cacheHit != null ? `${cacheHit}%` : '—', label: isSo ? 'Xawaaraha' : 'Speed' },
  ];

  return (
    <div className="mx-auto max-w-xl space-y-4 p-4">
      <div className="flex items-center justify-between">
        <div className="text-lg font-bold">{isSo ? 'Dhaqdhaqaaqa Server-ka' : 'Server Monitor'}</div>
        <button onClick={load} className="flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1.5 text-sm text-white">
          <RefreshCw className="h-4 w-4" /> {isSo ? 'Cusbooneysii' : 'Refresh'}
        </button>
      </div>

      {/* Kaarka weyn: Fiican ama Digniin */}
      <div className={`rounded-3xl p-6 text-center text-white ${ok ? 'bg-emerald-600' : 'bg-amber-500'}`}>
        {ok
          ? <CheckCircle2 className="mx-auto mb-2 h-14 w-14" />
          : <TriangleAlert className="mx-auto mb-2 h-14 w-14" />}
        <div className="text-3xl font-extrabold">{ok ? (isSo ? 'Fiican ✓' : 'Good ✓') : (isSo ? 'Digniin' : 'Warning')}</div>
        <div className="mt-1 text-sm opacity-90">
          {ok
            ? (isSo ? 'Server-ku si fiican ayuu u shaqeynayaa' : 'The server is working well')
            : warnings.join(' · ')}
        </div>
        {data?.fetched_at && (
          <div className="mt-2 text-xs opacity-75">
            {isSo ? 'Cusboonaaday' : 'Updated'} {new Date(data.fetched_at).toLocaleTimeString()}
          </div>
        )}
      </div>

      {mgmt?.token_required && (
        <div className="rounded-2xl bg-amber-50 p-3 text-center text-sm text-amber-800">
          {isSo
            ? 'Xogta baxday si loo arko, furaha Supabase waa in secret ahaan loogu daraa.'
            : 'To see data out, add the Supabase token as a secret.'}
        </div>
      )}

      {/* 4 tiro oo waaweyn kaliya */}
      <div className="grid grid-cols-2 gap-3">
        {big.map((b) => (
          <div key={b.label} className="rounded-3xl border border-slate-200 bg-white p-5 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="text-3xl font-extrabold">{b.value}</div>
            <div className="mt-1 text-sm text-slate-500">{b.label}</div>
          </div>
        ))}
      </div>

      {/* Faahfaahin: qarsoon ilaa la taabto */}
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-center gap-1 rounded-2xl border border-slate-200 bg-white py-3 font-semibold shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        {isSo ? 'Faahfaahin' : 'Details'}
        <ChevronDown className={`h-5 w-5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="space-y-4 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-sm text-slate-500">
            {isSo
              ? `Xiriirrada: ${connActive ?? '—'} furan, ${connTotal ?? '—'} guud, ugu badnaan ${connMax ?? '—'}. Haddii ay buuxaan app-ku wuu gaabiyaa. Xawaare 90% kor waa fiican yahay. Xogta baxday waa tan lacagta Supabase kordhisa.`
              : `Connections: ${connActive ?? '—'} active, ${connTotal ?? '—'} total, max ${connMax ?? '—'}.`}
          </div>

          {Array.isArray(mgmt?.function_stats) && mgmt.function_stats.length > 0 && (
            <div>
              <div className="mb-1 font-bold">{isSo ? 'Shaqooyinka server-ka' : 'Edge Functions'}</div>
              <p className="mb-2 text-xs text-slate-500">{isSo ? 'Lacag bixinta, dalab dirista iwm. Mid walba waa inuu shaqeynayaa.' : 'Payments, delivery, etc.'}</p>
              {mgmt.function_stats.map((f: any) => (
                <div key={f.slug} className="flex justify-between border-b border-slate-100 py-1 text-sm dark:border-slate-800">
                  <span className="font-mono text-xs">{f.slug}</span>
                  <span className="text-xs text-slate-500">{f.status} · v{f.version}{f.error ? ` · ${f.error}` : ''}</span>
                </div>
              ))}
            </div>
          )}

          {Array.isArray(db?.top_tables) && (
            <div>
              <div className="mb-1 font-bold">{isSo ? 'Qaybaha xogta ugu waaweyn' : 'Largest tables'}</div>
              {db.top_tables.map((t: any) => (
                <div key={t.name} className="flex justify-between border-b border-slate-100 py-1 text-sm dark:border-slate-800">
                  <span className="font-mono text-xs">{t.name}</span>
                  <span className="text-xs text-slate-500">{fmtBytes(t.size_bytes)} · ~{Number(t.rows_estimate).toLocaleString()} {isSo ? 'diiwaan' : 'rows'}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
