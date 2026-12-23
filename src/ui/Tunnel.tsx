import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { evaluatedOf, get, set, shownRun, useStore } from '../store/store';
import { fit, setMode, setSpeed, setStation } from '../store/actions';
import { cutOf } from '../store/derived';
import { resolve } from '../store/effects';
import { resetScale, retryRun, searchRun, setFrame, setMap, setProbe, setRate, setScale, setSource, setUnit, step, stop, togglePlay, tunnelView } from '../store/tunnel';
import { rangeOf, speedOf, velocityIn, type VelocityField } from '../field/levels';
import { sameGeometry, type RunManifest } from '../field/manifest';
import { mapPosition, OVER, ratioScale, scaleCss, ticks, UNDER } from '../field/scale';
import { kmhToMs } from '../core/units';
import { sectionLoads } from '../solver/loads';
import { doubt } from '../solver/section';
import { clamp } from '../model/commands';
import { shortHash } from '../core/hash';
import { Icon, NumberField, Row, Segmented, Switch } from './controls';
import { LoadBars } from './Readout';
import { fmt, minus, poseName } from './format';
import { useCamera } from './view';

export const TUNNEL_HEAD = 40;
export const TUNNEL_DOCK = 72;
export const TRANSPORT = 40;

/** Free-stream speed in m/s, or null for a run without a physical speed. */
const useStage = () => {
  const s = useStore((q) => q);
  const run = shownRun(s);
  const source = s.tunnel.source;
  const field: VelocityField | null = source === 'run' ? (run ? s.tunnel.run.field : null) : s.section.status === 'ready' && s.speedKmh > 0 ? s.section.plane : null;
  return { s, run, source, field, y: run ? run.manifest.geometry.stationY : s.stationY, pose: run ? run.manifest.geometry.pose : s.pose, freestream: source === 'run' ? null : kmhToMs(s.speedKmh) };
};

export function TunnelStage() {
  const vp = useCamera();
  const { s, run, source, field, y, pose, freestream } = useStage();
  useEffect(() => { void searchRun(); }, []);
  const blank = !s.doc.assembly.elementOrder.length;
  if (!vp) return null;
  const { right } = vp.rig.insets;
  const { section } = s;
  const loads = source === 'steady' && section.status === 'ready' && section.result ? sectionLoads(section.result.unit, s) : null;
  const doubtful = loads && s.speedKmh > 0 && section.result ? doubt(section.result) : null;
  const message = source === 'run' ? s.tunnel.run.status === 'ready' ? null : <RunMessage /> : blank ? <><p>There is no wing to cut yet.</p><button type="button" className="button" onClick={() => setMode('design')}>Back to Design</button></>
    : section.status === 'rejected' || section.status === 'error' ? (
      <>
        <p>{section.message}</p>
        {section.nearestCleanY !== null ? <button type="button" className="button" onClick={() => setStation(section.nearestCleanY as number)}>Go to Y {minus(String(section.nearestCleanY))} mm</button>
          : section.status === 'error' && <button type="button" className="button" onClick={resolve}>Solve again</button>}
      </>
    ) : s.speedKmh === 0 ? <p>No flow at 0 km/h.</p> : null;
  return (
    <div className="tunnel" data-testid="tunnel" data-source={source}>
      <header className="tunnel-head" style={{ right }}>
        <p className="tunnel-title">
          <b>{run ? run.manifest.geometry.designName : s.doc.name}</b><span>{poseName(pose)}</span><span className="num">Y {fmt(y, 0)} mm</span>
          {source === 'steady' ? <span className="num">{fmt(s.speedKmh, 0)} km/h</span> : run && <span>Reynolds number <span className="num">{run.manifest.inlet.reynolds.toLocaleString('en')}</span></span>}
        </p>
        <Segmented compact label="Field" value={source} onChange={setSource} options={[{ value: 'steady', label: 'Steady section' }, { value: 'run', label: 'Time history' }]} />
        <div className="tunnel-load">
          {source === 'steady' && !blank && (loads
            ? doubtful ? <span className="doubtful" data-testid="tunnel-no-load" title={minus(doubtful)}>No reliable load, separation likely</span>
              : <span title="Pressure load of this 2D cut">Section downforce <b className="num" data-testid="tunnel-downforce">{fmt(loads.downforce, 1)}</b> N/m</span>
            : <span data-testid="tunnel-waiting">{section.status === 'solving' || section.status === 'stale' ? 'Solving' : section.status === 'rejected' ? 'No 2D load' : ''}</span>)}
        </div>
      </header>
      {message && <div className="stage-message full" style={{ right }}><div role="status">{message}</div></div>}
      {source === 'steady' && !blank && <StationGrip />}
      {field && <ProbeMark field={field} freestream={freestream} />}
      {run && <Transport run={run.manifest} />}
      <Dock field={field} freestream={freestream} />
    </div>
  );
}

