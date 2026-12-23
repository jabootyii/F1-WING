import { useEffect, useMemo, useRef, useState } from 'react';
import { get, set, useStore, type CompareCase, type CompareTab } from '../store/store';
import { restorePin, setMode, unpin } from '../store/actions';
import { compareModes, compareRevisions, refreshCompare, showCompare } from '../store/compare';
import { cutOf } from '../store/derived';
import { exportComparison } from '../store/files';
import { findPart, hasMotion, type PoseName } from '../model/document';
import { describeDifferences } from '../model/commands';
import { cpGradientCss } from '../core/colormap';
import { ratioScale, scaleCss, ticks, type SpeedMap, type SpeedScale } from '../field/scale';
import { kmhToMs } from '../core/units';
import { REFERENCE_CHORD_MM, sectionLoads } from '../solver/loads';
import { chordFractions } from '../solver/table';
import { FlowPane, type PaneView, type Probe } from './FlowPane';
import { cpAxis } from './CpPlot';
import { doubt } from '../solver/section';
import { fmt, minus, percent, poseName, signed } from './format';
import { Row, Segmented } from './controls';
import { TRACER_CLOCK } from '../viewport/plane';

const PLOTS = 216;
const HEAD = 46;

/** Both sections and the space their arrows need, or the first slot alone. */
function frameOf(cases: readonly CompareCase[], w: number, h: number, slot: boolean): PaneView {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  const add = (x: number, z: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); };
  for (const c of cases) {
    const { cut, gaps } = cutOf(c.doc, c.stationY, c.pose);
    if (slot && gaps[0]) { add(...gaps[0].a); add(...gaps[0].b); }
    else for (const e of cut.elements) for (let i = 0; i < e.contour.length; i += 2) add(e.contour[i], e.contour[i + 1]);
  }
  if (!Number.isFinite(x0)) return { x: 392, z: 792, k: 0.8 };
  if (slot) { const k = Math.min(w / (x1 - x0 + 150), h / (z1 - z0 + 120)); return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, k: Math.min(6, k) }; }
  const [a, b] = [z0 - 100, z1 + 62];
  return { x: (x0 + x1) / 2, z: (a + b) / 2, k: Math.min(w / (x1 - x0 + 90), h / (b - a)) };
}

const EMPTY: Record<CompareTab, string> = {
  modes: 'This wing has no moving flaps, so it has one position. Add a hinge in Mechanism, or compare two revisions.',
  revisions: 'Choose two designs with at least one element.',
  pins: 'Pin two solved sections as A and B in Section to compare them.',
};

