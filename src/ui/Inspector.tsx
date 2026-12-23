import { useMemo, useState } from 'react';
import { editOptions, evaluatedOf, get, set, shownDoc, useStore, type PanelCount, type Pin } from '../store/store';
import { build, edit, isolate, notify, pin, select, setSpeed, setStation, setTool, setView } from '../store/actions';
import { defectsOf, guideOf } from '../store/derived';
import { comparePins } from '../store/compare';
import { duplicateProject } from '../store/projects';
import { findPart, isWingElement, wingStations, type EndplatePart, type StationKey } from '../model/document';
import {
  activeY, canReset, LIMITS, readDip, readParam, readShape, resetElement, setCentreDip, setElementParam, setShape, setTipRise,
  type EditScope, type ShapeProperty,
} from '../model/commands';
import { addFlap, duplicatePart, editHardware, fittedOutline, removeHinge, removePart, reorder } from '../model/construct';
import { insertCorner, removeCorner, reseatPylon } from '../model/hardware';
import { setSlot } from '../model/slots';
import { slotGaps } from '../geometry/checks';
import { sectionLoads } from '../solver/loads';
import { shortHash } from '../core/hash';
import { Icon, NumberField, Row, Segmented, Switch } from './controls';
import { fmt, minus } from './format';
import { LoadBars } from './Readout';
import { SpanPanel } from './Span';
import { MechanismPanel } from './Mechanism';
import { ComparePanel } from './Compare';
import { TunnelPanel } from './Tunnel';

/* ------------------------------------------------------------------- scope */

/** Which stations an edit reaches. A single station is chosen from the ones the wing has. */
export function ScopeBar() {
  const { doc, scope, editY, side } = useStore((s) => s);
  const ys = wingStations(doc.assembly).filter((y) => !doc.assembly.linked || y >= 0);
  return (
    <div className="scope">
      <Segmented<EditScope> label="Edit scope" value={scope} onChange={(v) => set({ scope: v })}
        options={[{ value: 'span', label: 'Full span' }, { value: 'centre', label: 'Centre' }, { value: 'tip', label: 'Tips' }, { value: 'station', label: 'Station' }]} />
      {scope === 'station' && <StationChips ys={ys} value={editY} />}
      {scope === 'tip' && !doc.assembly.linked && <Segmented compact label="Side" value={side} onChange={(v) => set({ side: v })} options={[{ value: -1, label: 'Left tip' }, { value: 1, label: 'Right tip' }]} />}
    </div>
  );
}
export function StationChips({ ys, value }: { ys: number[]; value: number }) {
  return <div className="chips" role="radiogroup" aria-label="Station">{ys.map((y) => <button key={y} type="button" role="radio" aria-checked={Math.abs(y - value) < 1e-6} onClick={() => set({ editY: y, scope: 'station' })}>{fmt(y, 0)}</button>)}</div>;
}

const PartHead = ({ id, name, children }: { id: string; name: string; children?: React.ReactNode }) => {
  const isolatedId = useStore((s) => s.isolatedId);
  const mode = useStore((s) => s.mode);
  return (
    <header className="panel-head">
      <h2>{name}</h2>
      {mode === 'design' && <button type="button" className="quiet-button" onClick={() => isolate(isolatedId === id ? null : id)}>{isolatedId === id ? 'Show all' : 'Isolate'}</button>}
      {children}
    </header>
  );
};

const remove = (id: string) => { const r = removePart(get().doc, id); if (r.doc === get().doc) { notify(r.message ?? 'That part cannot be deleted.', 'warning'); return; } const n = findPart(get().doc, id)?.name; build({ ...r, message: r.message ?? `${n} deleted. Undo brings it back.` }); };

/* ----------------------------------------------------------------- element */