function RunMessage() {
  const { run } = useStore((s) => s.tunnel);
  if (run.status === 'loading' || run.status === 'searching' || run.status === 'found') return <><p>Loading the stored run</p><progress value={run.progress} max={1} /></>;
  if (run.status === 'absent') return <><p>No time history is installed. Playback needs velocity snapshots from a viscous solver. The steady section has none.</p><button type="button" className="button" onClick={() => setSource('steady')}>Show the steady section</button></>;
  return <><p>{run.message || 'The stored run could not be opened.'}</p><button type="button" className="button" onClick={retryRun}>Try again</button></>;
}

/* ------------------------------------------------------------------ span */

/** Handle on the plane, dragged along the span. Hidden where the span points at the camera. */
function StationGrip() {
  const vp = useCamera();
  const y = useStore((s) => s.stationY);
  const doc = useStore((s) => s.doc);
  const drag = useRef<{ x: number; y: number; at: (y: number) => [number, number] } | null>(null);
  const [active, setActive] = useState(false);
  if (!vp || !vp.tunnel.group.visible) return null;
  const { cut } = cutOf(doc, y, 'corner');
  const first = cut.elements[0];
  if (!first) return null;
  let nose: [number, number] = [Infinity, 0];
  for (let i = 0; i < first.contour.length; i += 2) if (first.contour[i] < nose[0]) nose = [first.contour[i], first.contour[i + 1]];
  const at = (yy: number) => vp.project([nose[0] - 74, yy, nose[1]]);
  const p = at(y);
  const q = at(y + 100);
  const d: [number, number] = [(q[0] - p[0]) / 100, (q[1] - p[1]) / 100];
  const l = Math.hypot(d[0], d[1]);
  if (l < 0.12) return null;
  const angle = (Math.atan2(d[1], d[0]) * 180) / Math.PI;
  return (
    <button
      type="button" className={active ? 'station-grip active' : 'station-grip'} style={{ left: p[0], top: p[1] }} role="slider" aria-label="Plane position along the span"
      aria-valuenow={y} aria-valuemin={-Math.floor(doc.assembly.halfSpan) + 10} aria-valuemax={Math.floor(doc.assembly.halfSpan) - 10} aria-valuetext={`Y ${y} mm`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX - p[0], y: e.clientY - p[1], at }; setActive(true); }}
      onPointerMove={(e) => {
        const g = drag.current;
        if (!g) return;
        // The station whose handle is under the pointer. Perspective makes this a short iteration.
        let to = y;
        for (let k = 0; k < 6; k++) {
          const [a, b] = [g.at(to), g.at(to + 5)];
          const [dx, dy] = [(b[0] - a[0]) / 5, (b[1] - a[1]) / 5];
          to = clamp(to + ((e.clientX - g.x - a[0]) * dx + (e.clientY - g.y - a[1]) * dy) / (dx * dx + dy * dy), -1000, 1000);
        }
        setStation(to);
      }}
      onPointerUp={() => { drag.current = null; setActive(false); }} onPointerCancel={() => { drag.current = null; setActive(false); }}
      onKeyDown={(e) => { const k = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]; if (k) { e.preventDefault(); setStation(y + k * (e.shiftKey ? 1 : 10)); } }}
    >
      <svg width="44" height="44" viewBox="-22 -22 44 44" aria-hidden="true"><g transform={`rotate(${angle.toFixed(1)})`}><path className="halo" d="M-15 0H15M-10 -5l-5 5 5 5M10 -5l5 5-5 5" /><path d="M-15 0H15M-10 -5l-5 5 5 5M10 -5l5 5-5 5" /></g></svg>
      <span className="num">Y {fmt(y, 0)}</span>
    </button>
  );
}

