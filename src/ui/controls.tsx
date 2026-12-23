import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export function NumberField(props: {
  label: string; value: number; unit: string; digits?: number; step?: number; disabled?: boolean; hint?: string;
  onCommit: (v: number) => void;
}) {
  const { label, value, unit, digits = 1, step = 1, disabled, hint, onCommit } = props;
  const id = useId();
  const shown = (Object.is(value, -0) ? 0 : value).toFixed(digits);
  const [text, setText] = useState(shown);
  const editing = useRef(false);
  const abandoned = useRef(false);
  useEffect(() => { if (!editing.current) setText(shown); }, [shown]);
  const submit = () => {
    if (abandoned.current) { abandoned.current = false; return; }
    const v = Number(text.replace(',', '.').replace('−', '-'));
    editing.current = false;
    if (text.trim() !== '' && Number.isFinite(v) && Math.abs(v - Number(shown)) > 1e-9) onCommit(v); else setText(shown);
  };
  return (
    <div className="field" title={hint}>
      <label htmlFor={id}>{label}</label>
      <span className="field-box">
        <input
          id={id} inputMode="decimal" autoComplete="off" value={text} disabled={disabled}
          onFocus={(e) => { editing.current = true; e.currentTarget.select(); }}
          onChange={(e) => setText(e.target.value)}
          onBlur={submit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { submit(); e.currentTarget.select(); }
            else if (e.key === 'Escape') { editing.current = false; abandoned.current = true; setText(shown); e.currentTarget.blur(); }
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const k = step * (e.shiftKey ? 0.1 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
              onCommit(Number((value + k).toFixed(6)));
              editing.current = false;
            }
          }}
        />
        <span className="unit">{unit}</span>
      </span>
    </div>
  );
}

export function Segmented<T extends string | number>(props: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; compact?: boolean;
}) {
  const { label, value, options, onChange, compact } = props;
  return (
    <div className={compact ? 'segmented compact' : 'segmented'} role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const j = (i + d + options.length) % options.length;
            onChange(options[j].value);
            (e.currentTarget.parentElement?.children[j] as HTMLElement | undefined)?.focus();
          }}
        >{o.label}</button>
      ))}
    </div>
  );
}

export function Switch(props: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <button type="button" role="switch" aria-checked={props.checked} className="switch" title={props.hint} onClick={() => props.onChange(!props.checked)}>
      <span>{props.label}</span><i aria-hidden="true" />
    </button>
  );
}

export function Row(props: { label: ReactNode; children: ReactNode; title?: string }) {
  return <div className="row" title={props.title}><span>{props.label}</span><span className="num">{props.children}</span></div>;
}

const PATHS: Record<string, ReactNode> = {
  hero: <><path d="M2.5 10.5c4 2.6 9.4 2.6 15-1.8" /><path d="M2.5 8v5M17.5 5.6v5.6" /></>,
  rear: <><path d="M4 9.2c4 2 8 2 12 0" /><path d="M4 6v8M16 6v8" /></>,
  side: <><path d="M2.5 9.5c4.4 3 8.200 2.600 11 1.400-3.600-.2-7.400-.6-11-1.400z" /><path d="M14 9l4-2.500" /></>,
  top: <><rect x="3" y="5" width="14" height="6" /><path d="M3 13.500h14" /></>,
  fit: <path d="M3 7V3.500h3.500M13.500 3.500H17V7M17 13v3.500h-3.500M6.500 16.500H3V13" />,
  isolate: <><circle cx="10" cy="10" r="3" /><path d="M10 2.500v2.500M10 15v2.500M2.500 10H5M15 10h2.500" /></>,
  slots: <><path d="M2.500 8.500c3 1.800 6 1.800 8.500 1" /><path d="M10 13c2.500.4 5-.6 7.500-3" /><path d="M12 5.500v2M12 5.500l-1.200 1.200M12 5.500l1.200 1.200" /></>,
  guide: <><path d="M3 6.500h14v5l-4 2.500H7l-4-2.500z" /></>,
  fold: <path d="M12.500 5 7.500 10l5 5" />,
  unfold: <path d="M7.500 5l5 5-5 5" />,
  inspector: <><rect x="3" y="4" width="14" height="12" /><path d="M12 4v12" /></>,
  play: <path d="M7 5l8 5-8 5z" />,
  pause: <path d="M7.500 5v10M12.500 5v10" />,
  back: <path d="M13.500 5.500 8 10l5.500 4.500zM6.500 5.500v9" />,
  forward: <path d="M6.500 5.500 12 10l-5.500 4.500zM13.500 5.500v9" />,
  undo: <path d="M4.500 8.500h7.500a3.700 3.700 0 0 1 0 7.400H8M7.500 5 4 8.500 7.500 12" />,
  redo: <path d="M15.500 8.500H8a3.700 3.700 0 0 0 0 7.400h4M12.500 5 16 8.500 12.500 12" />,
  up: <path d="M5.500 12.500 10 8l4.500 4.500" />,
  down: <path d="M5.500 7.500 10 12l4.500-4.500" />,
  shape: <path d="M5 3.500l9.500 6.200-4.300 1-2.300 4z" />,
  section: <><path d="M2.500 9c3.500-4.500 10-3.500 15 1.500-5 .800-11 2.500-15-1.500z" /><circle cx="8" cy="6.500" r="1.200" fill="currentColor" stroke="none" /><circle cx="11" cy="12" r="1.200" fill="currentColor" stroke="none" /></>,
  span: <><path d="M2.500 6.500c5 3 10 3 15 0M2.500 10.500c5 3 10 3 15 0" /><path d="M6 5v9M10 6v9M14 5v9" strokeOpacity=".6" /></>,
  mechanism: <><circle cx="14" cy="7" r="1.800" /><path d="M3 12.500l9.500-4.500M4 7.500 12.200 7" /><path d="M5.500 10.500c-.400-.800-.500-1.300-.4-2" /></>,
  add: <path d="M10 4v12M4 10h12" />,
  check: <path d="M4.500 10.500l3.500 3.500 7.500-8" />,
  close: <path d="M5.500 5.500l9 9M14.500 5.500l-9 9" />,
};
export const Icon = ({ name }: { name: keyof typeof PATHS | string }) => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
);
