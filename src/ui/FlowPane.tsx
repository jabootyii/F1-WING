import { useEffect, useMemo, useRef } from 'react';
import type { CompareCase } from '../store/store';
import type { FieldSample, Streamline } from '../solver/field';
import { cutOf } from '../store/derived';
import { cpColor } from '../core/colormap';
import { speedPaint, type SpeedMap } from '../field/scale';
import { sectionLoads } from '../solver/loads';
import { kmhToMs } from '../core/units';
import { arrowOf } from './Readout';
import { contourPath, fmt } from './format';

/** Shared camera of the two panes: model point at the centre, and pixels per millimetre. */
export interface PaneView { x: number; z: number; k: number }
export interface Probe { x: number; z: number }

const STEP = 2;
/** Limits of the speed scale as multiples of the free stream of one side. */
export interface PanePaint { map: SpeedMap; lo: number; hi: number }

/** Field as an image on a uniform grid, in fixed colours. Row 0 is the top. */
function raster(f: FieldSample, quantity: 'speed' | 'cp', paint: PanePaint): { canvas: HTMLCanvasElement; x0: number; z1: number; w: number; h: number } {
  const x0 = f.xs[0];
  const x1 = f.xs[f.xs.length - 1];
  const z0 = f.zs[0];
  const z1 = f.zs[f.zs.length - 1];
  const nx = Math.round((x1 - x0) / STEP);
  const nz = Math.round((z1 - z0) / STEP);
  const canvas = document.createElement('canvas');
  canvas.width = nx;
  canvas.height = nz;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  const img = g.createImageData(nx, nz);
  // The table runs a little past both limits, so speeds beyond the scale keep their own colours.
  const { map, lo, hi } = paint;
  const [from, to] = quantity === 'speed' ? [lo - (hi - lo) * 0.01, hi + (hi - lo) * 0.01] : [-2, 1];
  const lut = Array.from({ length: 1024 }, (_, i) => { const v = from + (i / 1023) * (to - from); return quantity === 'speed' ? speedPaint(map, v, lo, hi) : cpColor(v); });
  const locate = (a: Float32Array, n: number, at: (i: number) => number) => {
    const idx = new Int32Array(n);
    const w = new Float32Array(n);
    let j = 0;
    for (let i = 0; i < n; i++) { const v = at(i); while (j < a.length - 2 && a[j + 1] < v) j++; idx[i] = j; w[i] = Math.min(1, Math.max(0, (v - a[j]) / (a[j + 1] - a[j]))); }
    return { idx, w };
  };
  const X = locate(f.xs, nx, (i) => x0 + (i + 0.5) * STEP);
  const Z = locate(f.zs, nz, (i) => z0 + (i + 0.5) * STEP);
  const N = f.xs.length;
  for (let r = 0; r < nz; r++) {
    const q = nz - 1 - r;
    const j = Z.idx[q];
    const b = Z.w[q];
    for (let i = 0; i < nx; i++) {
      const k = j * N + X.idx[i];
      const a = X.w[i];
      const cp = (f.cp[k] * (1 - a) + f.cp[k + 1] * a) * (1 - b) + (f.cp[k + N] * (1 - a) + f.cp[k + N + 1] * a) * b;
      const t = ((quantity === 'speed' ? Math.sqrt(Math.max(0, 1 - cp)) : cp) - from) / (to - from);
      const c = lut[Math.min(1023, Math.max(0, Math.round(t * 1023)))];
      const o = (r * nx + i) * 4;
      img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return { canvas, x0, z1, w: nx * STEP, h: nz * STEP };
}

/** Cp at a point of the sampled field, or null inside a solid or outside the window. */
export function probeField(f: FieldSample | null, p: Probe): number | null {
  if (!f || p.x < f.xs[0] || p.x > f.xs[f.xs.length - 1] || p.z < f.zs[0] || p.z > f.zs[f.zs.length - 1]) return null;
  const find = (a: Float32Array, v: number) => { let lo = 0; let hi = a.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m; else hi = m; } return lo; };
  const i = find(f.xs, p.x);
  const j = find(f.zs, p.z);
  const N = f.xs.length;
  const k = j * N + i;
  if (f.mask[k] && f.mask[k + 1] && f.mask[k + N] && f.mask[k + N + 1]) return null;
  const a = (p.x - f.xs[i]) / (f.xs[i + 1] - f.xs[i]);
  const b = (p.z - f.zs[j]) / (f.zs[j + 1] - f.zs[j]);
  return (f.cp[k] * (1 - a) + f.cp[k + 1] * a) * (1 - b) + (f.cp[k + N] * (1 - a) + f.cp[k + N + 1] * a) * b;
}

/** Millimetres of free-stream travel between two tracers on one streamline. */
const SPACING = 210;
const TAIL = 26;

function tracers(g: CanvasRenderingContext2D, lines: Streamline[], at: (x: number, z: number) => [number, number], clock: number): void {
  g.lineCap = 'round';
  g.beginPath();
  lines.forEach((line, li) => {
    const d = line.data;
    const n = d.length / 4;
    if (n < 2) return;
    const end = d[(n - 1) * 4 + 2];
    let i = 0;
    for (let t = (clock + li * 37) % SPACING; t < end; t += SPACING) {
      while (i > 0 && d[i * 4 + 2] > t - TAIL) i--;
      while (i < n - 2 && d[(i + 1) * 4 + 2] < t - TAIL) i++;
      const point = (q: number, tt: number): [number, number] => {
        const a = d[q * 4 + 2];
        const b = d[(q + 1) * 4 + 2];
        const s = Math.min(1, Math.max(0, (tt - a) / Math.max(1e-6, b - a)));
        return at(d[q * 4] + (d[(q + 1) * 4] - d[q * 4]) * s, d[q * 4 + 1] + (d[(q + 1) * 4 + 1] - d[q * 4 + 1]) * s);
      };
      const p = point(i, Math.max(0, t - TAIL));
      g.moveTo(p[0], p[1]);
      let j = i;
      while (j < n - 2 && d[(j + 1) * 4 + 2] < t) { j++; const q = at(d[j * 4], d[j * 4 + 1]); g.lineTo(q[0], q[1]); }
      const e = point(j, t);
      g.lineTo(e[0], e[1]);
    }
  });
  // A dark edge keeps the tracers readable on the light greens and yellows.
  g.lineWidth = 3.6;
  g.strokeStyle = 'rgb(7 16 20 / 0.5)';
  g.stroke();
  g.lineWidth = 1.8;
  g.strokeStyle = '#fff';
  g.stroke();
}

export function FlowPane(props: {
  c: CompareCase; other: CompareCase; quantity: 'speed' | 'cp'; paint: PanePaint; view: PaneView; width: number; height: number;
  clock: { t: number; listeners: Set<() => void> }; probe: Probe | null; onProbe: (p: Probe | null) => void;
  onView: (v: PaneView) => void;
  /** Replaces the name of this side, for example with a menu. */
  title?: React.ReactNode;
}) {
  const { c, other, quantity, paint, view, width, height, clock, probe, onProbe, onView } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; v: PaneView } | null>(null);
  const image = useMemo(() => (c.field ? raster(c.field, quantity, { map: paint.map, lo: paint.lo, hi: paint.hi }) : null), [c.field, quantity, paint.map, paint.lo, paint.hi]);
  const own = useMemo(() => cutOf(c.doc, c.stationY, c.pose), [c.doc, c.stationY, c.pose]);
  const twin = useMemo(() => cutOf(other.doc, other.stationY, other.pose), [other.doc, other.stationY, other.pose]);
  const at = (x: number, z: number): [number, number] => [width / 2 + (x - view.x) * view.k, height / 2 - (z - view.z) * view.k];
  const back = (px: number, py: number): Probe => ({ x: view.x + (px - width / 2) / view.k, z: view.z - (py - height / 2) / view.k });

  const draw = useRef<() => void>(() => undefined);
  draw.current = () => {
    const el = canvas.current;
    if (!el) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) { el.width = Math.round(width * dpr); el.height = Math.round(height * dpr); }
    const g = el.getContext('2d') as CanvasRenderingContext2D;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0b0d10';
    g.fillRect(0, 0, width, height);
    if (image) { const [x, y] = at(image.x0, image.z1); g.imageSmoothingQuality = 'high'; g.drawImage(image.canvas, x, y, image.w * view.k, image.h * view.k); }
    if (c.lines) {
      g.strokeStyle = quantity === 'speed' ? 'rgb(7 16 20 / 0.2)' : 'rgb(255 255 255 / 0.26)';
      g.lineWidth = 1;
      g.beginPath();
      for (const l of c.lines) for (let i = 0; i < l.data.length; i += 4) { const p = at(l.data[i], l.data[i + 1]); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }
      g.stroke();
      tracers(g, c.lines, at, clock.t);
    }
    for (const e of own.cut.elements) {
      g.beginPath();
      for (let i = 0; i < e.contour.length; i += 2) { const p = at(e.contour[i], e.contour[i + 1]); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }
      g.closePath();
      g.fillStyle = quantity === 'speed' ? '#12161a' : '#ddd8cd';
      g.fill();
      g.strokeStyle = quantity === 'speed' ? '#f4f1ea' : '#0b0d10';
      g.lineWidth = quantity === 'speed' ? 1.4 : 1;
      g.stroke();
    }
  };
  useEffect(() => { draw.current(); });
  useEffect(() => { const f = () => draw.current(); clock.listeners.add(f); return () => { clock.listeners.delete(f); }; }, [clock]);
  useEffect(() => {
    const el = canvas.current as HTMLCanvasElement;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left - r.width / 2;
      const py = e.clientY - r.top - r.height / 2;
      const v = latest.current;
      const k = Math.min(14, Math.max(0.35, v.k * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * 0.0014)));
      onView({ k, x: v.x + px / v.k - px / k, z: v.z - py / v.k + py / k });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [onView]);
  const latest = useRef(view);
  latest.current = view;

  const loads = c.result && sectionLoads(c.result.unit, c);
  const arrow = c.result && loads ? arrowOf(c.result, loads.downforce) : null;
  const cp = probe ? probeField(c.field, probe) : null;
  const mark = probe ? at(probe.x, probe.z) : null;
  const moved = twin.cut.elements.filter((e) => { const m = own.cut.elements.find((q) => q.elementId === e.elementId); return !m || m.contour.length !== e.contour.length || m.contour.some((v, i) => Math.abs(v - e.contour[i]) > 0.02); });

  return (
    <div className={`flow-pane ${c.key}`} style={{ width, height }} data-testid={`pane-${c.key}`}>
      <canvas
        ref={canvas} style={{ width, height }} aria-label={`Flow around the ${c.label} section`}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, v: view }; onProbe(null); }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) { onView({ ...d.v, x: d.v.x - (e.clientX - d.x) / d.v.k, z: d.v.z + (e.clientY - d.y) / d.v.k }); return; }
          const r = e.currentTarget.getBoundingClientRect();
          onProbe(back(e.clientX - r.left, e.clientY - r.top));
        }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onPointerLeave={() => { if (!drag.current) onProbe(null); }}
      />
      <svg width={width} height={height} aria-hidden="true">
        {moved.map((e) => <path key={e.elementId} className={`twin-outline ${other.key}`} d={contourPath(e.contour, at)} />)}
        {own.gaps.map((g, i) => {
          const a = at(...g.a);
          const b = at(...g.b);
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          const [ux, uy] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
          const h = Math.min(6, l * 0.4);
          const tip = (p: number[], s: number) => `M${p[0] + s * ux * h - uy * h * 0.5} ${p[1] + s * uy * h + ux * h * 0.5}L${p[0]} ${p[1]}L${p[0] + s * ux * h + uy * h * 0.5} ${p[1] + s * uy * h - ux * h * 0.5}`;
          const mx = (a[0] + b[0]) / 2;
          const my = Math.min(a[1], b[1]);
          const up = Math.max(74, my - 40 - i * 4);
          return (
            <g key={g.to} className="gap">
              <path className="gap-arrow" d={`M${a[0]} ${a[1]}L${b[0]} ${b[1]}${tip(a, 1)}${tip(b, -1)}`} />
              {l < 60 && <path className="leader" d={`M${mx} ${my - 4}V${up + 5}`} />}
              <text x={l < 44 ? mx : mx + 12} y={l < 44 ? up : (a[1] + b[1]) / 2 + 4} textAnchor={l < 44 ? 'middle' : 'start'} data-testid={i === 0 ? `gap-${c.key}` : undefined}>{fmt(g.gap, 1)} mm</text>
            </g>
          );
        })}
        {arrow && loads && (() => {
          const p = at(arrow.x, arrow.z);
          const q = at(arrow.x, arrow.z - arrow.length);
          const s = Math.sign(q[1] - p[1]);
          const clipped = q[1] > height - 12 ? height - 12 : q[1];
          const d = `M${p[0]} ${p[1]}V${clipped - s * 7}`;
          const head = `M${p[0]} ${clipped}l-5 ${-s * 9}h10z`;
          return <g className={loads.downforce < 0 ? 'load-arrow lift' : 'load-arrow'} data-mm={Math.abs(arrow.length).toFixed(2)}><path className="halo" d={d} /><path className="halo" d={head} /><path className="shaft" d={d} /><path className="head" d={head} />{clipped !== q[1] && <path className="break" d={`M${p[0] - 6} ${(p[1] + clipped) / 2 + 2}l12 -4M${p[0] - 6} ${(p[1] + clipped) / 2 + 7}l12 -4`} />}</g>;
        })()}
        {mark && <g className="crosshair"><path d={`M${mark[0] - 9} ${mark[1]}h18M${mark[0]} ${mark[1] - 9}v18`} /></g>}
      </svg>
      <header>
        <h2><i className={`k-${c.key}`} />{props.title ?? c.label}</h2>
        <span>{c.detail}</span>
      </header>
      {loads && !c.problem && <p className="pane-load"><b className="num" data-testid={`load-${c.key}`}>{fmt(loads.downforce, 1)}</b> N/m section downforce</p>}
      {c.problem && <div className="pane-problem" role="status"><p>No 2D load. {c.problem}</p></div>}
      {!c.problem && !c.result && <p className="pane-load waiting">Solving</p>}
      {mark && cp !== null && (
        <span className="pane-tip num" style={mark[0] > width - 220 ? { right: width - mark[0] + 12, top: mark[1] + 12 } : { left: mark[0] + 12, top: mark[1] + 12 }}>
          {(Math.sqrt(Math.max(0, 1 - cp)) * kmhToMs(c.speedKmh)).toFixed(1)} m/s, V/U {Math.sqrt(Math.max(0, 1 - cp)).toFixed(2)}, Cp {fmt(cp, 2)}
        </span>
      )}
    </div>
  );
}
