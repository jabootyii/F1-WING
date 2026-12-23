import { useMemo, useRef } from 'react';
import type { SectionResult } from '../solver/section';

/** Surface Cp against XR, suction upwards. The horizontal scale is the live projection, so curves sit under the section. */
export interface PlotSeries {
  key: string;
  label: string;
  result: SectionResult;
  className: string;
  /** Draw upper and lower surfaces with separate styles. */
  split: boolean;
}

export interface PlotProbe { series: number; panel: number }

/** The axis starts at −6 for every result, so Corner and Straight curves can be compared by eye. It widens only for a stronger peak. */
export const CP_AXIS = [6, 9, 12, 18, 30];
export const cpAxis = (peak: number): number => CP_AXIS.find((r) => r >= peak * 1.04) ?? Math.ceil(peak);

export function CpPlot(props: {
  series: PlotSeries[]; left: number; width: number; height: number;
  toX: (xr: number) => number; fromX: (px: number) => number;
  probe: PlotProbe | null; onProbe: (p: PlotProbe | null) => void; selected: string | null;
}) {
  const { series, left, width, height, toX, fromX, probe, onProbe, selected } = props;
  const ref = useRef<SVGSVGElement>(null);
  const top = 14;
  const bottom = 26;
  const inner = height - top - bottom;
  const peak = useMemo(() => {
    let m = 0;
    for (const s of series) for (const c of s.result.solution.cp) m = Math.max(m, -c);
    return cpAxis(m);
  }, [series]);
  const yOf = (cp: number) => top + ((peak + cp) / (peak + 1)) * inner;
  const kx = toX(1) - toX(0);
  const x0 = toX(0);

  const paths = useMemo(() => series.map((s) => {
    const { solution: q, elements } = s.result;
    const run = (a: number, b: number) => {
      let d = '';
      for (let p = a; p < b; p++) d += `${p === a ? 'M' : 'L'}${q.xc[p].toFixed(2)} ${(top + ((peak + q.cp[p]) / (peak + 1)) * inner).toFixed(2)}`;
      return d;
    };
    return elements.map((e, i) => {
      const a = q.offsets[i];
      const b = q.offsets[i + 1];
      const mid = (a + b) / 2;
      return { id: e.elementId, upper: run(a, mid + 1), lower: run(mid, b), loop: run(a, b) };
    });
  }), [series, peak, inner]);

  const yTicks: number[] = [];
  const stepY = peak <= 6 ? 2 : peak <= 9 ? 3 : peak <= 12 ? 4 : 6;
  for (let v = 0; v <= peak; v += stepY) yTicks.push(-v);
  yTicks.push(1);
  const xr0 = fromX(left);
  const xr1 = fromX(left + width);
  const stepX = [20, 50, 100, 200, 500].find((s) => s * kx > 58) ?? 1000;
  const xTicks: number[] = [];
  for (let x = Math.ceil(xr0 / stepX) * stepX; x <= xr1; x += stepX) xTicks.push(x);

  const hit = (e: React.PointerEvent) => {
    const r = (ref.current as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - r.left + left;
    const py = e.clientY - r.top;
    let best: PlotProbe | null = null;
    let d = 46 ** 2;
    series.forEach((s, si) => {
      const q = s.result.solution;
      for (let p = 0; p < q.n; p++) {
        const k = (toX(q.xc[p]) - px) ** 2 + ((yOf(q.cp[p]) - py) * 0.6) ** 2;
        if (k < d) { d = k; best = { series: si, panel: p }; }
      }
    });
    onProbe(best);
  };

  const pr = probe && series[probe.series] ? { s: series[probe.series], p: probe.panel } : null;
  return (
    <svg
      ref={ref} className="cp-plot" width={width} height={height} viewBox={`${left} 0 ${width} ${height}`}
      role="img" aria-label="Surface pressure coefficient against streamwise position" tabIndex={0}
      onPointerMove={hit} onPointerLeave={() => onProbe(null)}
      onKeyDown={(e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d || !series.length) return;
        e.preventDefault();
        const s = probe?.series ?? 0;
        const n = series[s].result.solution.n;
        onProbe({ series: s, panel: ((probe?.panel ?? 0) + d * (e.shiftKey ? 10 : 1) + n) % n });
      }}
    >
      {yTicks.map((v) => (
        <g key={v}>
          <line className={v === 0 ? 'grid zero' : 'grid'} x1={left + 46} x2={left + width} y1={yOf(v)} y2={yOf(v)} />
          <text className="tick" x={left + 40} y={yOf(v) + 3.5} textAnchor="end">{v === 0 ? '0' : v < 0 ? `−${-v}` : `+${v}`}</text>
        </g>
      ))}
      {xTicks.filter((x) => toX(x) > left + 60 && toX(x) < left + width - 80).map((x) => (
        <g key={x}>
          <line className="grid" x1={toX(x)} x2={toX(x)} y1={height - bottom} y2={height - bottom + 4} />
          <text className="tick" x={toX(x)} y={height - 7} textAnchor="middle">{x}</text>
        </g>
      ))}
      <clipPath id="cp-clip"><rect x={left + 46} y={0} width={Math.max(0, width - 46)} height={height - bottom} /></clipPath>
      <g clipPath="url(#cp-clip)">
        <g transform={`matrix(${kx} 0 0 1 ${x0} 0)`}>
          {paths.map((els, si) => els.map((e) => (
            series[si].split
              ? <g key={`${series[si].key}${e.id}`} className={`curve ${series[si].className}${selected === e.id ? ' selected' : ''}`}>
                  <path className="upper" d={e.upper} /><path className="lower" d={e.lower} />
                </g>
              : <path key={`${series[si].key}${e.id}`} className={`curve ${series[si].className}`} d={e.loop} />
          )))}
        </g>
      </g>
      {pr && (
        <g className="probe">
          <line x1={toX(pr.s.result.solution.xc[pr.p])} x2={toX(pr.s.result.solution.xc[pr.p])} y1={0} y2={height - bottom} />
          <circle cx={toX(pr.s.result.solution.xc[pr.p])} cy={yOf(pr.s.result.solution.cp[pr.p])} r="4.5" />
        </g>
      )}
    </svg>
  );
}
