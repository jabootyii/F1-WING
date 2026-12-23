import raw from '../../Strata-26-Seed.json';
import { hashJson } from '../core/hash';
import type {
  DesignDocument, ElementStation, EndplatePart, OutlineCorner, PivotPart, PylonPart, StationValues, WingElementPart,
} from './document';
import { DESIGN_SCHEMA } from './document';

/** Typed view of the frozen seed. The JSON file itself is never modified. */
export interface SeedProfile { id: string; x0: number; z0: number; c: number; m: number; t: number; theta: number; movableInboard: boolean }
export interface Seed {
  schema: string;
  name: string;
  section: { halfSpan: number; riseAtTip: number };
  profiles: SeedProfile[];
  motion: {
    axisXR: number; axisZ: number; movableToAbsY: number; fixedFromAbsY: number;
    cornerAngleInXZ: number; straightAngleInXZ: number; durationMs: number;
  };
  referenceEnvelopeCornerOnly: { source: string; xrRange: number[]; maxAbsY: number; maxZ: number; minZ: string };
  regression: { trailingEdgesXRZ: number[][]; adjacentGaps: number[]; tolerance: number };
}

export const SEED: Seed = raw as unknown as Seed;
export const SEED_CHECKSUM = hashJson(raw);

const zero = (): StationValues => ({ chord: 0, camber: 0, thickness: 0, incidence: 0, dx: 0, dz: 0 });

const LABELS: Record<string, string> = { main: 'Mainplane', 'flap-1': 'Flap 1', 'flap-2': 'Flap 2' };

function elementFromSeed(p: SeedProfile, halfSpan: number): WingElementPart {
  const v: StationValues = { chord: p.c, camber: p.m, thickness: p.t, incidence: p.theta, dx: 0, dz: 0 };
  const stations: ElementStation[] = [['l', -halfSpan], ['c', 0], ['r', halfSpan]].map(([k, y]) => ({
    id: `${p.id}.${k}`, y: y as number, v: { ...v }, m: zero(),
  }));
  return {
    id: p.id, kind: 'wing-element', name: LABELS[p.id] ?? p.id, role: p.id === 'main' ? 'mainplane' : 'flap', section: 'analytic',
    origin: { x: p.x0, z: p.z0 }, stations, movableInboard: p.movableInboard,
  };
}

/** The raw, untrimmed seed as a document. Used by regression tests only. */
export function rawSeedDocument(seed: Seed = SEED): DesignDocument {
  const h = seed.section.halfSpan;
  return {
    schema: DESIGN_SCHEMA,
    id: 'rw-01-raw',
    name: seed.name,
    derivedFrom: { name: seed.name, schema: seed.schema, checksum: SEED_CHECKSUM },
    notes: 'Untrimmed regression geometry.',
    assembly: {
      id: 'rear-wing', kind: 'rear-wing', frame: { x: 0, y: 0, z: 0 }, halfSpan: h, linked: true,
      spine: {
        tipRise: seed.section.riseAtTip,
        stations: [
          { id: 'spine.l', y: -h, dz: 0, slope: 0 },
          { id: 'spine.c', y: 0, dz: 0, slope: 0 },
          { id: 'spine.r', y: h, dz: 0, slope: 0 },
        ],
      },
      elementOrder: seed.profiles.map((p) => p.id),
      parts: seed.profiles.map((p) => elementFromSeed(p, h)),
      motion: {
        axisX: seed.motion.axisXR, axisZ: seed.motion.axisZ,
        movableToAbsY: seed.motion.movableToAbsY, fixedFromAbsY: seed.motion.fixedFromAbsY,
        cornerAngle: seed.motion.cornerAngleInXZ, straightAngle: seed.motion.straightAngleInXZ,
        durationMs: seed.motion.durationMs, preset: 'seed',
      },
    },
  };
}

/** Counter-clockwise from the lower front corner, XR right, Z up. */
const ENDPLATE_OUTLINE: Omit<OutlineCorner, 'id'>[] = [
  { x: 164, z: 742, r: 34 },
  { x: 300, z: 690, r: 90 },
  { x: 556, z: 690, r: 74 },
  { x: 650, z: 800, r: 60 },
  { x: 636, z: 896, r: 15 },
  { x: 300, z: 872, r: 160 },
  { x: 178, z: 838, r: 30 },
];

export const PYLON_PATH: PylonPart['path'] = [
  { x: 292, z: 506, w: 66, t: 11 },
  { x: 246, z: 574, w: 53, t: 9.5 },
  { x: 187, z: 646, w: 44, t: 8.5 },
  { x: 146, z: 712, w: 38, t: 8 },
  // Half ellipse onto the mount. Its tightest radius, 38 mm, stays above half the blade depth.
  { x: 140, z: 760, w: 35, t: 8 },
  { x: 159.3, z: 795.4, w: 35, t: 8 },
  { x: 206, z: 810, w: 37, t: 8.5 },
  { x: 252.7, z: 795.4, w: 42, t: 9.5 },
  { x: 272, z: 760, w: 49, t: 10.5 },
];

/**
 * RW-01 as installed: the seed profiles exactly as supplied, plus separately modelled endplates,
 * pylons and a pivot. Those three are design choices of this project and are not in the seed.
 */
export function installedSeedDocument(seed: Seed = SEED): DesignDocument {
  const doc = rawSeedDocument(seed);
  const endplate = (side: -1 | 1): EndplatePart => ({
    id: side < 0 ? 'endplate-l' : 'endplate-r', kind: 'endplate', name: side < 0 ? 'Left endplate' : 'Right endplate',
    side, innerY: 566, thickness: 7.5, edgeThickness: 2.4, taperWidth: 26, tilt: 0, edge: 'round',
    outline: ENDPLATE_OUTLINE.map((c, i) => ({ id: `c${i}`, ...c })),
  });
  const pylon = (side: -1 | 1): PylonPart => ({
    id: side < 0 ? 'pylon-l' : 'pylon-r', kind: 'pylon', name: side < 0 ? 'Left pylon' : 'Right pylon',
    y: side * 112, mount: { elementId: 'main', chordFraction: 0.36 }, path: PYLON_PATH.map((p) => ({ ...p })),
  });
  const pivot = (side: -1 | 1): PivotPart => ({
    id: side < 0 ? 'pivot-l' : 'pivot-r', kind: 'pivot', name: side < 0 ? 'Left pivot' : 'Right pivot',
    side, ribThickness: 3, ribMargin: 8.5,
    links: [{ elementId: 'flap-1', chordFraction: 0.5 }, { elementId: 'flap-2', chordFraction: 0.78 }],
  });
  return {
    ...doc,
    id: 'rw-01',
    notes: 'Seed profiles unchanged. Endplates, pylons and pivots are separate construction operations.',
    assembly: {
      ...doc.assembly,
      parts: [...doc.assembly.parts, endplate(-1), endplate(1), pylon(-1), pylon(1), pivot(-1), pivot(1)],
    },
  };
}
