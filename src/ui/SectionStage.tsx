import { useMemo, useRef } from 'react';
import { get, set, shownDoc, useStore, type Rake } from '../store/store';
import { cutOf } from '../store/derived';
import { windowOf } from '../store/effects';
import { exportPressure } from '../store/files';
import { hasMotion } from '../model/document';
import type { SectionResult } from '../solver/section';
import { CP_RANGE, cpGradientCss } from '../core/colormap';
import { dynamicPressure, kmhToMs } from '../core/units';
import { clamp } from '../model/commands';
import { CpPlot, type PlotProbe, type PlotSeries } from './CpPlot';
import { contourPath, minus, poseName } from './format';
import { useCamera } from './view';
import { TRACER_CLOCK } from '../viewport/plane';

export const PLOT_HEIGHT = 224;

export const sides = (r: SectionResult, p: number) => {
  const e = r.solution.offsets.findIndex((o, i) => p >= o && p < r.solution.offsets[i + 1]);
  const mid = (r.solution.offsets[e] + r.solution.offsets[e + 1]) / 2;
  return { index: e, element: r.elements[e], surface: p < mid ? 'upper' as const : 'lower' as const };
};

const samePlace = (a: SectionResult, b: SectionResult) => a.manifest.stationY === b.manifest.stationY && a.manifest.pose === b.manifest.pose;

export function CpLegend({ style, children }: { style?: React.CSSProperties; children?: React.ReactNode }) {
  return (
    <div className="cp-legend" style={style}>
      <span>Cp in the solved plane</span>
      <i style={{ background: cpGradientCss() }} />
      <span className="cp-ticks">{[-2, -1, 0, 1].map((v) => <b key={v} style={{ left: `${((v - CP_RANGE.suction) / (CP_RANGE.compression - CP_RANGE.suction)) * 100}%` }}>{v === -2 ? '≤−2' : v < 0 ? `−${-v}` : v > 0 ? `+${v}` : 0}</b>)}</span>
      {children}
    </div>
  );
}