/* ----------------------------------------------------------------- probe */

function ProbeMark({ field, freestream }: { field: VelocityField; freestream: number | null }) {
  const vp = useCamera();
  const probe = useStore((s) => s.tunnel.probe);
  const y = useStore((s) => shownRun(s)?.manifest.geometry.stationY ?? s.stationY);
  // The numbers of a run change in place with the snapshot.
  useStore((s) => s.tunnel.frame);
  const drag = useRef(false);
  const behind = useRef(false);
  if (!vp || !probe) return null;
  const [x, z] = probe;
  const [px, py] = vp.project([x, y, z]);
  if (!vp.moving_ && !drag.current) behind.current = vp.hidden(x, z);
  const { left, right, top, bottom } = vp.rig.insets;
  if (px < left || px > vp.rig.width - right || py < top || py > vp.rig.height - bottom) return null;
  const v = velocityIn(field, x, z);
  const flip = px > vp.rig.width - right - 220;
  return (
    <>
      <button
        type="button" className={behind.current ? 'field-probe behind' : 'field-probe'} style={{ left: px, top: py }} aria-label="Velocity probe. Arrow keys move it, Delete removes it."
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = true; }}
        onPointerMove={(e) => { if (!drag.current) return; const p = vp.planePoint(e.clientX, e.clientY); if (p) setProbe(p); }}
        onPointerUp={() => { drag.current = false; setProbe([...get().tunnel.probe ?? probe]); }} onPointerCancel={() => { drag.current = false; }}
        onKeyDown={(e) => {
          const k = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[e.key];
          if (k) { e.preventDefault(); e.stopPropagation(); const by = e.shiftKey ? 1 : 5; setProbe([x + k[0] * by, z + k[1] * by]); }
          if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); setProbe(null); }
        }}
      ><i /></button>
      <div className="field-tip" style={flip ? { right: vp.rig.width - px + 16, top: py - 22 } : { left: px + 16, top: py - 22 }} role="status" data-testid="field-probe" data-x={x.toFixed(3)} data-z={z.toFixed(3)} data-ratio={v ? speedOf(v).toFixed(5) : ''}>
        {v ? <b className="num">{freestream === null ? `${speedOf(v).toFixed(3)} × inlet` : `${(speedOf(v) * freestream).toFixed(1)} m/s`}</b> : <b>No data here</b>}
        <span className="num">{v && freestream !== null ? `V/U∞ ${speedOf(v).toFixed(3)}, ` : ''}XR {fmt(x, 0)}, Z {fmt(z, 0)}</span>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ dock */

