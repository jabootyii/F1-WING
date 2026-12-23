import { useMemo } from 'react';
import { set, shownDoc, useStore } from '../store/store';
import { setSpeed, setStation } from '../store/actions';
import { cutOf } from '../store/derived';
import { knownResult, resolve } from '../store/effects';
import { hasMotion, isWingElement, findPart } from '../model/document';
import { rotateContour } from '../geometry/motion';
import { centreOfPressure, REFERENCE_CHORD_MM, sectionLoads, type SectionLoads } from '../solver/loads';
import { doubt, type SectionResult } from '../solver/section';
import { Icon, NumberField, Row } from './controls';
import { ARROW, contourPath, fmt, loadScale, minus, percent, poseName, signed } from './format';
import { useCamera } from './view';

/** Signed contribution of each element on a scale that does not change between results. */
export function LoadBars({ result, loads }: { result: SectionResult; loads: SectionLoads }) {
  const scale = loadScale(Math.max(...loads.perElement.map((e) => Math.abs(e.downforce))));
  const lifting = loads.perElement.some((e) => e.downforce < 0);
  const zero = lifting ? 34 : 0;
  return (
    <div className="loads" title={`Bars are drawn to a fixed scale of ${scale} N/m. Lift is amber and points left.`}>
      {loads.perElement.map((e, i) => {
        const w = (Math.abs(e.downforce) / scale) * (100 - zero);
        return (
          <div key={e.id} className="load" data-testid={`load-${e.id}`}>
            <span>{result.elements[i].label}</span>
            <i><b style={{ left: `${e.downforce < 0 ? Math.max(0, zero - w) : zero}%`, width: `${Math.min(w, e.downforce < 0 ? zero : 100 - zero)}%` }} className={e.downforce < 0 ? 'neg' : ''} />{lifting && <s style={{ left: `${zero}%` }} />}</i>
            <span className="num">{signed(e.downforce, 1)}</span>
          </div>
        );
      })}
    </div>
  );
}

const WAITING = { idle: 'Not solved', solving: 'Solving', stale: 'Solving', ready: '', rejected: '', error: '' } as const;

/** Persistent summary of the solved cut. Old values disappear as soon as they stop matching the design. */
export function Readout() {
  const vp = useCamera();
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const { section, stationY, pose, speedKmh, rho, panels, readoutOpen: open } = s;
  const { cut, gaps } = useMemo(() => cutOf(doc, stationY, pose), [doc, stationY, pose]);
  const result = section.status === 'ready' && s.scrub === null ? section.result : null;
  const loads = useMemo(() => (result ? sectionLoads(result.unit, { speedKmh, rho }) : null), [result, speedKmh, rho]);
  if (!vp || s.overlay || !doc.assembly.elementOrder.length) return null;
  const other = pose === 'corner' ? 'straight' : 'corner';
  const twin = loads && hasMotion(doc.assembly) ? knownResult(s.doc, stationY, other, panels) : null;
  const twinLoads = twin && sectionLoads(twin.unit, { speedKmh, rho });
  const change = twinLoads && loads ? (pose === 'corner' ? percent(loads.downforce, twinLoads.downforce, loads.q, REFERENCE_CHORD_MM) : percent(twinLoads.downforce, loads.downforce, loads.q, REFERENCE_CHORD_MM)) : null;
  const own = result && speedKmh > 0 ? doubt(result) : null;
  const doubtful = own ?? (twin && speedKmh > 0 && doubt(twin) ? `${poseName(other)}: ${doubt(twin)}` : null);
  const both = !!twinLoads && !!loads && twinLoads.downforce > 0 && loads.downforce > 0;
  const fallen = section.status === 'rejected' || section.status === 'error';
  const flap = cut.elements[1];
  const waiting = s.scrub !== null ? 'Between positions' : s.draft && s.draft !== s.doc ? 'Solves on release' : WAITING[section.status];
  return (
    <section className={`readout${fallen ? ' fallen' : ''}${s.mode === 'section' || s.tool === 'mechanism' ? ' wide' : ''}`} style={{ left: vp.rig.insets.left + 14 }} aria-label="Section readout" data-testid="readout" data-status={section.status}>
      <div className="readout-state"><p className="readout-line"><b>{poseName(pose)}</b><span className="num">{fmt(speedKmh, 0)} km/h</span><span className="num">Y {fmt(stationY, 0)} mm</span></p>
      <p className="readout-line"><span>Primary gap <b className="num" data-testid="readout-gap">{gaps[0] ? `${fmt(gaps[0].gap, 1)} mm` : 'none'}</b></span><span>Flap angle <b className="num" data-testid="readout-flap">{flap ? `${fmt(flap.angle, 1)}°` : 'none'}</b></span></p></div>
      {fallen && s.scrub === null ? (
        <div className="readout-problem" role="status">
          <p>{section.message}</p>
          {section.nearestCleanY !== null
            ? <button type="button" className="button" onClick={() => setStation(section.nearestCleanY as number)}>Go to Y {minus(String(section.nearestCleanY))} mm</button>
            : section.status === 'error' && <button type="button" className="button" onClick={resolve}>Solve again</button>}
        </div>
      ) : (
        <div className="readout-load">
          <span className="readout-label">SECTION DOWNFORCE</span>
          {loads
            ? <span className="readout-value"><b className="num" data-testid="section-downforce">{fmt(loads.downforce, 1)}</b> N/m</span>
            : <span className="readout-value waiting" data-testid="readout-waiting">{waiting}</span>}
          {twinLoads && <span className="readout-twin">{poseName(other)} <span className="num">{fmt(twinLoads.downforce, 1)} N/m</span>{change !== null && <span className="readout-change">{both ? <><span className="num">{fmt(Math.abs(change), 1)}%</span> {change < 0 ? 'less' : 'more'} in Straight</> : <>Corner to Straight <span className="num">{signed(change, 1)}%</span></>}</span>}</span>}
        </div>
      )}
      {doubtful && !fallen && <p className="readout-doubt" role="note" data-testid="readout-doubt">{minus(doubtful)}</p>}
      <button type="button" className="readout-more" aria-expanded={open} onClick={() => set({ readoutOpen: !open })}><Icon name={open ? 'up' : 'down'} />{open ? 'Less' : 'Details'}</button>
      {open && (
        <div className="readout-details">
          {loads && result && <LoadBars result={result} loads={loads} />}
          <div className="rows">
            <Row label="Section coefficient">{loads ? (loads.coefficient === null ? 'undefined' : fmt(loads.coefficient, 4)) : '…'}</Row>
            <Row label="Reference chord" title="Fixed for every design, so coefficients can be compared">{REFERENCE_CHORD_MM} mm</Row>
            <Row label="Arrow scale">10 mm for 100 N/m</Row>
          </div>
          <div className="fields">
            <NumberField label="Speed" unit="km/h" digits={0} step={10} value={speedKmh} onCommit={setSpeed} />
            <NumberField label="Station Y" unit="mm" digits={0} step={10} value={stationY} onCommit={setStation} />
          </div>
          <p className="note">Inviscid 2D flow through this cut. No drag, and not a load for the whole wing.</p>
        </div>
      )}
    </section>
  );
}

