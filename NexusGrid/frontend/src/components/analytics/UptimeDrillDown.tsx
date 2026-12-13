import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { ChevronLeft, ChevronRight, FileDown, Loader2 } from 'lucide-react';
import { layoutApi } from '../../lib/apiClient';
import { cn } from '../../lib/utils';
import type { PdfReportOptions } from '../../lib/pdfReport';
import type { AnalyticsMonthlyResponse, AnalyticsDailyResponse, AnalyticsIntradayResponse } from '../../types';

interface Props {
  itemId: number;
  hostname: string;
}

type View = 'day' | 'month' | 'year';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BAR = '#6366f1';          // indigo-500: the one series colour
const BAR_FADED = '#c7d2fe';    // indigo-200: days in the future / not selected
const AXIS = { fill: '#64748b', fontSize: 12 };

const pad = (n: number) => String(n).padStart(2, '0');
const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDate = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

function formatHrs(val: number) {
  const hrs = Math.floor(val);
  const mins = Math.round((val - hrs) * 60);
  if (hrs === 0 && mins === 0) return '0m';
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins}m`;
}

const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function Spinner() {
  return <div className="flex justify-center items-center h-[320px]"><Loader2 className="w-7 h-7 animate-spin text-indigo-500" /></div>;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2.5 min-w-0">
      <p className="text-[11px] uppercase tracking-wide text-slate-500">{label}</p>
      <p className="text-lg font-semibold text-slate-800 dark:text-slate-100 tabular-nums truncate">{value}</p>
      {hint && <p className="text-xs text-slate-500 truncate">{hint}</p>}
    </div>
  );
}

function ChartTip({ active, payload, title, lines }: {
  active?: boolean; payload?: { payload: Record<string, unknown> }[];
  title: (p: Record<string, unknown>) => string; lines: (p: Record<string, unknown>) => string[];
}) {
  if (!active || !payload?.length || payload[0].payload.future) return null;
  const p = payload[0].payload;
  return (
    <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg px-3 py-2 text-xs">
      <p className="font-semibold text-slate-800 dark:text-slate-100">{title(p)}</p>
      {lines(p).map((l) => <p key={l} className="text-slate-600 dark:text-slate-400">{l}</p>)}
    </div>
  );
}

export function UptimeDrillDown({ itemId, hostname }: Props) {
  const now = new Date();
  const today = isoDate(now);
  const [view, setView] = useState<View>('month');
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [date, setDate] = useState(today);
  const enabled = Number.isFinite(itemId);

  const monthQ = useQuery<AnalyticsDailyResponse>({
    queryKey: ['analytics-daily', itemId, year, month],
    queryFn: () => layoutApi.getAnalyticsDaily(itemId, year, month).then((r) => r.data as AnalyticsDailyResponse),
    enabled: enabled && view === 'month',
  });
  const yearQ = useQuery<AnalyticsMonthlyResponse>({
    queryKey: ['analytics-monthly', itemId, year],
    queryFn: () => layoutApi.getAnalyticsMonthly(itemId, year).then((r) => r.data as AnalyticsMonthlyResponse),
    enabled: enabled && view === 'year',
  });
  const dayQ = useQuery<AnalyticsIntradayResponse>({
    queryKey: ['analytics-intraday', itemId, date],
    queryFn: () => layoutApi.getAnalyticsIntraday(itemId, date).then((r) => r.data as AnalyticsIntradayResponse),
    enabled: enabled && view === 'day',
  });

  // ── Navigation ────────────────────────────────────────────────────────────
  const thisMonth = now.getFullYear() * 12 + now.getMonth();
  const atEnd = view === 'year' ? year >= now.getFullYear()
    : view === 'month' ? year * 12 + month - 1 >= thisMonth
      : date >= today;

  const step = (dir: -1 | 1) => {
    if (view === 'year') setYear((y) => y + dir);
    else if (view === 'month') {
      const d = new Date(year, month - 1 + dir, 1);
      setYear(d.getFullYear()); setMonth(d.getMonth() + 1);
    } else {
      const d = parseDate(date); d.setDate(d.getDate() + dir);
      setDate(isoDate(d));
    }
  };
  const jumpToNow = () => { setYear(now.getFullYear()); setMonth(now.getMonth() + 1); setDate(today); };
  const openMonth = (m: number) => { setMonth(m); setView('month'); };
  const openDay = (d: string) => { setDate(d); setView('day'); };
  const switchView = (v: View) => {
    // Keep the views in step: a day picked inside the shown month, or the month of the shown day.
    if (v === 'day' && view !== 'day') {
      const shown = monthQ.data?.days ?? [];
      const dateHasData = shown.some((d) => d.date === date && d.active);
      if (!date.startsWith(`${year}-${pad(month)}`) || (shown.length && !dateHasData)) {
        const lastOn = [...(monthQ.data?.days ?? [])].reverse().find((d) => d.active && d.date <= today);
        setDate(lastOn?.date ?? (year * 12 + month - 1 === thisMonth ? today : `${year}-${pad(month)}-01`));
      }
    }
    if (view === 'day' && v !== 'day') { const d = parseDate(date); setYear(d.getFullYear()); setMonth(d.getMonth() + 1); }
    setView(v);
  };

  const periodLabel = view === 'year' ? String(year)
    : view === 'month' ? `${MONTHS_LONG[month - 1]} ${year}`
      : parseDate(date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  const nowLabel = view === 'year' ? 'This year' : view === 'month' ? 'This month' : 'Today';
  const isNow = view === 'year' ? year === now.getFullYear() : view === 'month' ? year * 12 + month - 1 === thisMonth : date === today;

  // ── Month view data ───────────────────────────────────────────────────────
  const days = (monthQ.data?.days ?? []).map((d) => ({ ...d, future: d.date > today }));
  const activeDays = days.filter((d) => d.active);
  const monthTotal = activeDays.reduce((s, d) => s + d.total_hours, 0);
  const monthAvg = activeDays.length ? monthTotal / activeDays.length : 0;
  const bestDay = activeDays.reduce<(typeof days)[number] | null>((b, d) => (!b || d.total_hours > b.total_hours ? d : b), null);

  // ── Year view data ────────────────────────────────────────────────────────
  const months = (yearQ.data?.months ?? []).map((m) => ({
    ...m, short: MONTHS_SHORT[m.month - 1], future: year * 12 + m.month - 1 > thisMonth,
  }));
  const yearActive = months.reduce((s, m) => s + m.active_days, 0);
  const yearTotal = months.reduce((s, m) => s + m.total_hours, 0);
  const bestMonth = months.reduce<(typeof months)[number] | null>((b, m) => (m.active_days && (!b || m.avg_daily_hours > b.avg_daily_hours) ? m : b), null);

  // ── Day view data ─────────────────────────────────────────────────────────
  const blocks = dayQ.data?.timeline ?? [];
  const dayStart = parseDate(date).getTime();
  const dayMs = 864e5;
  const dayOnline = blocks.reduce((s, b) => s + (b.end - b.start), 0) / 3600;

  const handleExportPdf = () => {
    const opts: PdfReportOptions = {
      title: 'Uptime Report',
      subtitle: `System: ${hostname}`,
      meta: [`Period: ${periodLabel}`],
      fileName: `uptime-${hostname}-${view === 'day' ? date : view === 'month' ? `${year}-${pad(month)}` : year}.pdf`,
      tables: [],
    };
    if (view === 'year') {
      opts.tables.push({
        title: `Monthly uptime, ${year}`,
        columns: [
          { header: 'Month', key: 'month' },
          { header: 'Days on', key: 'days', align: 'right' },
          { header: 'Avg per day on', key: 'avg', align: 'right' },
          { header: 'Total', key: 'total', align: 'right' },
        ],
        rows: months.map((m) => ({ month: MONTHS_LONG[m.month - 1], days: m.active_days, avg: formatHrs(m.avg_daily_hours), total: formatHrs(m.total_hours) })),
      });
    } else if (view === 'month') {
      opts.tables.push({
        title: `Daily uptime, ${MONTHS_LONG[month - 1]} ${year}`,
        columns: [
          { header: 'Date', key: 'date' },
          { header: 'Uptime', key: 'hours', align: 'right' },
          { header: 'Boot sessions', key: 'boots', align: 'right' },
        ],
        rows: days.filter((d) => !d.future).map((d) => ({ date: d.date, hours: d.active ? formatHrs(d.total_hours) : 'No data', boots: d.boot_sessions })),
      });
    } else {
      opts.tables.push({
        title: `Sessions on ${date}`,
        columns: [
          { header: 'From', key: 'start' },
          { header: 'To', key: 'end' },
          { header: 'Duration', key: 'duration', align: 'right' },
          { header: 'Booted at', key: 'boot' },
        ],
        rows: blocks.map((b) => ({
          start: clock(b.start), end: clock(b.end), duration: formatHrs((b.end - b.start) / 3600),
          boot: new Date(b.boot_time * 1000).toLocaleString(),
        })),
      });
    }
    void import('../../lib/pdfReport').then((m) => m.generatePdfReport(opts));
  };

  return (
    <div className="space-y-4">
      {/* Controls: one row above the chart */}
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-1">
          <button className="btn-ghost !p-1.5" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft className="w-4 h-4" /></button>
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 min-w-[10rem] text-center tabular-nums">{periodLabel}</p>
          <button className="btn-ghost !p-1.5 disabled:opacity-30" onClick={() => step(1)} disabled={atEnd} aria-label="Next"><ChevronRight className="w-4 h-4" /></button>
          {!isNow && <button className="btn-ghost !py-1 !px-2 text-xs" onClick={jumpToNow}>{nowLabel}</button>}
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 text-xs font-medium" role="tablist" aria-label="Range">
            {(['day', 'month', 'year'] as View[]).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => switchView(v)}
                className={cn('px-3 py-1 rounded-md capitalize transition-colors',
                  view === v ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800')}>
                {v}
              </button>
            ))}
          </div>
          <button className="btn-secondary !py-1 !px-2 text-xs" onClick={handleExportPdf}><FileDown className="w-3.5 h-3.5" /> PDF</button>
        </div>
      </div>

      {/* MONTH: one bar per day */}
      {view === 'month' && (monthQ.isLoading ? <Spinner /> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Stat label="Avg per day on" value={formatHrs(monthAvg)} />
            <Stat label="Total uptime" value={formatHrs(monthTotal)} />
            <Stat label="Days on" value={`${activeDays.length}`} hint={`of ${days.filter((d) => !d.future).length} so far`} />
            <Stat label="Longest day" value={bestDay ? formatHrs(bestDay.total_hours) : '–'}
              hint={bestDay ? parseDate(bestDay.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : undefined} />
          </div>
          {activeDays.length === 0 ? (
            <p className="h-[280px] flex items-center justify-center text-sm text-slate-500">No uptime recorded in {MONTHS_LONG[month - 1]} {year}.</p>
          ) : (
            <div>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={days} margin={{ top: 8, right: 64, left: -12, bottom: 0 }} barCategoryGap={2}>
                  <CartesianGrid vertical={false} stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} tick={AXIS} interval={0}
                    tickFormatter={(d: number) => (d === 1 || d % 5 === 0 ? String(d) : '')} />
                  <YAxis domain={[0, 24]} ticks={[0, 6, 12, 18, 24]} tickFormatter={(v: number) => `${v}h`} tickLine={false} axisLine={false} tick={AXIS} />
                  <Tooltip cursor={{ fill: 'rgba(99,102,241,0.08)' }} content={(
                    <ChartTip
                      title={(p) => parseDate(p.date as string).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
                      lines={(p) => (!p.active ? ['No data'] : [
                        `${formatHrs(p.total_hours as number)} on`, `${p.boot_sessions} boot session${p.boot_sessions === 1 ? '' : 's'}`, 'Click for the day timeline'])}
                    />
                  )} />
                  {monthAvg > 0 && (
                    <ReferenceLine y={monthAvg} stroke="#64748b" strokeDasharray="4 4"
                      label={{ value: `avg ${formatHrs(monthAvg)}`, position: 'right', fill: '#64748b', fontSize: 11 }} />
                  )}
                  <Bar dataKey="total_hours" radius={[4, 4, 0, 0]} maxBarSize={22} cursor="pointer"
                    onClick={(d: { date?: string; active?: boolean }) => d.active && d.date && openDay(d.date)}>
                    {days.map((d) => <Cell key={d.day} fill={d.date === today ? '#4338ca' : BAR} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <p className="text-xs text-slate-500 text-center">Hours on per day · click a bar to see that day</p>
            </div>
          )}
        </>
      ))}

      {/* YEAR: one bar per month */}
      {view === 'year' && (yearQ.isLoading ? <Spinner /> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Stat label="Avg per day on" value={formatHrs(yearActive ? yearTotal / yearActive : 0)} />
            <Stat label="Total uptime" value={formatHrs(yearTotal)} />
            <Stat label="Days on" value={`${yearActive}`} />
            <Stat label="Busiest month" value={bestMonth ? MONTHS_LONG[bestMonth.month - 1] : '–'}
              hint={bestMonth ? `${formatHrs(bestMonth.avg_daily_hours)} a day` : undefined} />
          </div>
          {yearActive === 0 ? (
            <p className="h-[280px] flex items-center justify-center text-sm text-slate-500">No uptime recorded in {year}.</p>
          ) : (
            <div>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={months} margin={{ top: 8, right: 8, left: -12, bottom: 0 }} barCategoryGap="22%">
                  <CartesianGrid vertical={false} stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis dataKey="short" tickLine={false} axisLine={false} tick={AXIS} interval={0} />
                  <YAxis tickFormatter={(v: number) => `${v}h`} tickLine={false} axisLine={false} tick={AXIS} allowDecimals={false} />
                  <Tooltip cursor={{ fill: 'rgba(99,102,241,0.08)' }} content={(
                    <ChartTip
                      title={(p) => `${MONTHS_LONG[(p.month as number) - 1]} ${year}`}
                      lines={(p) => (!p.active_days ? ['No data'] : [
                        `${formatHrs(p.avg_daily_hours as number)} a day on average`, `on ${p.active_days} days · ${formatHrs(p.total_hours as number)} total`, 'Click for that month'])}
                    />
                  )} />
                  <Bar dataKey="avg_daily_hours" radius={[4, 4, 0, 0]} maxBarSize={44} cursor="pointer"
                    onClick={(m: { month?: number; active_days?: number }) => m.active_days && m.month && openMonth(m.month)}>
                    {months.map((m) => <Cell key={m.month} fill={m.future ? BAR_FADED : BAR} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              <p className="text-xs text-slate-500 text-center">Average hours on per day, by month · click a bar to open that month</p>
            </div>
          )}
        </>
      ))}

      {/* DAY: 24-hour timeline */}
      {view === 'day' && (dayQ.isLoading ? <Spinner /> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <Stat label="Time on" value={formatHrs(dayOnline)} />
            <Stat label="Sessions" value={String(blocks.length)} hint="boot to last report" />
            <Stat label="First on" value={blocks.length ? clock(blocks[0].start) : '–'} />
            <Stat label="Last seen" value={blocks.length ? clock(Math.max(...blocks.map((b) => b.end))) : '–'} />
          </div>
          {blocks.length === 0 ? (
            <p className="h-[160px] flex items-center justify-center text-sm text-slate-500">This machine did not report on this day.</p>
          ) : (
            <div className="pt-2">
              <div className="relative h-5 text-[11px] text-slate-500">
                {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((hr) => (
                  <span key={hr} className={cn('absolute -translate-x-1/2', hr === 0 && 'translate-x-0', hr === 24 && '-translate-x-full')}
                    style={{ left: `${(hr / 24) * 100}%` }}>
                    {hr % 24 === 0 ? '12a' : hr === 12 ? '12p' : hr > 12 ? `${hr - 12}p` : `${hr}a`}
                  </span>
                ))}
              </div>
              <div className="relative h-12 rounded-md bg-slate-100 dark:bg-slate-800">
                {[3, 6, 9, 12, 15, 18, 21].map((hr) => (
                  <div key={hr} className="absolute inset-y-0 border-l border-slate-200 dark:border-slate-700" style={{ left: `${(hr / 24) * 100}%` }} />
                ))}
                {blocks.map((b) => {
                  const left = Math.max(0, ((b.start * 1000 - dayStart) / dayMs) * 100);
                  const width = Math.max(0.3, Math.min(100 - left, (((b.end - b.start) * 1000) / dayMs) * 100));
                  return (
                    <div key={`${b.start}-${b.end}`} className="group absolute inset-y-1 rounded-[3px] bg-indigo-500 hover:bg-indigo-600"
                      style={{ left: `${left}%`, width: `${width}%` }}>
                      <div className="hidden group-hover:block absolute bottom-full mb-2 left-1/2 -translate-x-1/2 z-20 whitespace-nowrap rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg px-3 py-2 text-xs">
                        <p className="font-semibold text-slate-800 dark:text-slate-100">{clock(b.start)} – {clock(b.end)}</p>
                        <p className="text-slate-600 dark:text-slate-400">{formatHrs((b.end - b.start) / 3600)} · booted {new Date(b.boot_time * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-4 text-xs text-slate-500 mt-2">
                <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-indigo-500" /> On and reporting</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-600" /> Off / no data</span>
              </div>
              <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
                {blocks.map((b) => (
                  <div key={`row-${b.start}`} className="flex items-center justify-between py-1.5 text-sm">
                    <span className="text-slate-700 dark:text-slate-300 tabular-nums">{clock(b.start)} – {clock(b.end)}</span>
                    <span className="text-slate-500 tabular-nums">{formatHrs((b.end - b.start) / 3600)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      ))}
    </div>
  );
}