function Dock({ field, freestream }: { field: VelocityField | null; freestream: number | null }) {
  const { tunnel, stationY, section, doc, inspectorOpen } = useStore((s) => s);
  const vp = useCamera();
  const run = tunnel.source === 'run';
  const loaded = useStore(shownRun);
  const own = useSameGeometry(loaded?.manifest ?? null);
  const scale = tunnel.scale[tunnel.source];
  const ratio = ratioScale(scale, freestream ?? 1);
  const unit = scale.unit === 'ms' && freestream ? freestream : 1;
  // For a run the peak is that of all its snapshots, so the note stays the same while it plays.
  const range = useMemo(() => (loaded ? { max: loaded.peak } : field && !run ? rangeOf(field) : null), [field, run, loaded]);
  const peak = range && range.max > ratio.hi;
  const reach = Math.floor(doc.assembly.halfSpan) - 10;
  const number = (v: number) => (scale.unit === 'ms' ? fmt(v, v >= 100 || Number.isInteger(v) ? 0 : 1) : fmt(v, 2).replace(/0$/, '').replace(/\.0$/, ''));
  const right = vp?.rig.insets.right ?? 0;
  return (
    <footer className={inspectorOpen ? 'tunnel-dock narrow' : 'tunnel-dock'} style={{ right }}>
      <div className="tunnel-name">
        <b>Velocity magnitude</b>
        {run ? <span>Relative to inlet speed</span> : <Segmented compact label="Velocity unit" value={scale.unit} onChange={setUnit} options={[{ value: 'ms', label: 'm/s' }, { value: 'ratio', label: 'V/U∞' }]} />}
      </div>
      <div className="tunnel-legend" data-testid="tunnel-legend" data-lo={ratio.lo.toFixed(4)} data-hi={ratio.hi.toFixed(4)}>
        <span className="bar">
          {ratio.lo > 0 && <i className="cap low" style={{ borderRightColor: UNDER }} />}
          <i className="ramp" style={{ background: scaleCss(tunnel.map, ratio.lo, ratio.hi) }} />
          <i className="cap high" style={{ borderLeftColor: OVER }} title="Faster than the scale" />
          {ratio.lo < 1 && ratio.hi > 1 && <i className="free" style={{ left: `${((1 - ratio.lo) / (ratio.hi - ratio.lo)) * 100}%` }} title="Free stream" />}
        </span>
        <span className="ticks num">{ticks(scale.lo, scale.hi, 5).map((t) => <b key={t} style={{ left: `${((t - scale.lo) / (scale.hi - scale.lo)) * 100}%` }}>{number(t)}</b>)}</span>
      </div>
      <p className="tunnel-clip" data-testid="tunnel-clip" title={run ? 'Fastest stored value of all snapshots.' : 'Fastest sample on the plane. The surface itself can be faster.'}>
        {peak ? <><i style={{ background: OVER }} />Above scale, peak <span className="num">{number(range.max * unit)}{scale.unit === 'ms' ? ' m/s' : ''}</span></> : range ? <>Peak <span className="num">{number(range.max * unit)}{scale.unit === 'ms' ? ' m/s' : ''}</span></> : null}
      </p>
      <p className="tunnel-scope">
        {run ? loaded && <>2D viscous flow, low Reynolds number<br /><span className={own ? undefined : 'warn'} data-testid="run-design" data-own={own}>{own ? 'One cut of a frozen design' : `Frozen ${loaded.manifest.geometry.designName}, not your wing`}</span></> : <>Steady inviscid section{section.status === 'ready' && field && !section.planeDone ? ', refining' : ''}<br />One cut, no viscous wake</>}
      </p>
      {!run && <label className="tunnel-station"><span>Span <b className="num">Y {fmt(stationY, 0)}</b></span>
        <input type="range" className="range" aria-label="Station along the span" min={-reach} max={reach} step={5} value={stationY} onChange={(e) => setStation(Number(e.target.value))} /></label>}
      <div className="tunnel-views" role="group" aria-label="View">
        <button type="button" className="quiet-button" title="4" aria-pressed={tunnel.view === 'oblique'} onClick={() => tunnelView('oblique')}>Oblique</button>
        <button type="button" className="quiet-button" title="2" aria-pressed={tunnel.view === 'side'} onClick={() => tunnelView('side')}>Side</button>
        <button type="button" className="quiet-button" title="F" onClick={fit}>Fit</button>
        <button type="button" className="tool" aria-label={inspectorOpen ? 'Fold inspector' : 'Open inspector'} aria-pressed={inspectorOpen} onClick={() => set({ inspectorOpen: !inspectorOpen })}><Icon name="inspector" /></button>
      </div>
    </footer>
  );
}

/* ------------------------------------------------------------- transport */

