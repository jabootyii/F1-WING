import { useRef, useState } from 'react';
import { get, set, useStore } from '../store/store';
import { commit, learn, notify, setTool, setView } from '../store/actions';
import { addMainplane, MAINPLANE_ID } from '../model/construct';
import { LIMITS } from '../model/commands';
import { PROFILE_ENVELOPE as E } from '../geometry/checks';
import { NumberField } from './controls';
import { STARTER } from './PartsMenu';
import { useCamera } from './view';
import { fmt } from './format';

/** Camera for the drawing sheet: the space a rear wing section normally fills, seen from the side. */
export const SHEET = [[120, 0, 640], [680, 0, 640], [120, 0, 930], [680, 0, 930]] as const;

function create(q: { x: number; z: number; chord: number; incidence: number }, sketch: boolean): void {
  commit(addMainplane(get().doc, q));
  learn('chord');
  setTool('section');
  setView('hero');
  set({ selectedId: MAINPLANE_ID, sketch });
  notify(sketch ? 'Mainplane created. Draw its curves in the section editor.' : 'Mainplane created with a starter section. Drag a curve handle to shape it.');
}

/** The empty project: the first chord is drawn on a dimensioned sheet, or typed. */
export function BlankSheet() {
  const vp = useCamera();
  const { mode, view } = useStore((s) => s);
  const [q, setQ] = useState(STARTER);
  const [line, setLine] = useState<{ a: [number, number]; b: [number, number] } | null>(null);
  const origin = useRef<[number, number] | null>(null);
  if (!vp || mode !== 'design') return null;
  const side = view === 'side';
  const at = (x: number, z: number) => vp.project([x, 0, z]);
  const o = at(0, 700);
  const ex = at(100, 700);
  const ez = at(0, 800);
  const back = (e: React.PointerEvent): [number, number] => {
    const r = vp.canvas.getBoundingClientRect();
    return [((e.clientX - r.left - o[0]) / (ex[0] - o[0])) * 100, 700 + ((e.clientY - r.top - o[1]) / (ez[1] - o[1])) * 100];
  };
  const measure = (l: NonNullable<typeof line>) => { const [dx, dz] = [l.b[0] - l.a[0], l.b[1] - l.a[1]]; return { chord: Math.hypot(dx, dz), angle: (Math.atan2(dz, dx) * 180) / Math.PI }; };
  const m = line && measure(line);
  const { left, right } = vp.rig.insets;
  const c0 = at(E.xMin, E.zMax);
  const c1 = at(E.xMax, E.zBase);
  return (
    <div className="blank" data-testid="blank">
      {side && (
        <svg className="sheet" width={vp.rig.width} height={vp.rig.height}
          onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); origin.current = back(e); setLine({ a: back(e), b: back(e) }); }}
          onPointerMove={(e) => { if (origin.current) setLine({ a: origin.current, b: back(e) }); }}
          onPointerCancel={() => { origin.current = null; setLine(null); }}
          onPointerUp={(e) => {
            if (!origin.current) return;
            const drawn = { a: origin.current, b: back(e) };
            origin.current = null;
            // Drawn from the trailing edge it means the same chord.
            const l = drawn.b[0] < drawn.a[0] ? { a: drawn.b, b: drawn.a } : drawn;
            const k = measure(l);
            setLine(null);
            if (k.chord < 12) return;
            if (k.chord < LIMITS.chord.min || k.chord > LIMITS.chord.max) { notify(`A chord can be ${LIMITS.chord.min} to ${LIMITS.chord.max} mm. This one was ${k.chord.toFixed(0)} mm.`, 'warning'); return; }
            if (Math.abs(k.angle) > 60) { notify('Draw the chord closer to horizontal. Flow comes from the left.', 'warning'); return; }
            create({ x: Math.round(l.a[0]), z: Math.round(l.a[1]), chord: Math.round(k.chord), incidence: Math.round(k.angle * 10) / 10 }, false);
          }}>
          {Array.from({ length: 13 }, (_, i) => 100 + i * 50).map((x) => { const p = at(x, 640); const t = at(x, 940); return <g key={x}><line className="sheet-line" x1={p[0]} y1={p[1]} x2={t[0]} y2={t[1]} />{x % 100 === 0 && <text x={p[0]} y={p[1] + 16} textAnchor="middle">{x}</text>}</g>; })}
          {Array.from({ length: 7 }, (_, i) => 640 + i * 50).map((z) => { const p = at(100, z); const t = at(700, z); return <g key={z}><line className="sheet-line" x1={p[0]} y1={p[1]} x2={t[0]} y2={t[1]} /><text x={p[0] - 8} y={p[1] + 4} textAnchor="end">{z}</text></g>; })}
          <rect className="sheet-box" x={c0[0]} y={c0[1]} width={c1[0] - c0[0]} height={c1[1] - c0[1]} />
          <text className="sheet-note" x={c0[0] + 8} y={c0[1] + 16}>2026 Guide profile area at the centre</text>
          {line && m && (() => { const a = at(...line.a); const b = at(...line.b); return <g className="drawn"><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} /><circle cx={a[0]} cy={a[1]} r="4" /><circle cx={b[0]} cy={b[1]} r="4" /><text x={(a[0] + b[0]) / 2} y={Math.min(a[1], b[1]) - 14} textAnchor="middle">{m.chord.toFixed(0)} mm, {fmt(m.angle, 1)}°</text></g>; })()}
        </svg>
      )}
      <div className="blank-card" style={{ left: left + 20, maxWidth: vp.rig.width - left - right - 40 }}>
        <h2>Draw the first chord</h2>
        <p className="note">{side ? 'Press where the leading edge should be and drag aft to the trailing edge. Or type the numbers.' : 'Type the numbers, or go to the side view to draw.'}</p>
        <div className="fields">
          <NumberField label="Leading edge X" unit="mm" digits={0} step={5} value={q.x} onCommit={(x) => setQ({ ...q, x: Math.min(900, Math.max(0, x)) })} />
          <NumberField label="Leading edge Z" unit="mm" digits={0} step={5} value={q.z} onCommit={(z) => setQ({ ...q, z: Math.min(1100, Math.max(500, z)) })} />
          <NumberField label="Chord" unit="mm" digits={0} step={5} value={q.chord} onCommit={(chord) => setQ({ ...q, chord: Math.min(LIMITS.chord.max, Math.max(LIMITS.chord.min, chord)) })} />
          <NumberField label="Incidence" unit="°" digits={1} step={0.5} value={q.incidence} onCommit={(incidence) => setQ({ ...q, incidence: Math.min(45, Math.max(-20, incidence)) })} />
        </div>
        <div className="blank-actions">
          <button type="button" className="button strong" onClick={() => create(q, false)}>Create with starter section</button>
          <button type="button" className="button" onClick={() => create(q, true)}>Create and sketch curves</button>
        </div>
      </div>
    </div>
  );
}