/** Arrow geometry in model millimetres: where it starts, and its signed length. */
export function arrowOf(r: SectionResult, downforce: number): { x: number; z: number; length: number } | null {
  const x = centreOfPressure(r.solution);
  if (x === null || Math.abs(downforce) < 1) return null;
  const down = downforce > 0;
  let z = down ? Infinity : -Infinity;
  for (const e of r.elements) for (let i = 0; i < e.contour.length; i += 2) if (Math.abs(e.contour[i] - x) < 45) z = down ? Math.min(z, e.contour[i + 1]) : Math.max(z, e.contour[i + 1]);
  if (!Number.isFinite(z)) return null;
  return { x, z: z + (down ? -7 : 7), length: downforce * ARROW };
}

/** The solved cut on the model, and its load as an arrow. One scale for every design and view. */
export function LoadArrow() {
  const vp = useCamera();
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const { cut } = useMemo(() => cutOf(doc, s.stationY, 'corner'), [doc, s.stationY]);
  if (!vp || s.overlay || !doc.assembly.elementOrder.length || s.mode === 'compare') return null;
  const y = s.stationY;
  const at = (x: number, z: number) => vp.project([x, y, z]);
  const angle = vp.poseAngle;
  const r = s.section.status === 'ready' && s.scrub === null ? s.section.result : null;
  const loads = r && sectionLoads(r.unit, s);
  const a = r && loads ? arrowOf(r, loads.downforce) : null;
  const floor = vp.rig.height - vp.rig.insets.bottom - 26;
  let arrow = null;
  if (a && loads && r?.manifest.stationY === y) {
    const p = at(a.x, a.z);
    const q = at(a.x, a.z - a.length);
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (l > 2) {
      // An arrow that would leave the view is shortened and carries a break mark. Its label keeps the value.
      const k = q[1] > floor && q[1] > p[1] ? Math.max(0.15, (floor - p[1]) / (q[1] - p[1])) : 1;
      const e: [number, number] = [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
      const [dx, dy] = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
      const head = Math.min(9, l * 0.45);
      const m = [(p[0] + e[0]) / 2, (p[1] + e[1]) / 2];
      const d = `M${p[0]} ${p[1]}L${e[0] - dx * head * 0.8} ${e[1] - dy * head * 0.8}`;
      const tip = `M${e[0]} ${e[1]}L${e[0] - dx * head - dy * head * 0.55} ${e[1] - dy * head + dx * head * 0.55}L${e[0] - dx * head + dy * head * 0.55} ${e[1] - dy * head - dx * head * 0.55}Z`;
      arrow = (
        <g className={loads.downforce < 0 ? 'load-arrow lift' : 'load-arrow'} data-testid="load-arrow" data-mm={Math.abs(a.length).toFixed(2)}>
          <path className="halo" d={d} /><path className="halo" d={tip} />
          <path className="shaft" d={d} /><path className="head" d={tip} />
          {k < 1 && <path className="break" d={`M${m[0] - 6} ${m[1] + 2}l12 -4M${m[0] - 6} ${m[1] + 7}l12 -4`} />}
          <text x={e[0] + 11} y={e[1] - 1}>{fmt(loads.downforce, 0)} N/m</text>
        </g>
      );
    }
  }
  return (
    <svg className="section-overlay arrow-layer" width={vp.rig.width} height={vp.rig.height} aria-hidden="true">
      {s.mode === 'design' && cut.elements.map((e) => {
        const part = findPart(doc, e.elementId);
        const moving = part && isWingElement(part) && part.movableInboard && Math.abs(y) <= doc.assembly.motion.movableToAbsY;
        return <path key={e.elementId} className="solved-cut" d={contourPath(moving ? rotateContour(doc.assembly.motion, angle, e.contour) : e.contour, at)} />;
      })}
      {arrow}
    </svg>
  );
}