function Transport({ run }: { run: RunManifest }) {
  const { frame, playing, rate } = useStore((s) => s.tunnel);
  const vp = useCamera();
  const n = run.time.values.length;
  const t = run.time.values[frame];
  return (
    <div className="transport" style={{ right: vp?.rig.insets.right ?? 0 }}>
      <button type="button" className="tool" aria-label="Previous snapshot" onClick={() => step(-1)}><Icon name="back" /></button>
      <button type="button" className="tool" aria-label={playing ? 'Pause, Space' : 'Play, Space'} onClick={togglePlay}><Icon name={playing ? 'pause' : 'play'} /></button>
      <button type="button" className="tool" aria-label="Next snapshot" onClick={() => step(1)}><Icon name="forward" /></button>
      <input type="range" className="range" aria-label="Snapshot" min={0} max={n - 1} step={1} value={frame} aria-valuetext={`Snapshot ${frame + 1} of ${n}, step ${run.time.steps[frame]}`}
        onPointerDown={stop} onChange={(e) => { stop(); setFrame(Number(e.target.value)); }} />
      <span className="num" data-testid="run-time" data-frame={frame} data-step={run.time.steps[frame]} title="Chord lengths of inlet flow since the start of the calculation. The run has no physical seconds.">t* {t.toFixed(2)}</span>
      <span className="faint num">{frame + 1}/{n}, step {run.time.steps[frame].toLocaleString('en')}</span>
      <Segmented compact label="Playback speed" value={rate} onChange={setRate} options={[{ value: 0.25, label: '¼×' }, { value: 0.5, label: '½×' }, { value: 1, label: '1×' }, { value: 2, label: '2×' }]} />
    </div>
  );
}

/* ------------------------------------------------------------- inspector */

function ScalePanel() {
  const { tunnel, speedKmh } = useStore((s) => s);
  const run = tunnel.source === 'run';
  const scale = tunnel.scale[tunnel.source];
  const unit = scale.unit === 'ms' ? 'm/s' : run ? '× inlet' : '× U∞';
  const digits = scale.unit === 'ms' ? 1 : 2;
  const free = scale.unit === 'ms' ? kmhToMs(speedKmh) : 1;
  return (
    <section className="group">
      <header className="panel-head"><h2>Colour scale</h2><button type="button" className="quiet-button" onClick={resetScale}>Reset</button></header>
      <div className="fields">
        <NumberField label="From" unit={unit} digits={digits} step={scale.unit === 'ms' ? 5 : 0.1} value={scale.lo} onCommit={(lo) => setScale({ lo })} />
        <NumberField label="To" unit={unit} digits={digits} step={scale.unit === 'ms' ? 5 : 0.1} value={scale.hi} onCommit={(hi) => setScale({ hi })} />
      </div>
      <Segmented label="Colours" value={tunnel.map} onChange={setMap} options={[{ value: 'speed', label: 'Wind tunnel' }, { value: 'uniform', label: 'Uniform steps' }]} />
      <p className="note">{tunnel.map === 'speed' && mapPosition('speed', 1, scale.lo / free, scale.hi / free) === 0.5 ? 'Green is the free stream. ' : ''}The scale stays as set for every position, station and snapshot. White is faster than the scale.</p>
    </section>
  );
}

export function TunnelPanel() {
  const s = useStore((q) => q);
  const run = s.tunnel.source === 'run';
  return (
    <>
      <header className="panel-head"><h2>{run ? 'Time history' : 'Steady section'}</h2></header>
      {run ? s.tunnel.run.manifest ? <RunPanel m={s.tunnel.run.manifest} /> : <p className="note">No stored run is open.</p> : <SteadyPanel />}
      <ScalePanel />
      <section className="group"><Switch label="Show mounts" checked={s.tunnel.mounts} onChange={(mounts) => set((q) => ({ tunnel: { ...q.tunnel, mounts } }))} hint="Mounts take no part in the 2D cut" /></section>
    </>
  );
}

