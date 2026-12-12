/** A tiny dependency-free line chart for telemetry history (no charting library). */
export default function Sparkline({ values, max = 100, height = 64, label, unit = '%', className = 'stroke-brand-500' }: {
  values: (number | null)[];
  max?: number;
  height?: number;
  label: string;
  unit?: string;
  className?: string;
}) {
  const pts = values.map((v, i) => ({ i, v })).filter((p): p is { i: number; v: number } => p.v != null);
  const width = 300;
  const last = pts.length ? pts[pts.length - 1].v : null;
  const peak = pts.length ? Math.max(...pts.map((p) => p.v)) : null;
  const x = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * width : width / 2);
  const y = (v: number) => height - (Math.min(v, max) / max) * (height - 4) - 2;
  const d = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  return (
    <figure className="space-y-1">
      <figcaption className="flex items-baseline justify-between text-xs text-slate-500">
        <span>{label}</span>
        <span className="tabular-nums">
          now <strong className="text-slate-800 dark:text-slate-100">{last == null ? '—' : `${last.toFixed(0)}${unit}`}</strong>
          {peak != null && <> · peak {peak.toFixed(0)}{unit}</>}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="w-full rounded-md bg-slate-50 dark:bg-slate-800/60" style={{ height }} role="img" aria-label={`${label} history`}>
        <line x1={0} x2={width} y1={y(max * 0.85)} y2={y(max * 0.85)} className="stroke-red-300/50 dark:stroke-red-500/30" strokeDasharray="4 4" strokeWidth={1} />
        {d && <path d={d} fill="none" className={className} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
      </svg>
    </figure>
  );
}
