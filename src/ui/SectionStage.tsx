import { useMemo, useRef } from 'react';
import { evaluatedOf, get, set, shownDoc, useStore, type Pin, type Rake } from '../store/store';
import { cutStation } from '../geometry/evaluate';
import { slotGaps } from '../geometry/checks';
import type { SectionResult } from '../solver/section';
import { CP_RANGE, cpGradientCss } from '../core/colormap';
import { dynamicPressure, kmhToMs } from '../core/units';
import { setMode, setStation } from '../store/actions';
import { exportPressure } from '../store/effects';
import { clamp } from '../model/commands';
import { CpPlot, type PlotProbe, type PlotSeries } from './CpPlot';
import { useCamera } from './view';
import { TRACER_CLOCK } from '../viewport/plane';

export const PLOT_HEIGHT = 224;

const path = (c: Float64Array, f: (x: number, z: number) => [number, number]) => {
  let d = '';
  for (let i = 0; i < c.length; i += 2) { const [x, y] = f(c[i], c[i + 1]); d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }
  return `${d}Z`;
};

const sides = (r: SectionResult, p: number) => {
  const e = r.solution.offsets.findIndex((o, i) => p >= o && p < r.solution.offsets[i + 1]);
  const mid = (r.solution.offsets[e] + r.solution.offsets[e + 1]) / 2;
  return { element: r.elements[e], surface: p < mid ? 'upper' : 'lower' };
};

const samePlace = (a: SectionResult, b: SectionResult) => a.manifest.stationY === b.manifest.stationY && a.manifest.pose === b.manifest.pose;

