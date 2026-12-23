import type { DesignDocument, PoseName, RearWingAssembly } from '../model/document';
import { isWingElement, TILT_Z, type EndplatePart } from '../model/document';
import { DEG } from '../core/units';
import { sectionPoint } from './section';
import { hashCoordinates, hashJson } from '../core/hash';
import { ElementLoft, Spine } from './loft';
import { poseAngle, rotateContour } from './motion';
import { registerCoreParts } from '../parts';
import { evaluatePart, type AssemblyContext, type EvaluatedBody, type HardwareCut, type LiftingCut } from '../parts/registry';

registerCoreParts();

/**
 * Deterministic pipeline: design revision → evaluated bodies. Render meshes, station cuts and any
 * future CFD surface are all derived from the object returned here and from nothing else.
 */
export interface EvaluatedAssembly {
  assembly: RearWingAssembly;
  bodies: EvaluatedBody[];
  ctx: AssemblyContext;
  loft(elementId: string): ElementLoft;
  /** Hash of the design data (what the author chose). */
  designHash: string;
  /** Hash of the evaluated coordinates (what came out). Computed on first use. */
  shapeHash(): string;
}

export function evaluateAssembly(assembly: RearWingAssembly): EvaluatedAssembly {
  const spine = new Spine(assembly);
  const lofts = new Map<string, ElementLoft>();
  for (const p of assembly.parts) if (isWingElement(p)) lofts.set(p.id, new ElementLoft(p, spine));
  const loft = (id: string): ElementLoft => {
    const l = lofts.get(id);
    if (!l) throw new Error(`Unknown element ${id}`);
    return l;
  };
  const plate = (side: -1 | 1) => assembly.parts.find((p): p is EndplatePart => p.kind === 'endplate' && p.side === side);
  const lean = (p: EndplatePart, z: number) => Math.min(assembly.halfSpan, p.innerY + Math.tan(p.tilt * DEG) * (z - TILT_Z));
  const trims = new Map<number, number>();
  const trim = (side: -1 | 1): number => {
    const known = trims.get(side);
    if (known !== undefined) return known;
    const p = plate(side);
    let y = p ? Math.min(assembly.halfSpan, p.innerY) : assembly.halfSpan;
    if (p && p.tilt !== 0) {
      // Highest and lowest profile points decide where the leaning plate first meets the wing.
      const at = y;
      for (const l of lofts.values()) {
        const q = l.paramsAt(side * at);
        for (let i = 0; i <= 12; i++) for (const s of [1, -1] as const) y = Math.min(y, lean(p, sectionPoint(q, i / 12, s)[1]));
      }
      y -= 0.05;
    }
    trims.set(side, y);
    return y;
  };
  const trimAt = (side: -1 | 1, z: number): number => { const p = plate(side); return p && p.tilt !== 0 ? lean(p, z) : trim(side); };
  const ctx: AssemblyContext = { assembly, motion: assembly.motion, spine, loft, trimAbsY: trim, trimAt };
  const bodies = assembly.parts.flatMap((p) => evaluatePart(p, ctx));
  let shape: string | undefined;
  let design: string | undefined;
  return {
    assembly, bodies, ctx, loft,
    get designHash() { return (design ??= hashJson(assembly)); },
    shapeHash: () => (shape ??= hashCoordinates(bodies.map((b) => b.signature()))),
  };
}

export const evaluateDocument = (doc: DesignDocument): EvaluatedAssembly => evaluateAssembly(doc.assembly);

/* ------------------------------------------------------------- station cuts */

export interface SectionElement {
  elementId: string; label: string; chord: number; contour: Float64Array;
  /** Chord angle to +X in this pose, degrees. Positive raises the trailing edge. */
  angle: number;
}

export type StationCut =
  | { ok: true; y: number; pose: PoseName; elements: SectionElement[] }
  | { ok: false; y: number; pose: PoseName; elements: SectionElement[]; reason: string; nearestCleanY: number | null };

export function cutBodies(ev: EvaluatedAssembly, y: number): { lifting: LiftingCut[]; hardware: HardwareCut[] } {
  const lifting: LiftingCut[] = [];
  const hardware: HardwareCut[] = [];
  for (const b of ev.bodies) {
    const c = b.cut(y);
    if (!c) continue;
    if (c.kind === 'lifting') lifting.push(c); else hardware.push(c);
  }
  return { lifting, hardware };
}

function problem(ev: EvaluatedAssembly, y: number): string | null {
  if (ev.assembly.elementOrder.length === 0) return 'There is no wing to cut yet. Create the mainplane first.';
  const { lifting, hardware } = cutBodies(ev, y);
  if (hardware.length) return hardware[0].reason ?? `The cut passes through the ${hardware[0].label.toLowerCase()}. The panel method has no model for that solid.`;
  if (lifting.length === 0) return 'The cut is outside the wing.';
  if (lifting.length < ev.assembly.elementOrder.length) return 'The cut falls in the moving clearance beside the hinge, where some elements are absent.';
  return null;
}

export function nearestCleanStation(ev: EvaluatedAssembly, y: number): number | null {
  for (let d = 0; d <= ev.assembly.halfSpan * 2; d += 1)
    for (const c of [Math.round(y - Math.sign(y) * d), Math.round(y + Math.sign(y || 1) * d)])
      if (problem(ev, c) === null) return c;
  return null;
}

/** Exact station cut: section equations evaluated at Y, then the absolute pose. */
export function cutStation(ev: EvaluatedAssembly, y: number, pose: PoseName, panelsPerSide: number): StationCut {
  const { lifting } = cutBodies(ev, y);
  const angle = poseAngle(ev.assembly.motion, pose);
  const order = ev.assembly.elementOrder;
  const elements = lifting
    .sort((a, b) => order.indexOf(a.elementId) - order.indexOf(b.elementId))
    .map((c): SectionElement => {
      const raw = c.contour(panelsPerSide);
      return {
        elementId: c.elementId,
        label: ev.assembly.parts.find((p) => p.id === c.elementId)?.name ?? c.elementId,
        chord: c.chord,
        angle: c.incidence + (c.group === 'moving' ? angle : 0),
        contour: c.group === 'moving' ? rotateContour(ev.assembly.motion, angle, raw) : raw,
      };
    });
  const reason = problem(ev, y);
  if (reason) return { ok: false, y, pose, elements, reason, nearestCleanY: nearestCleanStation(ev, y) };
  return { ok: true, y, pose, elements };
}