export function SectionStage() {
  const vp = useCamera();
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const rakeDrag = useRef<{ x: number; y: number; rake: Rake; end: -1 | 0 | 1 } | null>(null);
  const { section, pins, speedKmh, stationY: y } = s;
  const flowing = speedKmh > 0;
  const ready = section.status === 'ready';
  const result = ready ? section.result : null;
  const other = s.pose === 'corner' ? 'straight' : 'corner';

  const { cut, gaps } = useMemo(() => cutOf(doc, y, s.pose), [doc, y, s.pose]);
  const twin = useMemo(() => (hasMotion(doc.assembly) ? cutOf(doc, y, other).cut : null), [doc, y, other]);

  const series = useMemo<PlotSeries[]>(() => {
    if (!result || !flowing) return [];
    const out: PlotSeries[] = [];
    if (pins.A && pins.A.result.key !== result.key && samePlace(pins.A.result, result)) out.push({ key: 'A', label: 'Pinned A', result: pins.A.result, className: 'pin-a', split: false });
    out.push({ key: 'now', label: 'Current', result, className: 'now', split: true });
    return out;
  }, [pins, result, flowing]);

  if (!vp || !doc.assembly.elementOrder.length) return null;
  const at = (x: number, z: number) => vp.project([x, y, z]);
  const { left, right } = vp.rig.insets;
  const width = Math.max(200, vp.rig.width - left - right);
  const plotTop = vp.rig.height - PLOT_HEIGHT;
  const toX = (xr: number) => at(xr, 790)[0];
  const a0 = toX(0);
  const k = toX(1) - a0;
  const fromX = (px: number) => (px - a0) / k;

  const main = series.length - 1;
  const probe: PlotProbe | null = s.probe !== null && series.length ? { series: main, panel: s.probe } : null;
  const onProbe = (p: PlotProbe | null) => set({ probe: p && p.series === main ? p.panel : null });
  const pr = probe && series[main] && probe.panel < series[main].result.solution.n ? { ...probe, r: series[main].result } : null;
  const prPoint = pr ? at(pr.r.solution.xc[pr.panel], pr.r.solution.zc[pr.panel]) : null;
  const fallen = section.status === 'rejected' || section.status === 'error';

  const rake = s.rake;
  const box = windowOf(doc);
  const bound = (r: Rake): Rake => ({ ...r, x: clamp(r.x, box.x0 + 30, box.x1 - 30), z: clamp(r.z, box.z0 + 90, box.z1 - 90) });
  const r0 = at(rake.x, rake.z - rake.height / 2);
  const r1 = at(rake.x, rake.z + rake.height / 2);
  const rm = at(rake.x, rake.z);
  const grab = (end: -1 | 0 | 1) => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    rakeDrag.current = { x: e.clientX, y: e.clientY, rake: get().rake, end };
  };
  const pull = (e: React.PointerEvent) => {
    const d = rakeDrag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / k;
    const dz = -(e.clientY - d.y) / k;
    set({ rake: d.end === 0 ? bound({ ...d.rake, x: d.rake.x + dx, z: d.rake.z + dz }) : { ...d.rake, height: clamp(d.rake.height + 2 * d.end * dz, 10, 420) } });
  };
  const nudge = (e: React.KeyboardEvent) => {
    const m: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (!m[e.key]) return;
    e.preventDefault();
    const f = e.shiftKey ? 1 : 6;
    set({ rake: bound({ ...rake, x: rake.x + m[e.key][0] * f, z: rake.z + m[e.key][1] * f }) });
  };
  const hasFlow = flowing && !!result;

  return (
    <div className="section-stage">
      <svg className="section-overlay" width={vp.rig.width} height={vp.rig.height}>
        {twin?.elements.map((e, i) => (cut.elements[i] && e.angle !== cut.elements[i].angle ? <path key={`t${e.elementId}`} className="twin-edge" d={contourPath(e.contour, at)} /> : null))}
        {cut.elements.map((e) => <path key={e.elementId} className={s.selectedId === e.elementId ? 'cut-edge on' : 'cut-edge'} d={contourPath(e.contour, at)} />)}
        {cut.ok && gaps.map((g) => {
          const a = at(...g.a);
          const b = at(...g.b);
          const mx = (a[0] + b[0]) / 2;
          const my = (a[1] + b[1]) / 2;
          const up = Math.min(a[1], b[1], my) - 42;
          return (
            <g key={g.to} className={g.gap < 2 ? 'gap bad' : 'gap'}>
              <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
              <path d={`M${mx} ${my - 5}V${up + 6}`} className="leader" />
              <text x={mx} y={up} textAnchor="middle">{g.gap.toFixed(1)} mm</text>
            </g>
          );
        })}
        {hasFlow && (
          <g className="rake" onPointerMove={pull} onPointerUp={() => { rakeDrag.current = null; }} onPointerCancel={() => { rakeDrag.current = null; }}>
            <line x1={r0[0]} y1={r0[1]} x2={r1[0]} y2={r1[1]} />
            <line className="rake-hit" x1={r0[0]} y1={r0[1]} x2={r1[0]} y2={r1[1]} onPointerDown={grab(0)} tabIndex={0} role="slider" aria-label="Streamline rake" aria-valuenow={Math.round(rake.z)} onKeyDown={nudge} />
            {([[r0, -1], [r1, 1]] as const).map(([p, e]) => (
              <g key={e} onPointerDown={grab(e)} className="rake-end">
                <rect x={p[0] - 12} y={p[1] - 12} width="24" height="24" fill="transparent" />
                <line x1={p[0] - 5} x2={p[0] + 5} y1={p[1]} y2={p[1]} />
              </g>
            ))}
            <circle cx={rm[0]} cy={rm[1]} r="4" onPointerDown={grab(0)} />
          </g>
        )}
        {prPoint && (
          <g className="probe">
            <line x1={prPoint[0]} x2={prPoint[0]} y1={prPoint[1]} y2={plotTop + 40} />
            <circle cx={prPoint[0]} cy={prPoint[1]} r="4.5" />
          </g>
        )}
      </svg>

      {hasFlow && (
        <CpLegend style={{ right: right + 20 }}>
          <span className="fine">Tracers slowed {Math.round((kmhToMs(speedKmh) * 1000) / TRACER_CLOCK)}×</span>
          {twin && <span className="fine twin-key">{poseName(other)} outline</span>}
        </CpLegend>
      )}

      <section className="plot-dock" style={{ left, width, height: PLOT_HEIGHT }} aria-label="Surface pressure">
        <header>
          <h2>Surface pressure Cp, suction upwards</h2>
          {series.length > 0 && (
            <ul className="legend">
              <li><i className="k-lower" />Lower surface</li><li><i className="k-upper" />Upper surface</li>
              {series.filter((q) => q.key !== 'now').map((q) => <li key={q.key}><i className={`k-pin-${q.key.toLowerCase()}`} />{q.label}</li>)}
            </ul>
          )}
          {hasFlow && <button type="button" className="quiet-button csv" onClick={exportPressure}>Export CSV</button>}
        </header>
        <CpPlot series={series} left={left} width={width} height={PLOT_HEIGHT - 32} toX={toX} fromX={fromX} probe={probe} onProbe={onProbe} selected={s.selectedId} />
        {series.length === 0 && <p className="plot-empty">{!flowing && ready ? 'No flow at 0 km/h. Loads are zero and Cp is undefined.' : fallen ? 'No solution at this cut.' : s.draft ? 'Solves on release' : 'Solving'}</p>}
        <span className="axis-label">XR, mm</span>
      </section>

      {pr && prPoint && (() => {
        const q = pr.r.solution;
        const info = sides(pr.r, pr.panel);
        const cp = q.cp[pr.panel];
        const flip = prPoint[0] > left + width - 256;
        return (
          <div className="probe-tip" style={{ left: prPoint[0] + (flip ? -240 : 14), top: plotTop - 78 }} role="status">
            <strong>Cp {minus(cp.toFixed(3))}</strong>
            <span>{info.element.label}, {info.surface} surface</span>
            <span className="num">{minus((cp * dynamicPressure(s.rho, kmhToMs(speedKmh))).toFixed(0))} Pa   V/U {Math.abs(q.vt[pr.panel]).toFixed(2)}   XR {q.xc[pr.panel].toFixed(0)}</span>
          </div>
        );
      })()}
    </div>
  );
}
