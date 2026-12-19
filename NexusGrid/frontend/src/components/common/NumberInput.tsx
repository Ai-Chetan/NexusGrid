import { useState } from 'react';

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max' | 'type'> & {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
};

/**
 * A whole-number box that can be cleared and retyped. Every keystroke used to be clamped,
 * so clearing put the minimum back and typing "10" gave "110". The draft is kept as typed and
 * only a complete, in-range number is passed on; leaving the box puts it within min..max.
 */
export default function NumberInput({ value, onChange, min, max, onBlur, ...rest }: Props) {
  const [draft, setDraft] = useState(String(value));
  const [synced, setSynced] = useState(value);
  if (synced !== value) { setSynced(value); setDraft(String(value)); }

  const parse = (raw: string) => (raw.trim() === '' ? NaN : Number(raw));
  return (
    <input
      {...rest}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = parse(e.target.value);
        if (Number.isInteger(n) && n >= min && n <= max) { setSynced(n); onChange(n); }
      }}
      onBlur={(e) => {
        const n = parse(draft);
        const next = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : value;
        setDraft(String(next));
        if (next !== value) { setSynced(next); onChange(next); }
        onBlur?.(e);
      }}
    />
  );
}
