import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Award, Calendar, Download, Info, Star, Trophy } from 'lucide-react';
import toast from 'react-hot-toast';
import { adminApi } from '@/lib/api';
import { buildCsvSection, downloadCsv } from '@/lib/csv';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/authStore';

type Component = 'volume' | 'speed' | 'quality' | 'rating' | 'maintenance' | 'support';

interface PerfRow {
  user_id: number;
  username: string;
  labs: string[];
  faults_resolved: number;
  critical_resolved: number;
  severity_points: number;
  avg_resolution_hours: number | null;
  repeat_faults: number;
  requests_fulfilled: number;
  ratings_count: number;
  avg_rating: number | null;
  complaints: number;
  checks_done: number;
  checks_missed: number;
  eligible: boolean;
  components: Record<Component, number | null> | null;
  score: number | null;
  rank: number | null;
  award: 'Gold' | 'Silver' | 'Bronze' | null;
}
interface PerfData {
  start: string;
  end: string;
  ranked_count: number;
  method: { weights: Record<Component, number>; min_resolved_to_rank: number; repeat_window_days: number; neutral_rating: number };
  staff: PerfRow[];
}

const COMPONENT_LABEL: Record<Component, string> = {
  volume: 'Faults resolved (by severity)',
  speed: 'Resolution speed',
  quality: 'Fixes that held',
  rating: 'Lab Incharge rating',
  maintenance: 'Maintenance on time',
  support: 'Requests fulfilled',
};

const AWARD_STYLE: Record<NonNullable<PerfRow['award']>, string> = {
  Gold: 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-800',
  Silver: 'bg-slate-100 text-slate-700 ring-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600',
  Bronze: 'bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-800',
};