export function SectionStage() {
  const vp = useCamera();
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const rakeDrag = useRef<{ x: number; y: number; rake: Rake; end: -1 | 0 | 1 } | null>(null);
  const compare = s.mode === 'compare';
  const { section, pins, speedKmh } = s;
  const flowing = speedKmh > 0;
  const result = section.result;
  const y = compare ? (pins.A ?? pins.B)?.result.manifest.stationY ?? 0 : s.stationY;

  const cut = useMemo(() => (compare ? null : cutStation(evaluatedOf(doc), s.stationY, s.pose, 48)), [compare, doc, s.stationY, s.pose]);
  const gaps = useMemo(() => (compare ? [] : slotGaps(evaluatedOf(doc), s.stationY, s.pose)), [compare, doc, s.stationY, s.pose]);

  const series = useMemo<PlotSeries[]>(() => {
    if (compare) return (['A', 'B'] as const).flatMap((k) => (pins[k] ? [{ key: k, label: k, result: (pins[k] as Pin).result, className: `pin-${k.toLowerCase()}`, split: false }] : []));
    if (!result || !flowing) return [];
    const out: PlotSeries[] = [];
    if (pins.A && pins.A.result.key !== result.key && samePlace(pins.A.result, result)) out.push({ key: 'A', label: 'Pinned A', result: pins.A.result, className: 'pin-a', split: false });
    out.push({ key: 'now', label: 'Current', result, className: 'now', split: true });
    return out;
  }, [compare, pins, result, flowing]);

  if (!vp) return null;
  const at = (x: number, z: number) => vp.project([x, y, z]);
  const { left, right } = vp.rig.insets;
  const width = Math.max(200, vp.rig.width - left - right);
  const plotTop = vp.rig.height - PLOT_HEIGHT;
  const toX = (xr: number) => at(xr, 790)[0];
  const a0 = toX(0);
  const k = toX(1) - a0;
  const fromX = (px: number) => (px - a0) / k;

  const main = series.length - 1;
  const probe: PlotProbe | null = s.probe !== null && series.length ? { series: compare ? Math.floor(s.probe / 1e5) : main, panel: s.probe % 1e5 } : null;
  const onProbe = (p: PlotProbe | null) => set({ probe: p && (compare || p.series === main) ? (compare ? p.series * 1e5 : 0) + p.panel : null });
  const pr = probe && series[probe.series] && probe.panel < series[probe.series].result.solution.n ? { ...probe, r: series[probe.series].result } : null;
  const prPoint = pr ? at(pr.r.solution.xc[pr.panel], pr.r.solution.zc[pr.panel]) : null;

  const fallen = section.status === 'rejected' || section.status === 'error';
  const speedOf = (pinSpeed?: number) => dynamicPressure(s.rho, kmhToMs(pinSpeed ?? speedKmh));

  const rake = s.rake;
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
    set({
      rake: d.end === 0
        ? { ...d.rake, x: clamp(d.rake.x + dx, -60, 900), z: clamp(d.rake.z + dz, 560, 1020) }
        : { ...d.rake, height: clamp(d.rake.height + 2 * d.end * dz, 10, 420) },
    });
  };
  const nudge = (e: React.KeyboardEvent) => {
    const m: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (!m[e.key]) return;
    e.preventDefault();
    const f = e.shiftKey ? 1 : 6;
    set({ rake: { ...rake, x: clamp(rake.x + m[e.key][0] * f, -60, 900), z: clamp(rake.z + m[e.key][1] * f, 560, 1020) } });
  };

  const outlines = compare ? (['A', 'B'] as const).filter((q) => pins[q]) : [];
  const hasFlow = !compare && flowing && !!result && !fallen;

  return (
    <div className={compare ? 'section-stage compare' : 'section-stage'}>
      <svg className="section-overlay" width={vp.rig.width} height={vp.rig.height}>
        {outlines.map((q) => (pins[q] as Pin).result.elements.map((e) => (
          <path key={q + e.elementId} className={`outline pin-${q.toLowerCase()}`} d={path(e.contour, at)} />
        )))}
        {cut && cut.elements.map((e) => (
          <path key={e.elementId} className={s.selectedId === e.elementId ? 'cut-edge on' : 'cut-edge'} d={path(e.contour, at)} />
        ))}
        {cut?.ok && gaps.map((g) => {
          const a = at(...g.a);
          const b = at(...g.b);
          const mx = (a[0] + b[0]) / 2;
          const my = (a[1] + b[1]) / 2;
          const up = my - 46;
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
        {prPoint && pr && (
          <g className="probe">
            <line x1={prPoint[0]} x2={prPoint[0]} y1={prPoint[1]} y2={plotTop + 40} />
            <circle cx={prPoint[0]} cy={prPoint[1]} r="4.5" />
          </g>
        )}
      </svg>

      {hasFlow && (
        <div className="cp-legend" style={{ left: left + 20 }}>
          <span>Cp in the solved plane</span>
          <i style={{ background: cpGradientCss() }} />
          <span className="cp-ticks">{[-2, -1, 0, 1].map((v) => <b key={v} style={{ left: `${((v - CP_RANGE.suction) / (CP_RANGE.compression - CP_RANGE.suction)) * 100}%` }}>{v === -2 ? '≤−2' : v < 0 ? `−${-v}` : v > 0 ? `+${v}` : 0}</b>)}</span>
          {speedKmh > 0 && <span className="fine">Tracers slowed {Math.round((kmhToMs(speedKmh) * 1000) / TRACER_CLOCK)}×</span>}
        </div>
      )}

      {!compare && fallen && (
        <div className="stage-message high" style={{ left, right, bottom: PLOT_HEIGHT }}>
          <div>
            <p>{section.message}</p>
            {section.nearestCleanY !== null && <button type="button" className="button" onClick={() => setStation(section.nearestCleanY as number)}>Go to Y {section.nearestCleanY} mm</button>}
          </div>
        </div>
      )}
      {compare && series.length < 2 && (
        <div className="stage-message" style={{ left, right, bottom: 0 }}>
          <div>
            <p>{series.length === 0 ? 'Pin two solved sections to compare them.' : `${series[0].key} is pinned. Pin a second section to compare.`}</p>
            <button type="button" className="button" onClick={() => setMode('section')}>Go to Section</button>
          </div>
        </div>
      )}

      {(compare ? series.length > 0 : true) && (
        <section className="plot-dock" style={{ left, width, height: PLOT_HEIGHT }} aria-label="Surface pressure">
          <header>
            <h2>Surface pressure Cp, suction upwards</h2>
            <ul className="legend">
              {!compare && series.some((q) => q.key === 'now') && <><li><i className="k-lower" />Lower surface</li><li><i className="k-upper" />Upper surface</li></>}
              {series.filter((q) => q.key !== 'now').map((q) => <li key={q.key}><i className={`k-pin-${q.key.toLowerCase()}`} />{q.label}</li>)}
            </ul>
            {!compare && section.status === 'stale' && <span className="stale-note">Previous shape. Solving on release.</span>}
            {!compare && section.status === 'solving' && result && <span className="stale-note">Solving</span>}
            {hasFlow && section.status === 'ready' && <button type="button" className="quiet-button csv" onClick={exportPressure}>Export CSV</button>}
          </header>
          {series.length > 0 && !(fallen && !compare)
            ? <CpPlot series={series} left={left} width={width} height={PLOT_HEIGHT - 32} toX={toX} fromX={fromX} probe={probe} onProbe={onProbe} stale={!compare && section.status === 'stale'} selected={compare ? null : s.selectedId} />
            : <p className="plot-empty">{!flowing && !compare ? 'No flow at 0 km/h. Loads are zero and Cp is undefined.' : fallen ? 'No solution at this station.' : 'Solving'}</p>}
          <span className="axis-label">XR, mm</span>
        </section>
      )}

      {pr && prPoint && (() => {
        const q = pr.r.solution;
        const info = sides(pr.r, pr.panel);
        const cp = q.cp[pr.panel];
        const pinSpeed = compare ? pins[series[pr.series].key as 'A' | 'B']?.speedKmh : undefined;
        const flip = prPoint[0] > left + width - 256;
        return (
          <div className="probe-tip" style={{ left: prPoint[0] + (flip ? -240 : 14), top: plotTop - 78 }} role="status">
            <strong>Cp {cp < 0 ? '−' : ''}{Math.abs(cp).toFixed(3)}</strong>
            <span>{compare ? `${series[pr.series].key}, ` : ''}{info.element.label}, {info.surface} surface</span>
            <span className="num">{(cp * speedOf(pinSpeed)).toFixed(0).replace('-', '−')} Pa   V/U {Math.abs(q.vt[pr.panel]).toFixed(2)}   XR {q.xc[pr.panel].toFixed(0)}</span>
          </div>
        );
      })()}
    </div>
  );
}
