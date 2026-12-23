import { CUBIC_KEYS, type CubicKey } from '../geometry/cubic';

/**
 * The authoritative, versioned, serialisable design document.
 * Nothing about React, meshes, cameras or solver output belongs in here.
 * Lengths are millimetres, angles are degrees, section shapes are chord fractions.
 */
export const DESIGN_SCHEMA = 'strata.design.v2' as const;

/**
 * Quantities that vary along the span of a wing element. Placement is shared by both section
 * families. The shape keys depend on the family, so there is one source of truth for each shape.
 */
export const PLACE_KEYS = ['chord', 'incidence', 'dx', 'dz'] as const;
export const ANALYTIC_KEYS = ['camber', 'thickness'] as const;
export type StationKey = (typeof PLACE_KEYS)[number] | (typeof ANALYTIC_KEYS)[number] | CubicKey;
export type StationValues = Partial<Record<StationKey, number>> & Record<(typeof PLACE_KEYS)[number], number>;

/** `analytic` is the seed's equation. `cubic` is a section drawn with two cubic curves per surface. */
export type SectionFamily = 'analytic' | 'cubic';
export const shapeKeys = (f: SectionFamily): readonly StationKey[] => (f === 'cubic' ? CUBIC_KEYS : ANALYTIC_KEYS);
export const stationKeys = (f: SectionFamily): readonly StationKey[] => [...PLACE_KEYS, ...shapeKeys(f)];

/**
 * A spanwise control station. Values and slopes define a cubic Hermite segment to each neighbour.
 * Storing the slope means a station can be inserted anywhere without changing the shape.
 */
export interface ElementStation {
  id: string;
  y: number;
  v: StationValues;
  /** d(value)/dY, per millimetre. */
  m: StationValues;
}

export interface SpineStation { id: string; y: number; dz: number; slope: number }

export interface PartBase { id: string; kind: string; name: string }

export interface WingElementPart extends PartBase {
  kind: 'wing-element';
  role: 'mainplane' | 'flap';
  section: SectionFamily;
  /** Section origin (leading edge) before spanwise offsets and rise. */
  origin: { x: number; z: number };
  stations: ElementStation[];
  /** True when the inboard portion belongs to the rigid moving group. */
  movableInboard: boolean;
}

export interface OutlineCorner { id: string; x: number; z: number; r: number }

export type EdgeTreatment = 'round' | 'chamfer' | 'square';
/** Height at which a tilted endplate meets its nominal inner station. */
export const TILT_Z = 800;

export interface EndplatePart extends PartBase {
  kind: 'endplate';
  side: -1 | 1;
  /** |Y| of the planar inner face. Profiles are trimmed here. */
  innerY: number;
  thickness: number;
  edgeThickness: number;
  taperWidth: number;
  /** Degrees the plate leans outboard towards its top, about the line Y = innerY, Z = 800. */
  tilt: number;
  edge: EdgeTreatment;
  outline: OutlineCorner[];
}

export interface PylonPart extends PartBase {
  kind: 'pylon';
  y: number;
  /** Element the swan neck lands on, and where along its upper surface. */
  mount: { elementId: string; chordFraction: number };
  /** Centreline from the base to just above the mount, in the XR,Z plane. */
  path: { x: number; z: number; w: number; t: number }[];
}

export interface PivotPart extends PartBase {
  kind: 'pivot';
  side: -1 | 1;
  ribThickness: number;
  ribMargin: number;
  links: { elementId: string; chordFraction: number }[];
}

/** Thin tab on the upper trailing edge of one element, over part of the span. It moves with that element. */
export interface GurneyPart extends PartBase {
  kind: 'gurney';
  elementId: string;
  /** Along the local normal, from the upper surface. */
  height: number;
  thickness: number;
  fromY: number;
  toY: number;
}

export type Part = WingElementPart | EndplatePart | PylonPart | PivotPart | GurneyPart;

export type MotionPreset = 'seed' | 'larger-opening' | 'high-rotation' | 'custom';

export interface MotionSpec {
  axisX: number;
  axisZ: number;
  movableToAbsY: number;
  fixedFromAbsY: number;
  cornerAngle: number;
  straightAngle: number;
  durationMs: number;
  preset: MotionPreset;
}

export interface RearWingAssembly {
  id: string;
  kind: 'rear-wing';
  /** Translation of the assembly origin in the car frame. A future car owns this value. */
  frame: { x: number; y: number; z: number };
  halfSpan: number;
  /** Left and right are edited together. Breaking the link changes no geometry. */
  linked: boolean;
  spine: { tipRise: number; stations: SpineStation[] };
  /** Streamwise order of the lifting elements. Empty in a blank project. */
  elementOrder: string[];
  parts: Part[];
  motion: MotionSpec;
}

export interface DesignDocument {
  schema: typeof DESIGN_SCHEMA;
  id: string;
  name: string;
  derivedFrom: { name: string; schema: string; checksum: string } | null;
  notes: string;
  assembly: RearWingAssembly;
}

export type PoseName = 'corner' | 'straight';

export const isWingElement = (p: PartBase): p is WingElementPart => p.kind === 'wing-element';

export const findPart = (doc: DesignDocument, id: string): Part | undefined =>
  doc.assembly.parts.find((p) => p.id === id);

export function wingElements(assembly: RearWingAssembly): WingElementPart[] {
  return assembly.elementOrder.map((id) => {
    const part = assembly.parts.find((p) => p.id === id);
    if (!part || !isWingElement(part)) throw new Error(`Element order names a missing element: ${id}`);
    return part;
  });
}

/** The rigid moving group exists only when an element is assigned to it. */
export const movingElements = (a: RearWingAssembly): WingElementPart[] => wingElements(a).filter((e) => e.movableInboard);
export const hasMotion = (a: RearWingAssembly): boolean => movingElements(a).length > 0 && a.motion.straightAngle !== a.motion.cornerAngle;

/** Span positions at which any element or the spine has a control station. */
export function wingStations(a: RearWingAssembly): number[] {
  const ys = [...a.spine.stations.map((s) => s.y), ...wingElements(a).flatMap((e) => e.stations.map((s) => s.y))].sort((p, q) => p - q);
  return ys.filter((y, i) => i === 0 || y - ys[i - 1] > 1e-6);
}
