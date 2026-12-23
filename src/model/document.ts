/**
 * The authoritative, versioned, serialisable design document.
 * Nothing about React, meshes, cameras or solver output belongs in here.
 * Lengths are millimetres, angles are degrees, camber and thickness are chord fractions.
 */
export const DESIGN_SCHEMA = 'strata.design.v1' as const;

/** Quantities that vary along the span of a wing element. */
export const STATION_KEYS = ['chord', 'camber', 'thickness', 'incidence', 'dx', 'dz'] as const;
export type StationKey = (typeof STATION_KEYS)[number];
export type StationValues = Record<StationKey, number>;

/**
 * A spanwise control station. Values and slopes define a cubic Hermite segment to each neighbour.
 * Storing the slope means a station can later be inserted anywhere without changing the shape.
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
  /** Section origin (leading edge) before spanwise offsets and rise. */
  origin: { x: number; z: number };
  stations: ElementStation[];
  /** True when the inboard portion belongs to the rigid moving group. */
  movableInboard: boolean;
}

export interface OutlineCorner { id: string; x: number; z: number; r: number }

export interface EndplatePart extends PartBase {
  kind: 'endplate';
  side: -1 | 1;
  /** |Y| of the planar inner face. Profiles are trimmed here. */
  innerY: number;
  thickness: number;
  edgeThickness: number;
  taperWidth: number;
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

export type Part = WingElementPart | EndplatePart | PylonPart | PivotPart;

export interface MotionSpec {
  axisX: number;
  axisZ: number;
  movableToAbsY: number;
  fixedFromAbsY: number;
  cornerAngle: number;
  straightAngle: number;
  durationMs: number;
}

export interface RearWingAssembly {
  id: string;
  kind: 'rear-wing';
  /** Translation of the assembly origin in the car frame. A future car owns this value. */
  frame: { x: number; y: number; z: number };
  halfSpan: number;
  spine: { tipRise: number; stations: SpineStation[] };
  /** Streamwise order of the lifting elements. */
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
