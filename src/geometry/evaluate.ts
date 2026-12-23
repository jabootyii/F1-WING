import type { DesignDocument, PoseName, RearWingAssembly } from '../model/document';
import { isWingElement } from '../model/document';
import { hashCoordinates, hashJson } from '../core/hash';
import { ElementLoft, Spine } from './loft';
import { poseAngle, rotateContour } from './motion';
import { registerCoreParts } from '../parts';
import { evaluatePart, type AssemblyContext, type EvaluatedBody, type LiftingCut } from '../parts/registry';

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
  const trim = (side: -1 | 1): number => {
    let y = assembly.halfSpan;
    for (const p of assembly.parts) if (p.kind === 'endplate' && p.side === side) y = Math.min(y, p.innerY);
    return y;
  };
  const ctx: AssemblyContext = { assembly, motion: assembly.motion, spine, loft, trimAbsY: trim };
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

export interface SectionElement { elementId: string; label: string; chord: number; contour: Float64Array }

export type StationCut =
  | { ok: true; y: number; pose: PoseName; elements: SectionElement[] }
  | { ok: false; y: number; pose: PoseName; elements: SectionElement[]; reason: string; nearestCleanY: number | null };

function cutOnce(ev: EvaluatedAssembly, y: number): { lifting: LiftingCut[]; hardware: string[] } {
  const lifting: LiftingCut[] = [];
  const hardware: string[] = [];
  for (const b of ev.bodies) {
    const c = b.cut(y);
    if (!c) continue;
    if (c.kind === 'lifting') lifting.push(c); else if (!hardware.includes(c.label)) hardware.push(c.label);
  }
  return { lifting, hardware };
}

function problem(ev: EvaluatedAssembly, y: number): string | null {
  const { lifting, hardware } = cutOnce(ev, y);
  if (hardware.length) return `The cut passes through the ${hardware[0].toLowerCase()}. The panel method has no model for that solid.`;
  if (lifting.length === 0) return 'The cut is outside the wing.';
  if (lifting.length < ev.assembly.elementOrder.length) return 'The cut falls in the 3 mm moving clearance, where some elements are absent.';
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
  const { lifting } = cutOnce(ev, y);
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
        contour: c.group === 'moving' ? rotateContour(ev.assembly.motion, angle, raw) : raw,
      };
    });
  const reason = problem(ev, y);
  if (reason) return { ok: false, y, pose, elements, reason, nearestCleanY: nearestCleanStation(ev, y) };
  return { ok: true, y, pose, elements };
}
