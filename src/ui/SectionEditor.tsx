import { useEffect, useMemo, useRef, useState } from 'react';
import { editOptions, evaluatedOf, get, set, shownDoc, useStore } from '../store/store';
import { beginGesture, cancelGesture, commit, commitGesture, learn, notify, select, setTool, updateGesture } from '../store/actions';
import { findPart, isWingElement, type DesignDocument } from '../model/document';
import { activeY, editCubic, readCubic, readShape, setShape, toCubic, type ScopeLike } from '../model/commands';
import { controlPoints, fitStroke, type CubicValues, type Surface } from '../geometry/cubic';
import { sectionContour, surfaceHeight, type SectionParams } from '../geometry/section';
import { DEG } from '../core/units';
import { Icon } from './controls';
import { fmt } from './format';
import { useCamera } from './view';

export const EDITOR_HEIGHT = 300;
const HEAD = 40;

/** One draggable point of a drawn section, in chord fractions with z along the section's own normal. */
interface Point { id: string; label: string; at: (v: CubicValues) => [number, number]; to: (v: CubicValues, x: number, z: number) => CubicValues; arm?: number }

const points = (s: Surface): Point[] => {
  const name = s === 'up' ? 'Upper' : 'Lower';
  const cp = (i: number) => (v: CubicValues): [number, number] => { const q = controlPoints(v, s); return [q.x[i], q.z[i]]; };
  const X = `${s}X` as const, Z = `${s}Z` as const, S = `${s}S` as const, A = `${s}A` as const, B = `${s}B` as const, T = `${s}T` as const, C = `${s}C` as const;
  return [
    // Handle length and nose radius are the same quantity: a² = 2·r·b/3.
    { id: `${s}-nose`, label: `${name} nose handle`, at: cp(1), arm: 0, to: (v, _x, z) => ({ ...v, nose: (1.5 * z * z) / Math.max(0.02, v[X] - v[A]) }) },
    { id: `${s}-a`, label: `${name} front tangent`, at: cp(2), arm: 3, to: (v, x, z) => { const a = Math.max(0.01, v[X] - x); return { ...v, [A]: a, [S]: (v[Z] - z) / a }; } },
    { id: `${s}-node`, label: `${name} curve point`, at: cp(3), to: (v, x, z) => ({ ...v, [X]: x, [Z]: z }) },
    { id: `${s}-b`, label: `${name} rear tangent`, at: cp(4), arm: 3, to: (v, x, z) => { const b = Math.max(0.01, x - v[X]); return { ...v, [B]: b, [S]: (z - v[Z]) / b }; } },
    { id: `${s}-te`, label: `${name} trailing tangent`, at: cp(5), arm: 6, to: (v, x, z) => { const c = Math.max(0.01, 1 - x); return { ...v, [C]: c, [T]: -z / c }; } },
  ];
};
const POINTS = [...points('up'), ...points('lo')];

/** World contour expressed in the chord frame of another section. */
const inFrame = (c: ArrayLike<number>, p: SectionParams): Float64Array => {
  const [co, si] = [Math.cos(p.incidence * DEG), Math.sin(p.incidence * DEG)];
  const out = new Float64Array(c.length);
  for (let i = 0; i < c.length; i += 2) { const [dx, dz] = [c[i] - p.x, c[i + 1] - p.z]; out[i] = (dx * co + dz * si) / p.chord; out[i + 1] = (-dx * si + dz * co) / p.chord; }
  return out;
};
const ownShape = (p: SectionParams, n = 60): Float64Array => inFrame(sectionContour(p, n), p);

