import type { MotionSpec, PartBase, RearWingAssembly } from '../model/document';
import type { ElementLoft, Spine } from '../geometry/loft';
import type { MeshData, Tessellation } from '../geometry/mesh';

/**
 * The component contract. A part supplies evaluated bodies; each body supplies its own
 * tessellation, station cut, named force patch and motion group. The wing editor, the renderer and
 * the solver talk only to these interfaces, so a front wing or a floor can be registered later
 * without touching any of them.
 */
export type MotionGroup = 'fixed' | 'moving';

export interface LiftingCut {
  kind: 'lifting';
  elementId: string;
  bodyId: string;
  group: MotionGroup;
  chord: number;
  /** Corner incidence, degrees. */
  incidence: number;
  /** Counter-clockwise closed contour from the trailing edge, Corner coordinates, interleaved XR,Z. */
  contour(panelsPerSide: number): Float64Array;
}
export interface HardwareCut {
  kind: 'hardware';
  bodyId: string;
  label: string;
  group: MotionGroup;
  /** Why the section solver refuses this cut, when the general reason does not fit. */
  reason?: string;
  /** Closed outline in the cut plane, Corner coordinates, for clearance checks. */
  outline?: () => Float64Array;
}
export type BodyCut = LiftingCut | HardwareCut;

export interface EvaluatedBody {
  id: string;
  partId: string;
  /** Stable name for force integration and tagged export. */
  patch: string;
  label: string;
  group: MotionGroup;
  /** Extent in Y, for cut planning. */
  span: [number, number];
  tessellate(quality: Tessellation): MeshData;
  /** Section at a station, or null when the body does not cross it. */
  cut(y: number): BodyCut | null;
  /** Fixed sampling of the shape used only for the geometry checksum. */
  signature(): Float64Array;
}

export interface AssemblyContext {
  assembly: RearWingAssembly;
  motion: MotionSpec;
  spine: Spine;
  loft(elementId: string): ElementLoft;
  /** |Y| at which every profile still exists on the given side. */
  trimAbsY(side: -1 | 1): number;
  /** |Y| of the endplate's inner face at a height. Differs from `trimAbsY` only when the plate is tilted. */
  trimAt(side: -1 | 1, z: number): number;
}

export interface PartDefinition<P extends PartBase = PartBase> {
  kind: P['kind'];
  evaluate(part: P, ctx: AssemblyContext): EvaluatedBody[];
}

const definitions = new Map<string, PartDefinition>();

export function registerPart<P extends PartBase>(def: PartDefinition<P>): () => void {
  if (definitions.has(def.kind)) throw new Error(`Part kind already registered: ${def.kind}`);
  definitions.set(def.kind, def as unknown as PartDefinition);
  return () => { definitions.delete(def.kind); };
}

export function evaluatePart(part: PartBase, ctx: AssemblyContext): EvaluatedBody[] {
  const def = definitions.get(part.kind);
  if (!def) throw new Error(`No part definition registered for "${part.kind}"`);
  return def.evaluate(part, ctx);
}