function fmtHours(h: number | null) {
  if (h == null) return '—';
  return h < 24 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} d`;
}

function AwardChip({ award }: { award: PerfRow['award'] }) {
  if (!award) return null;
  return (
    <span className={cn('inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ring-1', AWARD_STYLE[award])}>
      <Award className="w-3 h-3" />{award}
    </span>
  );
}

function ScoreBar({ value }: { value: number | null }) {
  if (value == null) return <span className="text-slate-400">—</span>;
  return (
    <div className="flex items-center gap-2 min-w-[110px]">
      <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div className="h-full rounded-full bg-blue-500" style={{ width: `${Math.max(value, 2)}%` }} />
      </div>
      <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200 w-9 text-right">{value.toFixed(0)}</span>
    </div>
  );
}

function RatingCell({ row }: { row: PerfRow }) {
  if (row.avg_rating == null) return <span className="text-slate-400">—</span>;
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={`${row.ratings_count} rating${row.ratings_count === 1 ? '' : 's'}`}>
      <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />{row.avg_rating.toFixed(1)}
      <span className="text-[11px] text-slate-400">({row.ratings_count})</span>
    </span>
  );
}

function MethodNote({ method }: { method: PerfData['method'] }) {
  const w = method.weights;
  return (
    <p className="flex gap-2 text-xs text-slate-500 dark:text-slate-400 mt-3">
      <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
      <span>
        Score out of 100: faults resolved weighted by risk ({w.volume}%), average time to resolve ({w.speed}%),
        fixes that held, meaning no complaint and no new fault of the same type on that machine within {method.repeat_window_days} days ({w.quality}%),
        Lab Incharge ratings of the fixes ({w.rating}%; unrated counts as {method.neutral_rating}/5),
        scheduled maintenance checks done in their period ({w.maintenance}%),
        and resource requests fulfilled ({w.support}%). A part with nothing to measure is left out and the rest are rescaled.
        An assistant needs at least {method.min_resolved_to_rank} resolved faults in the range to be ranked.
      </span>
    </p>
  );
}

/**
 * Lab Assistant performance and incentives.
 * Admin: ranked leaderboard of every assistant, with awards and CSV export.
 * Lab Assistant: their own score, rank and breakdown.
 */
export default function PerformanceSection() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'Administrator';

  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const monthStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1)).toISOString().slice(0, 10);
  const [start, setStart] = useState(monthStart);
  const [end, setEnd] = useState(today);

  const { data, isLoading, isError } = useQuery<PerfData>({
    queryKey: ['staff-performance', start, end],
    queryFn: () => adminApi.staffPerformance({ start, end }).then((r) => r.data as PerfData),
  });

  const exportCsv = () => {
    if (!data?.staff.length) return toast.error('No assistants to export.');
    downloadCsv(
      [
        `Lab Assistant Performance ${data.start} to ${data.end}`,
        buildCsvSection('', ['Rank', 'Award', 'Assistant', 'Labs', 'Faults Resolved', 'Critical (risk 4-5)', 'Severity Points',
          'Avg Resolution (h)', 'Repeat Faults', 'Complaints', 'Avg Rating', 'Ratings', 'Checks Done', 'Checks Missed', 'Requests Fulfilled', 'Score'],
        data.staff.map((r) => [r.rank ?? 'Not ranked', r.award ?? '', r.username, r.labs.join('; '), r.faults_resolved,
          r.critical_resolved, r.severity_points, r.avg_resolution_hours ?? '', r.repeat_faults, r.complaints, r.avg_rating ?? '', r.ratings_count, r.checks_done, r.checks_missed, r.requests_fulfilled, r.score ?? ''])),
      ],
      `nexusgrid_staff_performance_${data.start}_${data.end}.csv`,
    );
    toast.success('Performance CSV downloaded.');
  };

  const me = !isAdmin ? data?.staff[0] : undefined;

  return (
    <div className="space-y-5">
      <div className="card p-4">
        <div className="flex items-center gap-2 mb-3">
          <Calendar className="w-4 h-4 text-slate-400" />
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Performance period (by date resolved)</span>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label text-xs">From</label>
            <input type="date" className="input text-xs py-1.5" value={start} max={end} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div>
            <label className="label text-xs">To</label>
            <input type="date" className="input text-xs py-1.5" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>
      </div>

      {isLoading && <div className="card h-48 animate-pulse" />}
      {isError && <div className="card p-6 text-sm text-red-600 dark:text-red-400">Could not load performance data.</div>}

      {data && isAdmin && (
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between gap-2 flex-wrap px-5 pt-5 pb-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/50">
                <Trophy className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">Lab Assistant leaderboard</h3>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  {data.ranked_count} ranked · top three earn Gold, Silver and Bronze for this period
                </p>
              </div>
            </div>
            <button type="button" className="btn-secondary text-xs" onClick={exportCsv}>
              <Download className="w-3.5 h-3.5" /> CSV
            </button>
          </div>
          <div className="px-5 pb-5">
            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider bg-slate-50 dark:bg-slate-800/80">
                    <th className="py-3 px-4">Rank</th>
                    <th className="py-3 px-4">Assistant</th>
                    <th className="py-3 px-4 text-right">Resolved</th>
                    <th className="py-3 px-4 text-right">Avg time</th>
                    <th className="py-3 px-4 text-right">Repeat / complaints</th>
                    <th className="py-3 px-4">Rating</th>
                    <th className="py-3 px-4 text-right">Checks done / missed</th>
                    <th className="py-3 px-4 text-right">Requests</th>
                    <th className="py-3 px-4">Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.staff.map((r) => (
                    <tr key={r.user_id} className={cn('hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors', !r.eligible && 'text-slate-400')}>
                      <td className="py-2.5 px-4">
                        {r.rank ? (
                          <div className="flex items-center gap-2">
                            <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200">#{r.rank}</span>
                            <AwardChip award={r.award} />
                          </div>
                        ) : <span className="text-xs">Not ranked</span>}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className={cn('font-medium', r.eligible && 'text-slate-800 dark:text-slate-200')}>{r.username}</div>
                        <div className="text-[11px] text-slate-400">{r.labs.length ? r.labs.join(', ') : 'No lab assigned'}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        <div>{r.faults_resolved}</div>
                        {r.critical_resolved > 0 && <div className="text-[11px] text-slate-400 whitespace-nowrap">{r.critical_resolved} high/critical</div>}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">{fmtHours(r.avg_resolution_hours)}</td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        <span className={cn(r.repeat_faults > 0 && 'text-amber-600 dark:text-amber-400')}>{r.repeat_faults}</span>
                        <span className="text-slate-300 dark:text-slate-600"> / </span>
                        <span className={cn(r.complaints > 0 && 'text-red-600 dark:text-red-400 font-medium')}>{r.complaints}</span>
                      </td>
                      <td className="py-2.5 px-4"><RatingCell row={r} /></td>
                      <td className="py-2.5 px-4 text-right tabular-nums">
                        {r.checks_done + r.checks_missed === 0 ? <span className="text-slate-400">—</span> : (
                          <>{r.checks_done}<span className="text-slate-300 dark:text-slate-600"> / </span>
                            <span className={cn(r.checks_missed > 0 && 'text-red-600 dark:text-red-400 font-medium')}>{r.checks_missed}</span></>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums">{r.requests_fulfilled}</td>
                      <td className="py-2.5 px-4"><ScoreBar value={r.score} /></td>
                    </tr>
                  ))}
                  {!data.staff.length && (
                    <tr><td colSpan={9} className="py-8 text-center text-slate-400">No Lab Assistant accounts yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <MethodNote method={data.method} />
          </div>
        </div>
      )}

      {data && !isAdmin && me && (
        <div className="card p-5">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">My performance</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {me.rank ? `Rank ${me.rank} of ${data.ranked_count} assistants` : `Resolve at least ${data.method.min_resolved_to_rank} faults in this period to be ranked`}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <AwardChip award={me.award} />
              <div className="text-right">
                <div className="text-3xl font-bold tabular-nums text-slate-800 dark:text-slate-100">{me.score != null ? me.score.toFixed(0) : '—'}</div>
                <div className="text-[11px] text-slate-400">score / 100</div>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-5">
            {[
              ['Resolved', `${me.faults_resolved}`],
              ['Avg time to resolve', fmtHours(me.avg_resolution_hours)],
              ['Repeat faults / complaints', `${me.repeat_faults} / ${me.complaints}`],
              ['Incharge rating', me.avg_rating != null ? `${me.avg_rating.toFixed(1)} / 5 (${me.ratings_count})` : 'Not rated yet'],
              ['Checks done / missed', `${me.checks_done} / ${me.checks_missed}`],
              ['Requests fulfilled', `${me.requests_fulfilled}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3">
                <div className="text-[11px] text-slate-500">{label}</div>
                <div className="text-lg font-semibold tabular-nums text-slate-800 dark:text-slate-200">{value}</div>
              </div>
            ))}
          </div>
          {me.components && (
            <div className="space-y-2.5 mt-5">
              {(Object.keys(COMPONENT_LABEL) as Component[]).map((k) => (
                <div key={k} className="grid grid-cols-[180px_1fr] items-center gap-3 text-xs">
                  <span className="text-slate-500">{COMPONENT_LABEL[k]}</span>
                  {me.components![k] == null
                    ? <span className="text-slate-400">Not counted this period</span>
                    : <ScoreBar value={me.components![k]} />}
                </div>
              ))}
            </div>
          )}
          <MethodNote method={data.method} />
        </div>
      )}
    </div>
  );
}