export function SectionEditor({ left, right }: { left: number; right: number }) {
  useCamera();
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const opt = editOptions(s);
  const root = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [active, setActive] = useState<string | null>(null);
  const [stroke, setStroke] = useState<[number, number][] | null>(null);
  /** The stroke as it grows. State alone would lose points that arrive between two renders. */
  const trail = useRef<[number, number][] | null>(null);
  const drag = useRef<{ p: Point; at: [number, number]; last: [number, number]; base: DesignDocument } | null>(null);
  useEffect(() => {
    const el = root.current as HTMLDivElement;
    const o = new ResizeObserver(() => setW(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);

  const id = s.selectedId && doc.assembly.elementOrder.includes(s.selectedId) ? s.selectedId : doc.assembly.elementOrder[0];
  const part = id ? findPart(doc, id) : undefined;
  const element = part && isWingElement(part) ? part : null;
  const scope: ScopeLike = opt;
  const y = element ? activeY(doc, element.id, scope) : 0;
  const p = element ? evaluatedOf(doc).loft(element.id).paramsAt(y) : null;
  const cubic = element ? readCubic(doc, element.id, scope) : null;

  // The frame holds still during a gesture, so the point stays under the pointer.
  const base = s.doc;
  const box = useMemo(() => {
    if (!element) return { z: 0, k: 800 };
    const c = ownShape(evaluatedOf(base).loft(element.id).paramsAt(activeY(base, element.id, scope)));
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = 1; i < c.length; i += 2) { lo = Math.min(lo, c[i]); hi = Math.max(hi, c[i]); }
    return { z: (lo + hi) / 2, k: Math.min((w - 120) / 1.06, (EDITOR_HEIGHT - HEAD - 40) / Math.max(0.24, hi - lo + 0.08)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, element?.id, y, w]);
  if (!element || !p) return null;
  const h = EDITOR_HEIGHT - HEAD;
  const x0 = (w - box.k) / 2;
  const at = (x: number, z: number): [number, number] => [x0 + x * box.k, h / 2 - (z - box.z) * box.k];
  const back = (px: number, py: number): [number, number] => [(px - x0) / box.k, box.z - (py - h / 2) / box.k];
  const line = (c: ArrayLike<number>) => { let d = ''; for (let i = 0; i < c.length; i += 2) { const q = at(c[i], c[i + 1]); d += `${i ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`; } return `${d}Z`; };

  const curve = (side: Surface) => {
    if (!cubic) return '';
    const c = controlPoints(cubic, side);
    const q = c.x.map((x, i) => at(x, c.z[i]).map((v) => v.toFixed(2)).join(' '));
    return `M${q[0]}C${q[1]} ${q[2]} ${q[3]}C${q[4]} ${q[5]} ${q[6]}`;
  };
  const ys = element.stations.map((q) => q.y);
  const i = ys.findIndex((q) => Math.abs(q - y) < 1e-6);
  const near = (s.scope === 'span' ? [ys[0], ys[ys.length - 1]] : [ys[i - 1], ys[i + 1]]).filter((q, k, a): q is number => q !== undefined && a.indexOf(q) === k && q !== y && (!doc.assembly.linked || y !== 0 || q > 0));
  const ghosts = near.map((q) => ({ y: q, d: line(ownShape(evaluatedOf(doc).loft(element.id).paramsAt(q), 40)) }));
  const order = doc.assembly.elementOrder;
  const beside = [order[order.indexOf(element.id) - 1], order[order.indexOf(element.id) + 1]].filter(Boolean).map((e) => ({ id: e, d: line(inFrame(sectionContour(evaluatedOf(doc).loft(e).paramsAt(y), 40), p)) }));
  const m = readShape(doc, element.id, scope);

  const convert = () => {
    const r = toCubic(get().doc, element.id);
    commit(r.doc);
    notify(`Section is now two drawn curves. They follow the original within ${r.error.toFixed(3)} mm.`);
  };
  const local = (e: React.PointerEvent): [number, number] => { const r = (e.currentTarget as Element).closest('svg')?.getBoundingClientRect() as DOMRect; return [e.clientX - r.left, e.clientY - r.top]; };

  const down = (q: Point) => (e: React.PointerEvent) => {
    if (e.button !== 0 || !cubic) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
    (e.currentTarget as SVGElement).focus({ preventScroll: true });
    drag.current = { p: q, at: q.at(cubic), last: local(e), base: get().doc };
    beginGesture(q.label);
    setActive(q.id);
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const now = local(e);
    const k = (e.shiftKey ? 0.1 : 1) / box.k;
    d.at = [d.at[0] + (now[0] - d.last[0]) * k, d.at[1] - (now[1] - d.last[1]) * k];
    d.last = now;
    updateGesture((q) => editCubic(q, element.id, scope, (v) => d.p.to(v, d.at[0], d.at[1])));
  };
  const up = (e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    setActive(null);
    if (e.type === 'pointerup') commitGesture(); else cancelGesture();
  };
  const key = (q: Point) => (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); drag.current = null; setActive(null); cancelGesture(); return; }
    const m2: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    const d = m2[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const k = e.shiftKey ? 0.0005 : 0.004;
    learn('drag');
    commit(editCubic(get().doc, element.id, scope, (v) => { const [x, z] = q.at(v); return q.to(v, x + d[0] * k, z + d[1] * k); }));
  };

  const finishSketch = () => {
    const pts = trail.current;
    trail.current = null;
    setStroke(null);
    if (!pts || pts.length < 4 || !cubic) return;
    // The stroke belongs to the surface it lies nearer to.
    let gap = 0;
    for (const [x, z] of pts) { const u = Math.min(0.99, Math.max(0.01, x)); gap += Math.abs(z - surfaceHeight(p, u, 1)) - Math.abs(z - surfaceHeight(p, u, -1)); }
    const surface: Surface = gap <= 0 ? 'up' : 'lo';
    const v = fitStroke(cubic, surface, pts);
    if (!v) { notify('Draw across at least a third of the chord, from nose to tail.', 'warning'); return; }
    learn('drag');
    commit(editCubic(get().doc, element.id, scope, () => v));
    notify(`${surface === 'up' ? 'Upper' : 'Lower'} curve fitted to your stroke. The handles still adjust it.`);
  };

  const shown = active ? POINTS.find((q) => q.id === active) : undefined;
  const probe = shown && cubic ? shown.at(cubic) : null;
  const flat = [[0.5, m.camber, 'camber'], [m.thicknessAt, m.thickness, 'thickness']] as const;

  return (
    <section className="section-editor" ref={root} style={{ left, right, height: EDITOR_HEIGHT }} aria-label="Section editor" data-testid="section-editor">
      <header style={{ height: HEAD }}>
        <div className="tabs" role="tablist" aria-label="Element">
          {order.map((e) => <button key={e} type="button" role="tab" aria-selected={e === element.id} onClick={() => select(e)}>{findPart(doc, e)?.name}</button>)}
        </div>
        <span className="editor-place num">{s.scope === 'span' ? 'Full span' : `Y ${fmt(y, 0)}`}, {fmt(p.chord, 0)} mm chord</span>
        <span className="grow" />
        {cubic ? <button type="button" className="quiet-button" aria-pressed={s.sketch} onClick={() => set({ sketch: !s.sketch })}>{s.sketch ? 'Back to handles' : 'Sketch a curve'}</button>
          : <button type="button" className="button" onClick={convert}>Edit as curves</button>}
        <button type="button" className="icon-button" aria-label="Close the section editor" onClick={() => setTool('shape')}><Icon name="close" /></button>
      </header>
      <svg width={w} height={h} className={s.sketch && cubic ? 'sketching' : ''}
        onPointerDown={(e) => { if (!s.sketch || !cubic || e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); trail.current = [back(...local(e))]; setStroke(trail.current); }}
        onPointerMove={(e) => { if (drag.current) move(e); else if (trail.current) { trail.current = [...trail.current, back(...local(e))]; setStroke(trail.current); } }}
        onPointerUp={(e) => { if (drag.current) up(e); else if (trail.current) finishSketch(); }}
        onPointerCancel={(e) => { if (drag.current) up(e); trail.current = null; setStroke(null); }}>
        <line className="chord-line" x1={at(0, 0)[0]} y1={at(0, 0)[1]} x2={at(1, 0)[0]} y2={at(1, 0)[1]} />
        {[0, 0.25, 0.5, 0.75, 1].map((u) => { const q = at(u, 0); return <g key={u}><line className="chord-line" x1={q[0]} x2={q[0]} y1={q[1] - 3} y2={q[1] + 3} />{(u === 0 || u === 1) && <text className="tick" x={q[0] + (u ? 12 : -12)} y={q[1] + 4} textAnchor={u ? 'start' : 'end'}>{u ? `${fmt(p.chord, 0)}` : '0'}</text>}</g>; })}
        {beside.map((g) => <path key={g.id} className="beside" d={g.d} />)}
        {ghosts.map((g) => <path key={g.y} className="neighbour" d={g.d} />)}
        <path className="body" d={line(ownShape(p))} />
        {cubic ? <><path className="curve-up" d={curve('up')} /><path className="curve-lo" d={curve('lo')} /></> : <path className="curve-up" d={line(ownShape(p))} />}
        {cubic && !s.sketch && POINTS.map((q) => { if (q.arm === undefined) return null; const surf = q.id.startsWith('up') ? 'up' : 'lo'; const c = controlPoints(cubic, surf); const a = at(...q.at(cubic)); const b = at(c.x[q.arm], c.z[q.arm]); return <line key={`l${q.id}`} className="arm" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />; })}
        {cubic && !s.sketch && POINTS.map((q) => {
          const a = at(...q.at(cubic));
          const node = q.id.endsWith('node');
          return (
            <g key={q.id} className={`bez${node ? ' node' : ''}${active === q.id ? ' on' : ''}`} tabIndex={0} role="slider" data-point={q.id} aria-label={q.label} aria-valuenow={Number(q.at(cubic)[1].toFixed(4))}
              aria-valuetext={`${(q.at(cubic)[0] * 100).toFixed(1)}% chord, height ${(q.at(cubic)[1] * 100).toFixed(2)}%`} onPointerDown={down(q)} onKeyDown={key(q)}>
              <circle cx={a[0]} cy={a[1]} r="14" fill="transparent" />
              {node ? <rect x={a[0] - 4.5} y={a[1] - 4.5} width="9" height="9" /> : <circle cx={a[0]} cy={a[1]} r="4" />}
              <title>{q.label}</title>
            </g>
          );
        })}
        {probe && shown && <text className="bez-value" x={at(...probe)[0] + 14} y={at(...probe)[1] - 12}>{shown.id.endsWith('nose') ? `Nose radius ${fmt(m.noseRadius * p.chord, 2)} mm` : `${fmt(probe[0] * p.chord, 1)}, ${fmt(probe[1] * p.chord, 1)} mm`}</text>}
        {stroke && <path className="stroke" d={stroke.map(([x, z], k) => { const q = at(x, z); return `${k ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`; }).join('')} />}
        {!cubic && flat.map(([u, val, kind]) => {
          const zc = -m.camber * 4 * u * (1 - u);
          const q = at(u, kind === 'camber' ? zc : surfaceHeight(p, u, 1));
          return (
            <g key={kind} className="bez node" tabIndex={0} role="slider" aria-label={kind === 'camber' ? 'Camber' : 'Thickness'} aria-valuenow={Number((val * 100).toFixed(2))}
              onKeyDown={(e) => { const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0; if (!d) return; e.preventDefault(); e.stopPropagation(); commit(setShape(get().doc, element.id, kind, val + (kind === 'camber' ? -d : d) * 0.0025, opt)); }}>
              <rect x={q[0] - 4.5} y={q[1] - 4.5} width="9" height="9" /><title>{kind}</title>
            </g>
          );
        })}
      </svg>
      <p className="editor-foot">
        {s.sketch && cubic ? <span className="live">Draw the upper or lower curve from nose to tail. The nearer surface follows.</span>
          : cubic ? <span className="live num">Thickness {fmt(m.thickness * 100, 1)}% at {fmt(m.thicknessAt * 100, 0)}%   Camber {fmt(m.camber * 100, 1)}% at {fmt(m.camberAt * 100, 0)}%   Nose {fmt(m.noseRadius * p.chord, 1)} mm   Trailing edge {fmt(m.teAngle, 1)}°</span>
            : <span>This section is an equation with camber and thickness only. Edit as curves to shape both surfaces.</span>}
        {ghosts.length > 0 && <span className="ghost-key">Dashed: section at Y {ghosts.map((g) => fmt(g.y, 0)).join(', ')}</span>}
      </p>
    </section>
  );
}