function SlotFields({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const s = useStore((q) => q);
  const [conflict, setConflict] = useState<{ doc: unknown; text: string } | null>(null);
  const opt = editOptions(s);
  const y = activeY(doc, id, opt);
  const gap = useMemo(() => {
    const ev = evaluatedOf(doc);
    const at = Math.min(ev.ctx.trimAbsY(1) - 1, Math.max(1 - ev.ctx.trimAbsY(-1), y));
    return slotGaps(ev, at, 'corner').find((g) => g.to === id);
  }, [doc, y, id]);
  if (!gap) return null;
  const put = (t: { gap?: number; overlap?: number }) => {
    const r = setSlot(get().doc, id, { gap: gap.gap, overlap: gap.overlap, ...t }, { ...opt, keepSlots: s.keepSlots });
    if (r.conflict) { setConflict({ doc: get().doc, text: r.conflict }); return; }
    setConflict(null);
    edit(() => r.doc);
  };
  return (
    <div className="group">
      <h3>Slot ahead of it, {opt.scope === 'span' ? 'full span' : `Y ${fmt(y, 0)}`}, Corner</h3>
      <div className="fields">
        <NumberField label="Gap" unit="mm" digits={2} step={0.5} value={gap.gap} onCommit={(v) => put({ gap: v })} hint="Smallest distance between the two surfaces" />
        <NumberField label="Overlap" unit="mm" digits={2} step={0.5} value={gap.overlap} onCommit={(v) => put({ overlap: v })} hint="Streamwise distance from this nose back to the trailing edge ahead" />
      </div>
      {conflict && conflict.doc === s.doc && <p className="note warn" role="alert">{conflict.text}</p>}
    </div>
  );
}

function ShapeFields({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const s = useStore((q) => q);
  const part = findPart(doc, id);
  if (!part || !isWingElement(part)) return null;
  const opt = editOptions(s);
  const m = readShape(doc, id, opt);
  const chord = readParam(doc, id, 'chord', opt);
  const put = (k: ShapeProperty, scale: number) => (v: number) => edit((d) => setShape(d, id, k, v / scale, opt));
  const drawn = part.section === 'cubic';
  return (
    <div className="group">
      <h3>Section shape</h3>
      <div className="fields">
        <NumberField label="Thickness" unit="%" digits={2} step={0.25} value={m.thickness * 100} onCommit={put('thickness', 100)} />
        <NumberField label="Thickest at" unit="% c" digits={1} step={1} disabled={!drawn} value={m.thicknessAt * 100} onCommit={put('thicknessAt', 100)} />
        <NumberField label="Camber" unit="%" digits={2} step={0.25} value={m.camber * 100} onCommit={put('camber', 100)} />
        <NumberField label="Camber at" unit="% c" digits={1} step={1} disabled={!drawn} value={m.camberAt * 100} onCommit={put('camberAt', 100)} />
        <NumberField label="Nose radius" unit="mm" digits={2} step={0.1} disabled={!drawn} value={m.noseRadius * chord} onCommit={put('noseRadius', chord)} />
        <NumberField label="Trailing edge" unit="°" digits={1} step={0.5} disabled={!drawn} value={m.teAngle} onCommit={put('teAngle', 1)} />
      </div>
      {!drawn && <p className="note">Position, nose and trailing edge follow from the equation. Edit as curves to set them.</p>}
    </div>
  );
}

function PlaceFields({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const s = useStore((q) => q);
  const opt = editOptions(s);
  const put = (key: StationKey) => (v: number) => edit((d) => setElementParam(d, id, key, v, opt));
  const val = (key: StationKey) => readParam(doc, id, key, opt);
  const only = s.mode === 'section' || s.tool !== 'section';
  const shape = readShape(doc, id, opt);
  const putShape = (k: ShapeProperty) => (v: number) => edit((d) => setShape(d, id, k, v / 100, opt));
  return (
    <div className="fields">
      <NumberField label="Chord" unit="mm" value={val('chord')} onCommit={put('chord')} hint={`${LIMITS.chord.min} to ${LIMITS.chord.max} mm`} />
      <NumberField label="Incidence" unit="°" digits={2} step={0.5} value={val('incidence')} onCommit={put('incidence')} />
      {only && <NumberField label="Camber" unit="%" digits={2} step={0.25} value={shape.camber * 100} onCommit={putShape('camber')} />}
      {only && <NumberField label="Thickness" unit="%" digits={2} step={0.25} value={shape.thickness * 100} onCommit={putShape('thickness')} />}
      <NumberField label="Offset X" unit="mm" digits={2} step={0.5} value={val('dx')} onCommit={put('dx')} />
      <NumberField label="Offset Z" unit="mm" digits={2} step={0.5} value={val('dz')} onCommit={put('dz')} />
    </div>
  );
}

function ElementPanel({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const { keepSlots, mode, tool } = useStore((s) => s);
  const part = findPart(doc, id);
  if (!part || !isWingElement(part)) return null;
  const order = doc.assembly.elementOrder;
  const i = order.indexOf(id);
  const design = mode === 'design';
  return (
    <>
      <PartHead id={id} name={part.name} />
      <ScopeBar />
      <PlaceFields id={id} />
      {i < order.length - 1 && <Switch label="Keep downstream slots" checked={keepSlots} onChange={(v) => set({ keepSlots: v })} hint="Later flaps follow this trailing edge" />}
      {design && tool === 'section' && <ShapeFields id={id} />}
      {i > 0 && <SlotFields id={id} />}
      {design && tool === 'shape' && (
        <>
          <button type="button" className="button wide" onClick={() => setTool('section')}>Edit section curves</button>
          {i === 0 && <SpinePanel />}
          <div className="group">
            <div className="action-row">
              <button type="button" className="quiet-button" onClick={() => build(duplicatePart(get().doc, id), `${part.name} duplicated behind itself`)}>Duplicate</button>
              <button type="button" className="quiet-button" disabled={i === 0} onClick={() => build(reorder(get().doc, id, -1))}>Move forward</button>
              <button type="button" className="quiet-button" disabled={i === order.length - 1} onClick={() => build(reorder(get().doc, id, 1))}>Move aft</button>
              <button type="button" className="quiet-button" onClick={() => remove(id)}>Delete</button>
              {canReset(doc, id) && <button type="button" className="quiet-button" onClick={() => edit((d) => resetElement(d, id))}>Reset to RW-01</button>}
            </div>
          </div>
        </>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- hardware */

function EndplateFields({ part }: { part: EndplatePart }) {
  const linked = useStore((s) => s.doc.assembly.linked);
  const [corner, setCorner] = useState(0);
  const k = Math.min(corner, part.outline.length - 1);
  const c = part.outline[k];
  const put = (q: Partial<EndplatePart>) => edit((d) => editHardware<'endplate'>(d, part.id, (p) => ({ ...p, ...q })));
  const putCorner = (q: Partial<typeof c>) => put({ outline: part.outline.map((o, i) => (i === k ? { ...o, ...q } : o)) });
  const lim = (lo: number, hi: number, f: (v: number) => void) => (v: number) => f(Math.min(hi, Math.max(lo, v)));
  return (
    <>
      <div className="fields">
        <NumberField label="Inner face Y" unit="mm" value={part.innerY} onCommit={lim(80, 900, (innerY) => put({ innerY }))} />
        <NumberField label="Tilt" unit="°" digits={1} step={0.5} value={part.tilt} onCommit={lim(-20, 20, (tilt) => put({ tilt }))} hint="Leans the top outboard" />
        <NumberField label="Thickness" unit="mm" step={0.5} value={part.thickness} onCommit={lim(1.5, 30, (thickness) => put({ thickness, edgeThickness: Math.min(part.edgeThickness, thickness) }))} />
        <NumberField label="Edge thickness" unit="mm" step={0.2} value={part.edgeThickness} onCommit={lim(0.8, part.thickness, (edgeThickness) => put({ edgeThickness }))} />
      </div>
      <Segmented compact label="Edge treatment" value={part.edge} onChange={(edge) => put({ edge })} options={[{ value: 'round', label: 'Round' }, { value: 'chamfer', label: 'Chamfer' }, { value: 'square', label: 'Square' }]} />
      <div className="group">
        <h3>Outline</h3>
        <div className="chips" role="radiogroup" aria-label="Corner">{part.outline.map((o, i) => <button key={o.id} type="button" role="radio" aria-checked={i === k} onClick={() => setCorner(i)}>{i + 1}</button>)}</div>
        <div className="fields three">
          <NumberField label="X" unit="mm" digits={0} value={c.x} onCommit={(x) => putCorner({ x })} />
          <NumberField label="Z" unit="mm" digits={0} value={c.z} onCommit={(z) => putCorner({ z })} />
          <NumberField label="Radius" unit="mm" digits={0} value={c.r} onCommit={lim(0, 400, (r) => putCorner({ r }))} />
        </div>
        <div className="action-row">
          <button type="button" className="quiet-button" onClick={() => { edit((d) => insertCorner(d, part.id, k)); setCorner(k + 1); }}>Add corner after</button>
          <button type="button" className="quiet-button" disabled={part.outline.length <= 4} onClick={() => edit((d) => removeCorner(d, part.id, k))}>Remove corner</button>
          <button type="button" className="quiet-button" onClick={() => { const outline = fittedOutline(get().doc); put({ outline }); setCorner(0); }}>Fit to wing</button>
          <button type="button" className="quiet-button" onClick={() => setView('side')}>Side view</button>
        </div>
      </div>
      {linked && <p className="note">Both endplates change together.</p>}
    </>
  );
}

function HardwarePanel({ id }: { id: string }) {
  const doc = useStore(shownDoc);
  const part = findPart(doc, id);
  if (!part || isWingElement(part)) return null;
  const order = doc.assembly.elementOrder;
  const lim = (lo: number, hi: number, f: (v: number) => void) => (v: number) => f(Math.min(hi, Math.max(lo, v)));
  return (
    <>
      <PartHead id={id} name={part.name} />
      {part.kind === 'endplate' && <EndplateFields part={part} />}
      {part.kind === 'pylon' && (
        <>
          <div className="fields">
            <NumberField label="Station Y" unit="mm" digits={0} step={5} value={part.y} onCommit={(v) => edit((d) => { const s = Math.sign(part.y) || 1; const y = s * Math.min(d.assembly.halfSpan * 0.8, Math.max(25, Math.abs(v))); return editHardware<'pylon'>(d, id, (p) => ({ ...p, y })); })} />
            <NumberField label="Seat" unit="% c" digits={1} step={1} value={part.mount.chordFraction * 100} onCommit={lim(10, 80, (v) => edit((d) => editHardware<'pylon'>(d, id, (p) => ({ ...p, mount: { ...p.mount, chordFraction: v / 100 } }))))} />
          </div>
          <label className="select-field"><span>Attached to</span><select value={part.mount.elementId} onChange={(e) => edit((d) => reseatPylon(editHardware<'pylon'>(d, id, (p) => ({ ...p, mount: { ...p.mount, elementId: e.target.value } })), id))}>{order.map((e) => <option key={e} value={e}>{findPart(doc, e)?.name}</option>)}</select></label>
          <div className="action-row"><button type="button" className="quiet-button" onClick={() => edit((d) => reseatPylon(d, id))}>Re-seat on the wing</button><button type="button" className="quiet-button" onClick={() => setView('side')}>Side view</button></div>
          <p className="note">The neck lands on the upper surface. Drag its points in the side view.</p>
        </>
      )}
      {part.kind === 'pivot' && (
        <>
          <div className="fields">
            <NumberField label="Rib thickness" unit="mm" step={0.5} value={part.ribThickness} onCommit={lim(1, 12, (v) => edit((d) => editHardware<'pivot'>(d, id, (p) => ({ ...p, ribThickness: v }))))} />
            <NumberField label="Rib margin" unit="mm" step={0.5} value={part.ribMargin} onCommit={lim(3, 30, (v) => edit((d) => editHardware<'pivot'>(d, id, (p) => ({ ...p, ribMargin: v }))))} />
          </div>
          <button type="button" className="button wide" onClick={() => setTool('mechanism')}>Edit the mechanism</button>
          <div className="action-row"><button type="button" className="quiet-button" onClick={() => { edit(removeHinge); select(null); notify('Hinge removed. The flaps are fixed in their Corner position.'); }}>Remove the hinge</button></div>
        </>
      )}
      {part.kind === 'gurney' && (
        <div className="fields">
          <NumberField label="Height" unit="mm" step={0.5} value={part.height} onCommit={lim(1, 30, (v) => edit((d) => editHardware<'gurney'>(d, id, (p) => ({ ...p, height: v }))))} />
          <NumberField label="Thickness" unit="mm" digits={2} step={0.1} value={part.thickness} onCommit={lim(0.6, 4, (v) => edit((d) => editHardware<'gurney'>(d, id, (p) => ({ ...p, thickness: v }))))} />
          <NumberField label="From Y" unit="mm" digits={0} step={10} value={part.fromY} onCommit={(v) => edit((d) => editHardware<'gurney'>(d, id, (p) => ({ ...p, fromY: Math.min(p.toY - 20, Math.max(-d.assembly.halfSpan, v)) })))} />
          <NumberField label="To Y" unit="mm" digits={0} step={10} value={part.toY} onCommit={(v) => edit((d) => editHardware<'gurney'>(d, id, (p) => ({ ...p, toY: Math.max(p.fromY + 20, Math.min(d.assembly.halfSpan, v)) })))} />
        </div>
      )}
      {part.kind === 'gurney' && <p className="note">The panel method has no model for this tab, so cuts through it are not solved.</p>}
      {part.kind !== 'pivot' && <div className="group"><div className="action-row">
        {part.kind === 'gurney' && <button type="button" className="quiet-button" onClick={() => build(duplicatePart(get().doc, id))}>Duplicate</button>}
        <button type="button" className="quiet-button" onClick={() => remove(id)}>Delete</button>
      </div></div>}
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

function AssemblyPanel() {
  const doc = useStore(shownDoc);
  const project = useStore((s) => s.project);
  return (
    <>
      <header className="panel-head"><h2>Rear wing</h2></header>
      <div className="part-list">
        {doc.assembly.parts.map((p) => <button key={p.id} type="button" onClick={() => select(p.id)}>{p.name}</button>)}
      </div>
      {doc.assembly.elementOrder.length < 3 && doc.assembly.elementOrder.length > 0 && <button type="button" className="button wide" onClick={() => build(addFlap(get().doc), 'Flap added')}>Add a flap</button>}
      <SpinePanel />
      {project && <button type="button" className="quiet-button wide" onClick={() => void duplicateProject(project.id)}>Duplicate this design</button>}
    </>
  );
}

/* ----------------------------------------------------------------- reports */

function Defects() {
  const doc = useStore((s) => s.doc);
  const list = defectsOf(doc);
  if (!list.length) return null;
  return (
    <div className="group defects" role="alert">
      <h3>{list.length === 1 ? 'Needs repair' : `${list.length} things need repair`}</h3>
      {list.slice(0, 5).map((d) => (
        <button key={d.id} type="button" className="defect" onClick={() => (d.id === 'travel' ? setTool('mechanism') : select(d.partId))}><b>{minus(d.message)}</b><span>{d.fix}</span></button>
      ))}
      <p className="note">Your draft is kept as it is. Undo also works.</p>
    </div>
  );
}

function Guide() {
  const doc = useStore((s) => s.doc);
  const checks = guideOf(doc);
  return (
    <div className="group">
      <h3>2026 Guide</h3>
      {checks.map((c) => (
        <div key={c.id} className={`check ${c.state}`}>
          <span className="check-title">{c.title}</span><span className="check-state">{c.state}</span>
          <span className="check-detail">{minus(c.detail)}{c.point && c.state === 'violation' ? `, at XR ${fmt(c.point[0], 0)} Y ${fmt(c.point[1], 0)} Z ${fmt(c.point[2], 0)}` : ''}</span>
          <span className="check-article">{c.article}</span>
        </div>
      ))}
      <p className="note">Limits come from the project brief. The FIA text was not read by this build, and this is not a certification.</p>
    </div>
  );
}

/* ----------------------------------------------------------------- section */

function SectionPanel() {
  const s = useStore((q) => q);
  const { section, speedKmh, rho, stationY, panels } = s;
  const r = section.status === 'ready' ? section.result : null;
  const loads = useMemo(() => (r ? sectionLoads(r.unit, { speedKmh, rho }) : null), [r, speedKmh, rho]);
  const reach = Math.floor(s.doc.assembly.halfSpan) - 10;
  const picked = s.selectedId ? findPart(s.doc, s.selectedId) : undefined;
  return (
    <>
      <header className="panel-head"><h2>Section preview</h2></header>
      <p className="note lead">Inviscid 2D flow through this one cut. It cannot show drag, stall, tip vortices or car loads.</p>
      <div className="fields">
        <NumberField label="Station Y" unit="mm" digits={0} step={10} value={stationY} onCommit={setStation} />
        <NumberField label="Speed" unit="km/h" digits={0} step={10} value={speedKmh} onCommit={setSpeed} />
      </div>
      <input className="range" type="range" min={-reach} max={reach} step={1} value={stationY} aria-label="Station along the span" onChange={(e) => setStation(Number(e.target.value))} />
      {r && loads ? (
        <div className="result" data-testid="section-result" data-status={section.status} data-key={r.key}>
          <LoadBars result={r} loads={loads} />
          <div className="rows">
            <Row label="Coefficient" title={`Reference chord ${loads.referenceChordMm} mm, fixed for all designs`}>{loads.coefficient === null ? 'undefined' : fmt(loads.coefficient, 4)}</Row>
            <Row label="Dynamic pressure">{fmt(loads.q, 1)} Pa</Row>
            {speedKmh > 0 && <Row label="Numerical spread" title={`Change between ${panels / 2} and ${panels} panels per contour`}>±{(r.spread * 100).toFixed(2)}%</Row>}
          </div>
          <details>
            <summary>Solver checks</summary>
            <div className="rows">
              <Row label="No-penetration, max">{minus(r.solution.diagnostics.penetration.toExponential(1))}</Row>
              <Row label="Kutta residual">{minus(r.solution.diagnostics.kutta.toExponential(1))}</Row>
              <Row label="Net source flux">{minus(r.solution.diagnostics.sourceFlux.toExponential(1))}</Row>
              <Row label="Pressure against circulation">{(loads.circulationMismatch * 100).toFixed(2)}%</Row>
              <Row label="Streamwise closure" title="Should vanish for inviscid flow. This is not drag.">{minus(loads.streamwiseClosure.toExponential(1))}</Row>
              <Row label="Condition estimate">{r.solution.diagnostics.condition.toExponential(1)}</Row>
              <Row label="Slot, panel lengths">{fmt(r.solution.diagnostics.slotResolution, 1)}</Row>
              <Row label="Design"><code>{shortHash(r.manifest.designHash)}</code></Row>
              <Row label="Evaluated shape"><code>{shortHash(r.manifest.shapeHash)}</code></Row>
            </div>
          </details>
        </div>
      ) : <p className="note" role="status">{section.status === 'rejected' || section.status === 'error' ? section.message : s.draft ? 'Solves when you let go' : 'Solving'}</p>}
      <div className="group">
        <h3>Panels per contour</h3>
        <Segmented<PanelCount> compact label="Panels per contour" value={panels} onChange={(v) => set({ panels: v })}
          options={[{ value: 128, label: '128' }, { value: 192, label: '192' }, { value: 256, label: '256' }]} />
        <div className="fields">
          <NumberField label="Seeds" unit="lines" digits={0} step={2} value={s.rake.count} onCommit={(v) => set({ rake: { ...s.rake, count: Math.round(Math.min(61, Math.max(3, v))) } })} />
          <NumberField label="Rake height" unit="mm" digits={0} step={10} value={s.rake.height} onCommit={(v) => set({ rake: { ...s.rake, height: Math.min(420, Math.max(10, v)) } })} />
        </div>
      </div>
      {picked && isWingElement(picked) ? <div className="group"><ElementPanel id={picked.id} /></div>
        : <div className="group"><h3>Edit an element</h3><div className="part-list">{s.doc.assembly.elementOrder.map((id) => <button key={id} type="button" onClick={() => select(id)}>{findPart(s.doc, id)?.name}</button>)}</div></div>}
      <div className="group pins">
        <h3>Pinned results</h3>
        {(['A', 'B'] as const).map((k) => <PinRow key={k} slot={k} p={s.pins[k]} ready={section.status === 'ready' && speedKmh > 0} />)}
        {s.pins.A && s.pins.B && <button type="button" className="button wide" onClick={comparePins}>Compare A and B</button>}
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
      <button type="button" className="quiet-button" aria-label={p ? `Replace ${slot}` : `Pin as ${slot}`} disabled={!ready} onClick={() => pin(slot)}>{p ? 'Replace' : 'Pin here'}</button>
    </div>
  );
}

export function Inspector() {
  const { mode, selectedId, guide, tool } = useStore((s) => s);
  const part = useStore((s) => (s.selectedId ? findPart(shownDoc(s), s.selectedId) : undefined));
  const empty = useStore((s) => s.doc.assembly.elementOrder.length === 0);
  return (
    <aside className="inspector" aria-label="Inspector">
      <button type="button" className="icon-button close" aria-label="Fold inspector" onClick={() => set({ inspectorOpen: false })}><Icon name="close" /></button>
      <div className="inspector-scroll" key={`${mode}${tool}`}>
        {mode === 'design' && empty && <><header className="panel-head"><h2>Rear wing</h2></header><p className="note">Nothing has been built yet. Every wing starts with a mainplane. Flaps, endplates, mounts and a hinge follow from the parts menu.</p></>}
        {mode === 'design' && !empty && (
          <>
            {tool === 'span' ? <SpanPanel /> : tool === 'mechanism' ? <MechanismPanel /> : selectedId && part ? isWingElement(part) ? <ElementPanel id={selectedId} /> : <HardwarePanel id={selectedId} /> : <AssemblyPanel />}
            <Defects />{guide && <Guide />}
          </>
        )}
        {mode === 'section' && (empty ? <p className="note">There is no wing to cut yet.</p> : <><SectionPanel /><Defects /></>)}
        {mode === 'tunnel' && (empty ? <p className="note">There is no wing to cut yet.</p> : <TunnelPanel />)}
        {mode === 'compare' && <ComparePanel />}
      </div>
    </aside>
  );
}
