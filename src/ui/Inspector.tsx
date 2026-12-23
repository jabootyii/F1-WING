import { useMemo } from 'react';
import { evaluatedOf, set, shownDoc, useStore, type PanelCount, type Pin } from '../store/store';
import { edit, isolate, newFromSeed, notify, pin, restorePin, select, setSpeed, setStation, unpin } from '../store/actions';
import { findPart, isWingElement, type StationKey } from '../model/document';
import { describeDifferences, readDip, readParam, resetElement, setCentreDip, setElementParam, setTipRise, type EditScope } from '../model/commands';
import { findDefects, guideChecks, slotGaps } from '../geometry/checks';
import { sectionLoads, type SectionLoads } from '../solver/loads';
import type { SectionResult } from '../solver/section';
import { Icon, NumberField, Row, Segmented, Switch } from './controls';
import { shortHash } from '../core/hash';

const minus = (s: string) => s.replace('-', '−');
export const fmt = (v: number, d = 1) => minus((Object.is(v, -0) ? 0 : v).toFixed(d));
const signed = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;

/* ------------------------------------------------------------------ design */

function ElementPanel({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const { scope, keepSlots, isolatedId, mode } = useStore((s) => s);
  const part = findPart(doc, id);
  if (!part) return null;
  if (!isWingElement(part)) return <FixedPartPanel id={id} />;
  const put = (key: StationKey, k = 1) => (v: number) => edit((d) => setElementParam(d, id, key, v / k, { scope, keepSlots }));
  const val = (key: StationKey) => readParam(doc, id, key, scope);
  const last = doc.assembly.elementOrder.at(-1) === id;
  return (
    <>
      <header className="panel-head">
        <h2>{part.name}</h2>
        {mode === 'design' && <button type="button" className="quiet-button" onClick={() => isolate(isolatedId === id ? null : id)}>{isolatedId === id ? 'Show all' : 'Isolate'}</button>}
      </header>
      <Segmented<EditScope> label="Edit scope" value={scope} onChange={(v) => set({ scope: v })}
        options={[{ value: 'span', label: 'Full span' }, { value: 'centre', label: 'Centre' }, { value: 'tip', label: 'Tips' }]} />
      <div className="fields">
        <NumberField label="Chord" unit="mm" value={val('chord')} onCommit={put('chord')} />
        <NumberField label="Incidence" unit="°" digits={2} step={0.5} value={val('incidence')} onCommit={put('incidence')} />
        <NumberField label="Camber" unit="%" digits={2} step={0.25} value={val('camber') * 100} onCommit={put('camber', 100)} />
        <NumberField label="Thickness" unit="%" digits={2} step={0.25} value={val('thickness') * 100} onCommit={put('thickness', 100)} />
        <NumberField label="Offset X" unit="mm" digits={2} step={0.5} value={val('dx')} onCommit={put('dx')} />
        <NumberField label="Offset Z" unit="mm" digits={2} step={0.5} value={val('dz')} onCommit={put('dz')} />
      </div>
      {!last && <Switch label="Keep downstream slots" checked={keepSlots} onChange={(v) => set({ keepSlots: v })} hint="Later flaps follow this trailing edge" />}
      {part.role === 'mainplane' && <SpinePanel />}
      <button type="button" className="quiet-button wide" onClick={() => edit((d) => resetElement(d, id))}>Reset {part.name.toLowerCase()} to RW-01</button>
    </>
  );
}

function FixedPartPanel({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const isolatedId = useStore((s) => s.isolatedId);
  const part = findPart(doc, id);
  if (!part) return null;
  return (
    <>
      <header className="panel-head">
        <h2>{part.name}</h2>
        <button type="button" className="quiet-button" onClick={() => isolate(isolatedId === id ? null : id)}>{isolatedId === id ? 'Show all' : 'Isolate'}</button>
      </header>
      <div className="rows">
        {part.kind === 'endplate' && <><Row label="Inner face">Y {fmt(part.side * part.innerY, 0)} mm</Row><Row label="Thickness">{fmt(part.thickness)} mm</Row><Row label="Edge">{fmt(part.edgeThickness)} mm</Row></>}
        {part.kind === 'pylon' && <><Row label="Station">Y {fmt(part.y, 0)} mm</Row><Row label="Mount">Mainplane, {fmt(part.mount.chordFraction * 100, 0)}% chord</Row></>}
        {part.kind === 'pivot' && <><Row label="Axis">XR {fmt(doc.assembly.motion.axisX, 0)}, Z {fmt(doc.assembly.motion.axisZ, 0)}</Row><Row label="Straight angle">{fmt(doc.assembly.motion.straightAngle, 0)}°</Row></>}
      </div>
      <p className="note">Fixed in this build. It follows the profiles it is mounted to.</p>
    </>
  );
}

function SpinePanel() {
  const doc = useStore(shownDoc);
  return (
    <div className="group">
      <h3>Whole wing</h3>
      <div className="fields">
        <NumberField label="Centre dip" unit="mm" value={readDip(doc)} onCommit={(v) => edit((d) => setCentreDip(d, v))} />
        <NumberField label="Tip rise" unit="mm" value={doc.assembly.spine.tipRise} onCommit={(v) => edit((d) => setTipRise(d, v))} />
      </div>
    </div>
  );
}

function Slots() {
  const doc = useStore(shownDoc);
  const { pose, stationY, mode } = useStore((s) => s);
  const y = mode === 'section' ? stationY : 0;
  const gaps = useMemo(() => slotGaps(evaluatedOf(doc), y, pose), [doc, y, pose]);
  const name = (id: string) => findPart(doc, id)?.name ?? id;
  if (!gaps.length) return null;
  return (
    <div className="group">
      <h3>Slots at Y {fmt(y, 0)}</h3>
      <div className="rows">
        {gaps.map((g, i) => <Row key={g.to} label={`Slot ${i + 1}`} title={`${name(g.from)} to ${name(g.to).toLowerCase()}. Smallest gap in this section, then streamwise overlap.`}>{fmt(g.gap, 2)} mm <em>{fmt(g.overlap, 1)} overlap</em></Row>)}
      </div>
    </div>
  );
}

function Defects() {
  const doc = useStore((s) => s.doc);
  const list = useMemo(() => findDefects(evaluatedOf(doc)), [doc]);
  if (!list.length) return null;
  return (
    <div className="group defects" role="alert">
      <h3>{list.length === 1 ? 'Needs repair' : `${list.length} things need repair`}</h3>
      {list.slice(0, 5).map((d) => (
        <button key={d.id} type="button" className="defect" onClick={() => select(d.partId)}><b>{d.message}</b><span>{d.fix}</span></button>
      ))}
    </div>
  );
}

function Guide() {
  const doc = useStore((s) => s.doc);
  const checks = useMemo(() => guideChecks(evaluatedOf(doc)), [doc]);
  return (
    <div className="group">
      <h3>2026 Guide</h3>
      {checks.map((c) => (
        <div key={c.id} className={`check ${c.state}`}>
          <span className="check-title">{c.title}</span><span className="check-state">{c.state}</span>
          <span className="check-detail">{c.detail}{c.point && c.state === 'violation' ? `, at XR ${fmt(c.point[0], 0)} Y ${fmt(c.point[1], 0)} Z ${fmt(c.point[2], 0)}` : ''}</span>
          <span className="check-article">{c.article}</span>
        </div>
      ))}
      <p className="note">Limits come from the project brief. The FIA text was not read by this build, and this is not a certification.</p>
    </div>
  );
}

function AssemblyPanel() {
  const doc = useStore(shownDoc);
  return (
    <>
      <header className="panel-head"><h2>Rear wing</h2></header>
      <div className="part-list">
        {doc.assembly.parts.map((p) => <button key={p.id} type="button" onClick={() => select(p.id)}>{p.name}</button>)}
      </div>
      <SpinePanel />
      <button type="button" className="quiet-button wide" onClick={() => { newFromSeed(); notify('RW-01 loaded. Undo returns to your design.'); }}>Start again from RW-01</button>
    </>
  );
}

/* ----------------------------------------------------------------- section */

function Loads({ result, loads }: { result: SectionResult; loads: SectionLoads }) {
  const max = Math.max(1e-9, ...loads.perElement.map((e) => Math.abs(e.downforce)));
  return (
    <div className="loads">
      {loads.perElement.map((e, i) => (
        <div key={e.id} className="load">
          <span>{result.elements[i].label}</span>
          <i><b style={{ width: `${(Math.abs(e.downforce) / max) * 100}%` }} className={e.downforce < 0 ? 'neg' : ''} /></i>
          <span className="num">{fmt(e.downforce, 1)}</span>
        </div>
      ))}
    </div>
  );
}

function SectionPanel() {
  const s = useStore((q) => q);
  const { section, speedKmh, rho, stationY, panels } = s;
  const r = section.result;
  const loads = useMemo(() => (r ? sectionLoads(r.unit, { speedKmh, rho }) : null), [r, speedKmh, rho]);
  const live = section.status === 'ready' || section.status === 'solving';
  return (
    <>
      <header className="panel-head"><h2>Section preview</h2></header>
      <p className="note lead">Inviscid 2D flow through this one cut. It cannot show drag, stall, tip vortices or car loads.</p>
      <div className="fields">
        <NumberField label="Station Y" unit="mm" digits={0} step={10} value={stationY} onCommit={setStation} />
        <NumberField label="Speed" unit="km/h" digits={0} step={10} value={speedKmh} onCommit={setSpeed} />
      </div>
      <input className="range" type="range" min={-565} max={565} step={1} value={stationY} aria-label="Station along the span" onChange={(e) => setStation(Number(e.target.value))} />
      {r && loads && section.status !== 'rejected' && section.status !== 'error' ? (
        <div className={live ? 'result' : 'result stale'} data-testid="section-result" data-status={section.status} data-key={r.key}>
          <div className="headline">
            <span className="big num" data-testid="section-downforce">{fmt(loads.downforce, 1)}</span>
            <span>N/m section downforce</span>
          </div>
          <Loads result={r} loads={loads} />
          <div className="rows">
            <Row label="Coefficient" title={`Reference chord ${loads.referenceChordMm} mm, fixed for all designs`}>{loads.coefficient === null ? 'undefined' : fmt(loads.coefficient, 4)}</Row>
            <Row label="Dynamic pressure">{fmt(loads.q, 1)} Pa</Row>
            {speedKmh > 0 && <Row label="Numerical spread" title={`Change between ${panels / 2} and ${panels} panels per contour`}>±{(r.spread * 100).toFixed(2)}%</Row>}
          </div>
          <details>
            <summary>Solver checks</summary>
            <div className="rows">
              <Row label="No-penetration, max">{r.solution.diagnostics.penetration.toExponential(1).replace('-', '−')}</Row>
              <Row label="Kutta residual">{r.solution.diagnostics.kutta.toExponential(1).replace('-', '−')}</Row>
              <Row label="Net source flux">{r.solution.diagnostics.sourceFlux.toExponential(1).replace('-', '−')}</Row>
              <Row label="Pressure against circulation">{(loads.circulationMismatch * 100).toFixed(2)}%</Row>
              <Row label="Streamwise closure" title="Should vanish for inviscid flow. This is not drag.">{loads.streamwiseClosure.toExponential(1).replace(/-/g, '−')}</Row>
              <Row label="Condition estimate">{r.solution.diagnostics.condition.toExponential(1)}</Row>
              <Row label="Slot, panel lengths">{fmt(r.solution.diagnostics.slotResolution, 1)}</Row>
              <Row label="Design"><code>{shortHash(r.manifest.designHash)}</code></Row>
              <Row label="Evaluated shape"><code>{shortHash(r.manifest.shapeHash)}</code></Row>
            </div>
          </details>
        </div>
      ) : <p className="note">{section.status === 'rejected' || section.status === 'error' ? section.message : 'Solving'}</p>}
      <div className="group">
        <h3>Panels per contour</h3>
        <Segmented<PanelCount> compact label="Panels per contour" value={panels} onChange={(v) => set({ panels: v })}
          options={[{ value: 128, label: '128' }, { value: 192, label: '192' }, { value: 256, label: '256' }]} />
        <div className="fields">
          <NumberField label="Seeds" unit="lines" digits={0} step={2} value={s.rake.count} onCommit={(v) => set({ rake: { ...s.rake, count: Math.round(Math.min(61, Math.max(3, v))) } })} />
          <NumberField label="Rake height" unit="mm" digits={0} step={10} value={s.rake.height} onCommit={(v) => set({ rake: { ...s.rake, height: Math.min(420, Math.max(10, v)) } })} />
        </div>
      </div>
      {s.selectedId && isWingElement(findPart(s.doc, s.selectedId) ?? { id: '', kind: '', name: '' }) && <div className="group"><ElementPanel id={s.selectedId} /></div>}
      {!s.selectedId && <div className="group"><h3>Edit an element</h3><div className="part-list">{s.doc.assembly.elementOrder.map((id) => <button key={id} type="button" onClick={() => select(id)}>{findPart(s.doc, id)?.name}</button>)}</div></div>}
      <div className="group pins">
        <h3>Pinned results</h3>
        {(['A', 'B'] as const).map((k) => <PinRow key={k} slot={k} p={s.pins[k]} ready={section.status === 'ready' && speedKmh > 0} />)}
      </div>
    </>
  );
}

function PinRow({ slot, p, ready }: { slot: 'A' | 'B'; p: Pin | null; ready: boolean }) {
  const load = p ? sectionLoads(p.result.unit, { speedKmh: p.speedKmh, rho: p.rho }) : null;
  return (
    <div className="pin-row">
      <i className={`k-pin-${slot.toLowerCase()}`} aria-hidden="true" /><b>{slot}</b>
      <span className="num">{load ? `${fmt(load.downforce, 1)} N/m` : 'Empty'}</span>
      <button type="button" className="quiet-button" disabled={!ready} onClick={() => pin(slot)}>{p ? 'Replace' : 'Pin here'}</button>
    </div>
  );
}

/* ----------------------------------------------------------------- compare */

function ComparePanel() {
  const { A, B } = useStore((s) => s.pins);
  if (!A || !B) return <><header className="panel-head"><h2>Compare</h2></header><p className="note">Two pinned sections are needed.</p></>;
  const la = sectionLoads(A.result.unit, { speedKmh: A.speedKmh, rho: A.rho });
  const lb = sectionLoads(B.result.unit, { speedKmh: B.speedKmh, rho: B.rho });
  const spread = A.result.spread * Math.abs(la.downforce) + B.result.spread * Math.abs(lb.downforce);
  const delta = lb.downforce - la.downforce;
  const ma = A.result.manifest;
  const mb = B.result.manifest;
  const changed: [string, string, string][] = [];
  if (ma.pose !== mb.pose) changed.push(['Pose', ma.pose, mb.pose]);
  if (ma.stationY !== mb.stationY) changed.push(['Station', `Y ${ma.stationY}`, `Y ${mb.stationY}`]);
  if (A.speedKmh !== B.speedKmh) changed.push(['Speed', `${A.speedKmh} km/h`, `${B.speedKmh} km/h`]);
  if (A.rho !== B.rho) changed.push(['Density', `${A.rho}`, `${B.rho}`]);
  if (ma.panelsPerContour !== mb.panelsPerContour) changed.push(['Panels', `${ma.panelsPerContour}`, `${mb.panelsPerContour}`]);
  const shape = describeDifferences(A.doc, B.doc);
  const ids = A.result.elements.map((e) => e.elementId);
  return (
    <>
      <header className="panel-head"><h2>B against A</h2></header>
      <div className="headline">
        <span className="big num" data-testid="compare-delta">{signed(delta, 1)}</span>
        <span>N/m section downforce{la.downforce !== 0 ? `, ${signed((delta / Math.abs(la.downforce)) * 100, 2)}%` : ''}</span>
      </div>
      <p className={Math.abs(delta) <= spread ? 'note warn' : 'note'}>
        {Math.abs(delta) <= spread
          ? `Inside the numerical spread of ±${spread.toFixed(1)} N/m. Treat these as equal.`
          : `Outside the numerical spread of ±${spread.toFixed(1)} N/m. Viscous effects are not modelled.`}
      </p>
      <table className="compare-table">
        <thead><tr><th scope="col">N/m</th><th scope="col"><i className="k-pin-a" />A</th><th scope="col"><i className="k-pin-b" />B</th><th scope="col">Change</th></tr></thead>
        <tbody>
          {ids.map((id, i) => {
            const b = lb.perElement.find((e) => e.id === id);
            const a = la.perElement[i];
            return <tr key={id}><th scope="row">{A.result.elements[i].label}</th><td>{fmt(a.downforce)}</td><td>{b ? fmt(b.downforce) : 'none'}</td><td>{b ? signed(b.downforce - a.downforce) : ''}</td></tr>;
          })}
          <tr className="total"><th scope="row">Section</th><td>{fmt(la.downforce)}</td><td>{fmt(lb.downforce)}</td><td>{signed(delta)}</td></tr>
          <tr><th scope="row">Coefficient</th><td>{la.coefficient === null ? '' : fmt(la.coefficient, 3)}</td><td>{lb.coefficient === null ? '' : fmt(lb.coefficient, 3)}</td><td>{la.coefficient !== null && lb.coefficient !== null ? signed(lb.coefficient - la.coefficient, 3) : ''}</td></tr>
          {A.result.gaps.map((g, i) => B.result.gaps[i] && <tr key={g.to}><th scope="row">Slot {i + 1}, mm</th><td>{fmt(g.gap, 2)}</td><td>{fmt(B.result.gaps[i].gap, 2)}</td><td>{signed(B.result.gaps[i].gap - g.gap, 2)}</td></tr>)}
        </tbody>
      </table>
      <div className="group">
        <h3>{changed.length ? 'Conditions differ' : 'Same conditions'}</h3>
        {changed.length
          ? <div className="rows warn">{changed.map(([l, a, b]) => <Row key={l} label={l}>{a} → {b}</Row>)}</div>
          : <p className="note">{ma.pose === 'corner' ? 'Corner' : 'Straight'}, Y {ma.stationY} mm, {A.speedKmh} km/h, {ma.panelsPerContour} panels.</p>}
      </div>
      <div className="group">
        <h3>Shape changes</h3>
        {shape.length ? <div className="rows">{shape.map((d) => <Row key={d.label} label={d.label}>{minus(d.a)} → {minus(d.b)}</Row>)}</div> : <p className="note">The two designs are identical.</p>}
      </div>
      <div className="button-pair">
        {(['A', 'B'] as const).map((k) => <button key={k} type="button" className="button" onClick={() => restorePin(k)}>Edit {k}</button>)}
      </div>
      <div className="button-pair">
        {(['A', 'B'] as const).map((k) => <button key={k} type="button" className="quiet-button" onClick={() => unpin(k)}>Clear {k}</button>)}
      </div>
    </>
  );
}

export function Inspector() {
  const { mode, selectedId, guide } = useStore((s) => s);
  const has = useStore((s) => s.selectedId !== null && findPart(s.doc, s.selectedId) !== undefined);
  return (
    <aside className="inspector" aria-label="Inspector">
      <button type="button" className="icon-button close" aria-label="Fold inspector" onClick={() => set({ inspectorOpen: false })}><Icon name="close" /></button>
      <div className="inspector-scroll">
        {mode === 'design' && <>{selectedId && has ? <ElementPanel id={selectedId} /> : <AssemblyPanel />}<Slots /><Defects />{guide && <Guide />}</>}
        {mode === 'section' && <><SectionPanel /><Defects /></>}
        {mode === 'compare' && <ComparePanel />}
      </div>
    </aside>
  );
}