export function CompareStage({ right }: { right: number }) {
  const { compare, doc, versions, projects, project, playing } = useStore((s) => s);
  const { cases, tab, quantity } = compare;
  const map = useStore((s) => s.tunnel.map);
  const scale = useStore((s) => s.tunnel.scale.steady);
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const [view, setView] = useState<PaneView | null>(null);
  const [slot, setSlot] = useState(false);
  const [probe, setProbe] = useState<Probe | null>(null);
  const clock = useRef({ t: 0, listeners: new Set<() => void>() }).current;

  useEffect(() => {
    const el = root.current as HTMLDivElement;
    const o = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  // One clock drives both panes, so a tracer that arrives earlier has moved faster.
  const running = !!cases && cases.some((c) => c.lines) && playing && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    if (!running) return;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (last && now - last < (get().quiet ? 31 : 15)) return;
      clock.t += Math.min(0.1, last ? (now - last) / 1000 : 0) * TRACER_CLOCK;
      last = now;
      for (const f of clock.listeners) f();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running, clock]);

  const width = size[0];
  const pw = Math.floor((width - 1) / 2);
  const ph = Math.max(160, size[1] - HEAD - PLOTS);
  const id = cases ? `${cases[0].doc.id}${tab}${cases.map((c) => c.stationY).join()}` : '';
  useEffect(() => setView(null), [id, pw, ph, slot]);
  const shown = view ?? (cases && width ? frameOf(cases, pw, ph, slot) : null);
  const usable = cases && (tab !== 'modes' || hasMotion(doc.assembly));

  const names = [{ ref: 'current', name: `${doc.name}, now` }, ...versions.map((v) => ({ ref: `version:${v.id}`, name: v.kind === 'auto' ? `Recovery point ${new Date(v.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : v.name })), ...projects.filter((p) => p.id !== project?.id && p.doc?.assembly.elementOrder.length).map((p) => ({ ref: `project:${p.id}`, name: p.name }))];

  const pick = (i: 0 | 1) => (
    <select className="revision-pick" aria-label={i === 0 ? 'Left revision' : 'Right revision'} value={compare.refs[i]} onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => compareRevisions({ refs: i === 0 ? [e.target.value, compare.refs[1]] : [compare.refs[0], e.target.value] })}>
      {names.map((n) => <option key={n.ref} value={n.ref}>{n.name}</option>)}
    </select>
  );

  return (
    <div className="compare-stage" style={{ right }} ref={root} data-testid="compare" data-status={compare.status}>
      <div className="compare-bar" style={{ height: HEAD }}>
        <Segmented<CompareTab> compact label="Compare" value={tab} onChange={showCompare}
          options={[{ value: 'modes', label: 'Corner and Straight' }, { value: 'revisions', label: 'Revisions' }, { value: 'pins', label: 'Pinned A and B' }]} />
        {tab === 'revisions' && (
          <Segmented<PoseName> compact label="Position for both" value={compare.refPose} onChange={(refPose) => compareRevisions({ refPose, refs: compare.refs })} options={[{ value: 'corner', label: 'Corner' }, { value: 'straight', label: 'Straight' }]} />
        )}
        <span className="grow" />
        <Segmented compact label="Field" value={quantity} onChange={(q) => set({ compare: { ...get().compare, quantity: q } })} options={[{ value: 'speed', label: 'Speed' }, { value: 'cp', label: 'Pressure' }]} />
        <Segmented compact label="Framing" value={slot ? 'slot' : 'section'} onChange={(v) => { setSlot(v === 'slot'); setView(null); }} options={[{ value: 'section', label: 'Section' }, { value: 'slot', label: 'First slot' }]} />
      </div>
      {usable && cases && shown ? (
        <>
          <div className="pane-row" style={{ height: ph }}>
            {cases.map((c, i) => <FlowPane key={c.key} c={c} other={cases[1 - i]} quantity={quantity} paint={{ map, ...ratioScale(scale, kmhToMs(c.speedKmh)) }} view={shown} width={pw} height={ph} clock={clock} probe={probe} onProbe={setProbe} onView={setView} title={tab === 'revisions' ? pick(i as 0 | 1) : undefined} />)}
            <Legend quantity={quantity} cases={cases} scale={scale} map={map} />
          </div>
          <ElementPlots cases={cases} width={width} />
        </>
      ) : <div className="stage-message full"><div><p>{EMPTY[tab]}</p>{tab === 'revisions' && <div className="revision-pair">{pick(0)}{pick(1)}</div>}<button type="button" className="button" onClick={() => setMode(tab === 'pins' ? 'section' : 'design')}>{tab === 'pins' ? 'Go to Section' : 'Back to Design'}</button></div></div>}
    </div>
  );
}

/** The speed scale is the one set in Tunnel. It is shared by both sides and never fitted to either. */
function Legend({ quantity, cases, scale, map }: { quantity: 'speed' | 'cp'; cases: readonly CompareCase[]; scale: SpeedScale; map: SpeedMap }) {
  const speed = quantity === 'speed';
  const marks: [number, string][] = speed ? ticks(scale.lo, scale.hi, 5).map((t) => [(t - scale.lo) / (scale.hi - scale.lo), String(t)]) : [[0, '≤−2'], [1 / 3, '−1'], [2 / 3, '0'], [1, '+1']];
  const ratio = ratioScale(scale, kmhToMs(cases[0].speedKmh));
  return (
    <div className="pane-legend" data-lo={speed ? ratio.lo : -2} data-hi={speed ? ratio.hi : 1}>
      <span>{speed ? `Velocity magnitude, ${scale.unit === 'ms' ? 'm/s' : 'V/U∞'}` : 'Pressure coefficient Cp'}</span>
      <i style={{ background: speed ? scaleCss(map, ratio.lo, ratio.hi) : cpGradientCss() }} />
      <span className="cp-ticks">{marks.map(([p, t]) => <b key={t} style={{ left: `${p * 100}%` }}>{t}</b>)}</span>
      <span className="fine">Same scale, seeds and camera. Tracers slowed {Math.round((kmhToMs(cases[0].speedKmh) * 1000) / TRACER_CLOCK) || 0}×</span>
    </div>
  );
}

/** Cp of each element over its own chord, nose at 0. All plots share one axis. */
function ElementPlots({ cases, width }: { cases: readonly CompareCase[]; width: number }) {
  const [at, setAt] = useState<{ id: string; u: number } | null>(null);
  const data = useMemo(() => cases.map((c) => (c.result && c.speedKmh > 0 ? { c, r: c.result, u: chordFractions(c.result) } : null)), [cases]);
  const ids = [...new Set(cases.flatMap((c) => c.doc.assembly.elementOrder))];
  const name = (id: string) => cases.map((c) => findPart(c.doc, id)?.name).find(Boolean) ?? id;
  let peak = 0;
  for (const d of data) if (d) for (const v of d.r.solution.cp) peak = Math.max(peak, -v);
  const top = cpAxis(peak);
  const step = top <= 6 ? 2 : top <= 9 ? 3 : top <= 12 ? 4 : 6;
  const w = width / ids.length;
  const [l, r, t, b] = [38, 14, 30, 44];
  const ih = PLOTS - t - b;
  const iw = w - l - r;
  const X = (u: number) => l + u * iw;
  const Y = (cp: number) => t + ((top + cp) / (top + 1)) * ih;
  return (
    <section className="element-plots" style={{ height: PLOTS }} aria-label="Pressure over each element's own chord">
      {ids.map((id) => {
        const curves = data.map((d) => {
          const i = d ? d.r.elements.findIndex((e) => e.elementId === id) : -1;
          if (!d || i < 0) return null;
          const a = d.r.solution.offsets[i];
          const e = d.r.solution.offsets[i + 1];
          const mid = (a + e) / 2;
          const run = (p: number, q: number) => { let s = ''; for (let k = p; k < q; k++) s += `${k === p ? 'M' : 'L'}${X(d.u[k]).toFixed(1)} ${Y(d.r.solution.cp[k]).toFixed(1)}`; return s; };
          const near = (p: number, q: number, u: number) => { let k = p; for (let j = p; j < q; j++) if (Math.abs(d.u[j] - u) < Math.abs(d.u[k] - u)) k = j; return d.r.solution.cp[k]; };
          return { key: d.c.key, label: d.c.label, upper: run(a, mid + 1), lower: run(mid, e), read: (u: number) => ({ upper: near(a, mid, u), lower: near(mid, e, u) }) };
        });
        const hover = at?.id === id ? at.u : null;
        return (
          <div key={id} className="element-plot" style={{ width: w }}>
            <svg width={w} height={PLOTS} role="img" aria-label={`${name(id)} pressure`}
              onPointerMove={(e) => { const q = (e.clientX - e.currentTarget.getBoundingClientRect().left - l) / iw; setAt(q >= 0 && q <= 1 ? { id, u: q } : null); }} onPointerLeave={() => setAt(null)}>
              {Array.from({ length: Math.floor(top / step) + 1 }, (_, k) => -k * step).map((v) => (
                <g key={v}><line className={v === 0 ? 'grid zero' : 'grid'} x1={l} x2={w - r} y1={Y(v)} y2={Y(v)} /><text className="tick" x={l - 6} y={Y(v) + 3.5} textAnchor="end">{v === 0 ? '0' : `−${-v}`}</text></g>
              ))}
              {[0, 0.25, 0.5, 0.75, 1].map((u) => <text key={u} className="tick" x={X(u)} y={PLOTS - b + 16} textAnchor="middle">{u}</text>)}
              {curves.map((c) => c && <g key={c.key} className={`pair ${c.key}`}><path className="upper" d={c.upper} /><path className="lower" d={c.lower} /></g>)}
              {hover !== null && <line className="grid zero" x1={X(hover)} x2={X(hover)} y1={t} y2={PLOTS - b} />}
              <text className="plot-title" x={l} y={18}>{name(id)}</text>
            </svg>
            {hover !== null && (
              <div className="plot-tip" style={hover > 0.5 ? { right: w - X(hover) + 10 } : { left: X(hover) + 10 }}>
                <span>x/c {hover.toFixed(2)}</span>
                {curves.map((c) => { if (!c) return null; const q = c.read(hover); return <span key={c.key}><i className={`k-${c.key}`} />{c.label}<b className="num">{fmt(q.lower, 2)} lower</b><b className="num">{fmt(q.upper, 2)} upper</b></span>; })}
              </div>
            )}
          </div>
        );
      })}
      <ul className="legend plot-legend">{cases.map((c) => <li key={c.key}><i className={`k-${c.key}`} />{c.label}</li>)}<li className="fine">Cp over each element's own chord. Strong line lower surface, thin line upper.</li></ul>
    </section>
  );
}

/* ------------------------------------------------------------------- panel */

export function ComparePanel() {
  const { compare, doc } = useStore((s) => s);
  const { cases, tab } = compare;
  if (!cases || (tab === 'modes' && !hasMotion(doc.assembly))) return <><header className="panel-head"><h2>Compare</h2></header><p className="note">{EMPTY[tab]}</p></>;
  const [A, B] = cases;
  const la = A.result && sectionLoads(A.result.unit, A);
  const lb = B.result && sectionLoads(B.result.unit, B);
  const rows = [...new Set(cases.flatMap((c) => c.doc.assembly.elementOrder))];
  const label = (id: string) => cases.map((c) => findPart(c.doc, id)?.name).find(Boolean) ?? id;
  const q = la?.q ?? 0;
  const pct = (a: number, b: number) => { const p = percent(a, b, q, REFERENCE_CHORD_MM); return p === null ? <span title="The first value is too close to zero to divide by">n/a</span> : `${signed(p, 1)}%`; };
  const pairs: [string, string, string][] = [];
  if (A.pose !== B.pose && tab !== 'modes') pairs.push(['Position', A.pose, B.pose]);
  if (A.stationY !== B.stationY) pairs.push(['Station', `Y ${A.stationY}`, `Y ${B.stationY}`]);
  if (A.speedKmh !== B.speedKmh) pairs.push(['Speed', `${A.speedKmh} km/h`, `${B.speedKmh} km/h`]);
  if (A.rho !== B.rho) pairs.push(['Density', `${A.rho}`, `${B.rho}`]);
  if (A.panels !== B.panels) pairs.push(['Panels', `${A.panels}`, `${B.panels}`]);
  const shape = A.doc === B.doc ? [] : describeDifferences(A.doc, B.doc);
  const spread = A.result && B.result && la && lb ? A.result.spread * Math.abs(la.downforce) + B.result.spread * Math.abs(lb.downforce) : 0;
  const side = (i: 0 | 1) => (tab === 'modes' ? poseName(cases[i].pose) : tab === 'pins' ? 'AB'[i] : i ? 'Right' : 'Left');
  const doubts = ([0, 1] as const).flatMap((i) => { const r = cases[i].result; const t = r && cases[i].speedKmh > 0 ? doubt(r) : null; return t ? [`${side(i)}: ${minus(t)}`] : []; });
  const delta = la && lb ? lb.downforce - la.downforce : null;
  const ga = cutOf(A.doc, A.stationY, A.pose);
  const gb = cutOf(B.doc, B.stationY, B.pose);
  return (
    <>
      <header className="panel-head"><h2>{tab === 'modes' ? 'Straight against Corner' : 'Right against left'}</h2></header>
      {compare.outdated && tab !== 'pins' && <div className="outdated"><p>The design has changed since this comparison.</p><button type="button" className="button" onClick={refreshCompare}>Compare again</button></div>}
      {delta !== null && la && lb ? (
        <>
          <div className="headline">
            <span className="big num" data-testid="compare-delta">{signed(delta, 1)}</span>
            <span>N/m section downforce, <b className="num" data-testid="compare-percent">{pct(la.downforce, lb.downforce)}</b></span>
          </div>
          <p className={Math.abs(delta) <= spread ? 'note warn' : 'note'}>
            {Math.abs(delta) <= spread ? `Inside the numerical spread of ±${spread.toFixed(1)} N/m. Treat these as equal.` : `Outside the numerical spread of ±${spread.toFixed(1)} N/m. Viscous effects are not modelled.`}
          </p>
        </>
      ) : <p className="note">{cases.some((c) => c.problem) ? 'A change in load needs a solution on both sides.' : 'Solving both sides'}</p>}
      {doubts.map((t) => <p key={t} className="pane-doubt" role="note" data-testid="compare-doubt">{t}</p>)}
      <table className="compare-table" data-testid="compare-table">
        <thead><tr><th scope="col">N/m</th><th scope="col"><i className="k-left" />{tab === 'modes' ? 'Corner' : tab === 'pins' ? 'A' : 'Left'}</th><th scope="col"><i className="k-right" />{tab === 'modes' ? 'Straight' : tab === 'pins' ? 'B' : 'Right'}</th><th scope="col">Change</th><th scope="col">%</th></tr></thead>
        <tbody>
          {rows.map((id) => {
            const a = la?.perElement.find((e) => e.id === id);
            const b = lb?.perElement.find((e) => e.id === id);
            return <tr key={id}><th scope="row">{label(id)}</th><td>{a ? fmt(a.downforce) : '…'}</td><td>{b ? fmt(b.downforce) : '…'}</td><td>{a && b ? signed(b.downforce - a.downforce) : ''}</td><td>{a && b ? pct(a.downforce, b.downforce) : ''}</td></tr>;
          })}
          <tr className="total"><th scope="row">Section</th><td>{la ? fmt(la.downforce) : '…'}</td><td>{lb ? fmt(lb.downforce) : '…'}</td><td>{delta !== null ? signed(delta) : ''}</td><td>{la && lb ? pct(la.downforce, lb.downforce) : ''}</td></tr>
          <tr><th scope="row">Coefficient</th><td>{la?.coefficient != null ? fmt(la.coefficient, 3) : ''}</td><td>{lb?.coefficient != null ? fmt(lb.coefficient, 3) : ''}</td><td>{la?.coefficient != null && lb?.coefficient != null ? signed(lb.coefficient - la.coefficient, 3) : ''}</td><td /></tr>
          {ga.gaps.map((g, i) => { const h = gb.gaps[i]; return h && <tr key={g.to}><th scope="row">Slot {i + 1}, mm</th><td>{fmt(g.gap, 2)}</td><td>{fmt(h.gap, h.gap < 100 ? 2 : 1)}</td><td>{signed(h.gap - g.gap, h.gap < 100 ? 2 : 1)}</td><td>{h.gap < 10 * g.gap ? `${signed(((h.gap - g.gap) / g.gap) * 100, 0)}%` : `${(h.gap / g.gap).toFixed(0)}×`}</td></tr>; })}
          {ga.cut.elements.slice(1).map((e) => { const o = gb.cut.elements.find((k) => k.elementId === e.elementId); return o && Math.abs(o.angle - e.angle) > 0.005 ? <tr key={`a${e.elementId}`}><th scope="row">{e.label}, °</th><td>{fmt(e.angle, 1)}</td><td>{fmt(o.angle, 1)}</td><td>{signed(o.angle - e.angle, 1)}</td><td /></tr> : null; })}
        </tbody>
      </table>
      <div className="group">
        <h3>{pairs.length ? 'Conditions differ' : 'Same conditions on both sides'}</h3>
        {pairs.length ? <div className="rows warn">{pairs.map(([l, a, b]) => <Row key={l} label={l}>{minus(a)} → {minus(b)}</Row>)}</div>
          : <div className="rows"><Row label="Station">Y {A.stationY} mm</Row><Row label="Speed">{A.speedKmh} km/h</Row><Row label="Air density">{A.rho} kg/m³</Row><Row label="Panels">{A.panels} per contour</Row></div>}
        {A.result && B.result && <div className="rows"><Row label="Numerical spread" title={`Change between ${A.panels / 2} and ${A.panels} panels per contour`}>±{(A.result.spread * 100).toFixed(2)}%, ±{(B.result.spread * 100).toFixed(2)}%</Row></div>}
      </div>
      {tab !== 'modes' && (
        <div className="group">
          <h3>Shape changes</h3>
          {shape.length ? <div className="rows">{shape.map((d) => <Row key={d.label} label={d.label}>{minus(d.a)} → {minus(d.b)}</Row>)}</div> : <p className="note">The two shapes are identical.</p>}
        </div>
      )}
      {tab === 'pins' && (
        <>
          <div className="button-pair">{(['A', 'B'] as const).map((k) => <button key={k} type="button" className="button" onClick={() => restorePin(k)}>Edit {k}</button>)}</div>
          <div className="button-pair">{(['A', 'B'] as const).map((k) => <button key={k} type="button" className="quiet-button" onClick={() => { unpin(k); showCompare('pins'); }}>Clear {k}</button>)}</div>
        </>
      )}
      <p className="note">Inviscid 2D flow through one cut. It gives no drag, no load for the whole wing, and nothing about the time the flaps take to move.</p>
      <div className="button-pair">
        <button type="button" className="button" disabled={!la || !lb} onClick={exportComparison}>Export CSV</button>
        {tab !== 'modes' && hasMotion(doc.assembly) && <button type="button" className="quiet-button" onClick={compareModes}>Compare modes</button>}
      </div>
    </>
  );
}