function SteadyPanel() {
  const s = useStore((q) => q);
  const r = s.section.status === 'ready' ? s.section.result : null;
  const loads = r && sectionLoads(r.unit, s);
  const doubtful = r && s.speedKmh > 0 ? doubt(r) : null;
  const nodes = s.section.plane?.levels.reduce((a, l) => a + l.nx * l.nz, 0);
  return (
    <>
      <div className="fields">
        <NumberField label="Speed" unit="km/h" digits={0} step={10} value={s.speedKmh} onCommit={setSpeed} />
        <NumberField label="Station Y" unit="mm" digits={0} step={10} value={s.stationY} onCommit={setStation} />
      </div>
      {r && loads && !doubtful && s.speedKmh > 0 && <LoadBars result={r} loads={loads} />}
      {r && (
        <div className="rows">
          <Row label="Section downforce">{doubtful ? 'Not shown' : loads ? `${fmt(loads.downforce, 1)} N/m` : '…'}</Row>
          {r.gaps.map((g, i) => <Row key={g.to} label={i ? 'Second slot' : 'First slot'}>{fmt(g.gap, 2)} mm</Row>)}
          <Row label="Panels">{r.solution.n}</Row>
          {nodes && s.section.plane && <Row label="Field samples" title="Each is a direct evaluation of the solved flow">{nodes.toLocaleString('en')}<em>finest {fmt(s.section.plane.levels[s.section.plane.levels.length - 1].step, 2)} mm</em></Row>}
        </div>
      )}
      {doubtful && <p className="note warn">{minus(doubtful)}</p>}
      <p className="note">Speeds come from the coupled 2D solution of this cut. It is steady and has no viscosity, so there is no wake, no separation and no drag here. It is not a load for the whole wing.</p>
    </>
  );
}

const sci = (v: number) => { const [a, b] = v.toExponential(1).split('e'); return <>{a} × 10<sup>{minus(String(Number(b)))}</sup></>; };

/** Whether the working design has exactly the cut a run was solved for. */
function useSameGeometry(m: RunManifest | null): boolean {
  const doc = useStore((s) => s.doc);
  return useMemo(() => !!m && doc.assembly.elementOrder.length > 0 && sameGeometry(m, evaluatedOf(doc)), [doc, m]);
}

function RunPanel({ m }: { m: RunManifest }) {
  const { frame } = useStore((s) => s.tunnel);
  const same = useSameGeometry(m);
  const t = m.time.values[frame];
  const d = m.diagnostics;
  const net = Math.max(...d.netFlow.map(Math.abs));
  const spread = 100 * Math.max(...d.sensitivity.map((q) => Math.abs(q.downforce / d.sensitivity[0].downforce - 1)));
  return (
    <>
      <p className={same ? 'note' : 'note warn'} data-testid="run-match" data-same={same}>{same ? `Your wing has exactly this cut in ${poseName(m.geometry.pose)}.` : `This is the frozen ${m.geometry.designName}, not your working design. The flow belongs only to the shape shown here.`}</p>
      <div className="rows">
        <Row label="Position">{poseName(m.geometry.pose)}, Y {fmt(m.geometry.stationY, 0)} mm</Row>
        <Row label="Reynolds number" title={`Inlet speed × ${m.inlet.referenceLengthMm} mm ÷ viscosity`}>{m.inlet.reynolds.toLocaleString('en')}</Row>
        <Row label="Solver">{m.solver.name}<em>{m.solver.version}</em></Row>
        <Row label="Cells">{m.mesh.cells.toLocaleString('en')}</Row>
        <Row label="Cells across the slots">{m.mesh.cellsAcrossSlots.map((c) => c.toFixed(0)).join(' and ')}</Row>
        <Row label="Boundaries" title="Distance from the wing, in chord lengths">{m.boundaries.upstream} ahead, {m.boundaries.downstream} behind, {m.boundaries.side} to each side</Row>
        <Row label="Time step" title={`Largest Courant number while recording: ${d.courantMax}`}>{m.time.timeStep} L/U</Row>
        <Row label="Start-up left out">t* below {fmt(m.time.excludedBefore, 0)}</Row>
        <Row label="Geometry">{shortHash(m.geometry.cutHash)}</Row>
      </div>
      <History title="Force coefficients" note="On the 451 mm reference chord. Not a load at road speed." now={t} series={[{ name: 'Downforce', t: d.forceTime, v: d.downforce, className: 'ink' }, { name: 'Drag', t: d.forceTime, v: d.drag, className: 'dim' }]} from={m.time.values[0]} to={m.time.values[m.time.values.length - 1]} />
      <History log title="Mass error" note={<>Sum of the local continuity errors, on a logarithmic axis. The net flow through the boundary {net > 0 ? <>stays within {sci(net)} of the inlet flow</> : <>is zero to the eight digits the solver writes</>}.</>} now={t} series={[{ name: 'Mass error', t: d.time, v: d.continuity, className: 'ink' }]} from={m.time.values[0]} to={m.time.values[m.time.values.length - 1]} />
      <section className="group">
        <h3>Sensitivity</h3>
        <table className="compare-table">
          <thead><tr><th>Run</th><th>Downforce</th><th>Drag</th><th>f L/U</th></tr></thead>
          <tbody>{d.sensitivity.map((q) => <tr key={q.name} title={`${q.change}. Downforce varies by ±${fmt(q.swing, 3)} (rms). ${q.cells.toLocaleString('en')} cells, step ${q.timeStep}, domain ${q.domain}`}><th>{q.name}</th><td>{fmt(q.downforce, 3)}</td><td>{fmt(q.drag, 3)}</td><td>{q.frequency === null ? 'none' : fmt(q.frequency, 3)}</td></tr>)}</tbody>
        </table>
        {spread > 0 && <p className="note" data-testid="run-spread">The mean downforce of these runs differs by up to {fmt(spread, 1)} %. Read the forces as indications only.</p>}
      </section>
      <ul className="limits">{m.limits.map((l) => <li key={l} className="note">{l}</li>)}</ul>
    </>
  );
}

