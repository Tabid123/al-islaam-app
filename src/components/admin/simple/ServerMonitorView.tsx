import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Activity, Database, RefreshCw, Server, TriangleAlert, Zap } from 'lucide-react';

// Server Monitor: Supabase egress / Edge Functions / DB, refreshed by
// polling the server-monitor edge function every 30s (Supabase has no
// streaming usage API; egress meters are hourly buckets, DB stats are
// near real-time).
export function ServerMonitorView({ isSo }: { isSo: boolean }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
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
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)} GB`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)} MB`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)} KB`;
    return `${v} B`;
  };

  const db = data?.database;
  const mgmt = data?.management;
  const card = 'rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 shadow-sm';

  if (loading) return <div className="py-16 text-center text-slate-400">…</div>;

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-bold">
          <Server className="h-5 w-5 text-emerald-600" />
          {isSo ? 'Server Monitor — dhaqdhaqaaqa Supabase' : 'Server Monitor — Supabase activity'}
        </div>
        <button onClick={load} className="flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1.5 text-sm text-white">
          <RefreshCw className="h-4 w-4" /> {isSo ? 'Cusbooneysii' : 'Refresh'}
        </button>
      </div>
      <p className="text-xs text-slate-500">
        {isSo
          ? '30 second kasta si toos ah ayuu u cusboonaadaa. DB stats waa kuwo dhab ah (real-time); egress waa saacad-saacad (hourly).'
          : 'Auto-refreshes every 30s. DB stats are near real-time; egress is hourly buckets.'}
        {data?.fetched_at && <> · {new Date(data.fetched_at).toLocaleTimeString()}</>}
      </p>
      {error && (
        <div className="flex gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          <TriangleAlert className="h-4 w-4 shrink-0" /> {error}
        </div>
      )}

      {mgmt?.token_required && (
        <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
          {isSo
            ? 'Egress + Edge Functions invocations waxay u baahan yihiin Supabase Management token (sbp_…) oo secret ahaan loogu daro edge function-ka: SUPABASE_MANAGEMENT_TOKEN + SUPABASE_ORG_SLUG. DB stats-ka hoose waa shaqeynayaan token la\'aan.'
            : 'Egress + Edge Function invocations need a Supabase Management token (sbp_…) set as edge-function secrets: SUPABASE_MANAGEMENT_TOKEN + SUPABASE_ORG_SLUG. DB stats below work without it.'}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className={card}>
          <Database className="mb-1 h-5 w-5 text-emerald-600" />
          <div className="text-xl font-bold">{fmtBytes(db?.database_size_bytes)}</div>
          <div className="text-xs text-slate-500">Database size</div>
        </div>
        <div className={card}>
          <Activity className="mb-1 h-5 w-5 text-blue-600" />
          <div className="text-xl font-bold">
            {db?.connections_active ?? '—'} / {db?.connections_total ?? '—'}
          </div>
          <div className="text-xs text-slate-500">
            Connections active/total (max {db?.max_connections ?? '—'})
          </div>
        </div>
        <div className={card}>
          <Zap className="mb-1 h-5 w-5 text-amber-600" />
          <div className="text-xl font-bold">{db?.cache_hit_ratio ?? '—'}%</div>
          <div className="text-xs text-slate-500">Cache hit ratio</div>
        </div>
        <div className={card}>
          <Server className="mb-1 h-5 w-5 text-violet-600" />
          <div className="text-xl font-bold">
            {mgmt?.token_required ? '—' : fmtBytes(mgmt?.egress?.summary?.total ?? mgmt?.egress?.total)}
          </div>
          <div className="text-xs text-slate-500">Egress (30 maalmood)</div>
        </div>
      </div>

      {Array.isArray(mgmt?.function_stats) && mgmt.function_stats.length > 0 && (
        <div className={card}>
          <div className="mb-2 font-bold">Edge Functions</div>
          <div className="space-y-1 text-sm">
            {mgmt.function_stats.map((f: any) => (
              <div key={f.slug} className="flex items-center justify-between border-b border-slate-100 py-1 dark:border-slate-800">
                <span className="font-mono text-xs">{f.slug}</span>
                <span className="text-xs text-slate-500">
                  {f.status} · v{f.version}
                  {f.error ? ` · ${f.error}` : ''}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {isSo
              ? 'Invocations/errors faahfaahintoodu waxay ku jirtaa stats-ka function walba (combined-stats, 1 maalin).'
              : 'Per-function invocations/errors are in each function\'s combined stats (1 day).'}
          </p>
        </div>
      )}

      {Array.isArray(db?.top_tables) && (
        <div className={card}>
          <div className="mb-2 font-bold">{isSo ? 'Miisaska ugu waaweyn' : 'Largest tables'}</div>
          <div className="space-y-1 text-sm">
            {db.top_tables.map((t: any) => (
              <div key={t.name} className="flex items-center justify-between border-b border-slate-100 py-1 dark:border-slate-800">
                <span className="font-mono text-xs">{t.name}</span>
                <span className="text-xs text-slate-500">
                  {fmtBytes(t.size_bytes)} · ~{Number(t.rows_estimate).toLocaleString()} rows
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
