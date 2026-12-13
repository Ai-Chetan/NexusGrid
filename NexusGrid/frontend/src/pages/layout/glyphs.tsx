/**
 * Top-down floor-plan glyphs for devices: what you would see looking down
 * on the lab. Healthy machines are neutral; the screen / indicator turns red
 * (fault, broken) or amber (pending request) when something needs doing.
 */
import type { DeviceState } from './itemMeta';

interface Palette { desk: string; edge: string; screen: string; led: string | null; chair: string; detail: string }

function palette(state: DeviceState, isDark: boolean): Palette {
  const desk = isDark ? '#1e293b' : '#f8fafc';
  const edge = isDark ? '#475569' : '#cbd5e1';
  const chair = isDark ? '#334155' : '#e2e8f0';
  const detail = isDark ? '#64748b' : '#94a3b8';
  const screen: Record<DeviceState, string> = {
    fault: '#dc2626', broken: '#991b1b', request: '#d97706',
    online: isDark ? '#cbd5e1' : '#334155', on: isDark ? '#94a3b8' : '#64748b',
    off: isDark ? '#475569' : '#cbd5e1', unknown: isDark ? '#334155' : '#e2e8f0',
  };
  const led: Partial<Record<DeviceState, string>> = { online: '#10b981', fault: '#dc2626', broken: '#991b1b', request: '#d97706' };
  return { desk, edge, screen: screen[state], led: led[state] ?? null, chair, detail };
}

function Workstation({ p }: { p: Palette }) {
  return (
    <>
      {/* chair (behind the desk, towards the viewer) */}
      <rect x="38" y="58" width="24" height="16" rx="7" fill={p.chair} stroke={p.edge} />
      <rect x="36" y="54" width="28" height="6" rx="3" fill={p.chair} stroke={p.edge} />
      {/* desk */}
      <rect x="6" y="6" width="88" height="46" rx="4" fill={p.desk} stroke={p.edge} strokeWidth="1.5" />
      {/* monitor seen from above: a thick bar with a stand */}
      <rect x="26" y="11" width="48" height="7" rx="2" fill={p.screen} />
      <rect x="46" y="18" width="8" height="5" rx="1" fill={p.detail} />
      {/* keyboard + mouse */}
      <rect x="30" y="30" width="34" height="10" rx="2" fill="none" stroke={p.detail} strokeWidth="1.2" />
      <line x1="34" y1="35" x2="60" y2="35" stroke={p.detail} strokeWidth="1" strokeDasharray="2 2" />
      <rect x="70" y="31" width="7" height="10" rx="3.5" fill="none" stroke={p.detail} strokeWidth="1.2" />
    </>
  );
}

function Cabinet({ p, slats }: { p: Palette; slats: number }) {
  return (
    <>
      <rect x="22" y="6" width="56" height="64" rx="3" fill={p.desk} stroke={p.edge} strokeWidth="1.5" />
      {Array.from({ length: slats }).map((_, i) => (
        <rect key={i} x="28" y={12 + i * (52 / slats)} width="44" height={52 / slats - 4} rx="1.5" fill="none" stroke={p.detail} strokeWidth="1.1" />
      ))}
      <rect x="28" y="12" width="44" height="5" rx="1.5" fill={p.screen} />
    </>
  );
}

function Switch({ p, antennas }: { p: Palette; antennas: boolean }) {
  return (
    <>
      <rect x="8" y="26" width="84" height="22" rx="3" fill={p.desk} stroke={p.edge} strokeWidth="1.5" />
      {Array.from({ length: 8 }).map((_, i) => (
        <rect key={i} x={14 + i * 9} y="32" width="6" height="6" rx="1" fill={i === 0 ? p.screen : p.detail} />
      ))}
      <rect x="14" y="41" width="70" height="2" rx="1" fill={p.detail} opacity="0.5" />
      {antennas && (
        <>
          <line x1="22" y1="26" x2="16" y2="10" stroke={p.detail} strokeWidth="2" strokeLinecap="round" />
          <line x1="78" y1="26" x2="84" y2="10" stroke={p.detail} strokeWidth="2" strokeLinecap="round" />
        </>
      )}
    </>
  );
}

function Printer({ p }: { p: Palette }) {
  return (
    <>
      <rect x="18" y="14" width="64" height="44" rx="4" fill={p.desk} stroke={p.edge} strokeWidth="1.5" />
      <rect x="28" y="6" width="44" height="12" rx="2" fill="none" stroke={p.detail} strokeWidth="1.2" />
      <rect x="26" y="44" width="48" height="20" rx="2" fill="none" stroke={p.detail} strokeWidth="1.2" />
      <rect x="62" y="22" width="12" height="5" rx="1.5" fill={p.screen} />
    </>
  );
}

function Ups({ p }: { p: Palette }) {
  return (
    <>
      <rect x="28" y="8" width="44" height="60" rx="4" fill={p.desk} stroke={p.edge} strokeWidth="1.5" />
      <path d="M53 18 L42 40 H50 L46 58 L59 33 H51 Z" fill={p.screen} />
    </>
  );
}

export function DeviceGlyph({ type, state, isDark }: { type: string; state: DeviceState; isDark: boolean }) {
  const p = palette(state, isDark);
  return (
    <svg viewBox="0 0 100 76" width="100%" height="100%" aria-hidden>
      {type === 'computer' && <Workstation p={p} />}
      {(type === 'server' || type === 'rack') && <Cabinet p={p} slats={type === 'rack' ? 6 : 4} />}
      {(type === 'network_switch' || type === 'router') && <Switch p={p} antennas={type === 'router'} />}
      {type === 'printer' && <Printer p={p} />}
      {type === 'ups' && <Ups p={p} />}
      {p.led && <circle cx="90" cy="10" r="4" fill={p.led} stroke={isDark ? '#0f172a' : '#ffffff'} strokeWidth="2" />}
    </svg>
  );
}