/** Small time plot. The marker is the snapshot on screen, and the lighter part is what can be played. */
function History({ title, note, series, now, from, to, log }: { title: string; note: ReactNode; now: number; from: number; to: number; log?: boolean; series: { name: string; t: number[]; v: number[]; className: string }[] }) {
  const [at, setAt] = useState<number | null>(null);
  const [W, H] = [264, 84];
  const all = series.flatMap((s) => s.v).filter((v) => !log || v > 0);
  const t1 = Math.max(...series.map((s) => s.t[s.t.length - 1]));
  const t0 = Math.min(...series.map((s) => s.t[0]));
  const lo = log ? Math.floor(Math.log10(Math.min(...all))) : Math.min(0, ...all);
  const hi = log ? Math.ceil(Math.log10(Math.max(...all))) : Math.ceil(Math.max(...all) * 4) / 4;
  const X = (t: number) => ((t - t0) / (t1 - t0)) * W;
  const Y = (v: number) => H - (((log ? Math.log10(Math.max(v, 10 ** lo)) : v) - lo) / (hi - lo)) * H;
  const near = (s: { t: number[] }, t: number) => { let k = 0; while (k < s.t.length - 1 && Math.abs(s.t[k + 1] - t) <= Math.abs(s.t[k] - t)) k++; return k; };
  const shown = at ?? now;
  return (
    <section className="group history">
      <header><h3>{title}</h3><span className="num">t* {shown.toFixed(2)}</span></header>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title} against time`} onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(clamp(t0 + ((e.clientX - r.left) / r.width) * (t1 - t0), t0, t1)); }} onPointerLeave={() => setAt(null)}>
          <rect className="playable" x={X(from)} y={0} width={Math.max(1, X(Math.min(to, t1)) - X(from))} height={H} />
          <path className="axis" d={`M0 0H${W}M0 ${H}H${W}`} />
          {series.map((s) => <polyline key={s.name} className={s.className} points={s.t.map((t, i) => `${X(t).toFixed(1)},${Y(s.v[i]).toFixed(1)}`).join(' ')} />)}
          <line className="now" x1={X(shown)} x2={X(shown)} y1={0} y2={H} />
        </svg>
        <span className="top">{log ? <>10<sup>{minus(String(hi))}</sup></> : hi}</span><span className="low">{log ? <>10<sup>{minus(String(lo))}</sup></> : lo}</span>
      </div>
      <p className="span"><span>t* {t0.toFixed(0)}</span><span style={{ left: `${(X(from) / W) * 100}%` }}>recorded {from.toFixed(0)} to {to.toFixed(0)}</span></p>
      <ul>{series.map((s) => { const v = s.v[near(s, shown)]; return <li key={s.name}>{series.length > 1 && <i className={s.className} />}{s.name}<span>{log ? sci(v) : fmt(v, 3)}</span></li>; })}</ul>
      <p className="note">{note}</p>
    </section>
  );
}
