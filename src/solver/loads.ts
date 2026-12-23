import type { PanelSolution } from './panel';
import { dynamicPressure, kmhToMs, mmToM } from '../core/units';

/** Fixed reference chord for every section coefficient: the summed RW-01 chords. */
export const REFERENCE_CHORD_MM = 248 + 115 + 88;

export interface FlowCondition { speedKmh: number; rho: number }

/** Dimensionless section force per unit span and dynamic pressure, in metres of chord. */
export interface UnitLoad { id: string; downforce: number; streamwise: number; circulation: number }

/** ∮ −Cp n ds for each contour, in metres. Multiply by q for N/m. Downforce is −Fz. */
export function unitLoads(sol: PanelSolution): UnitLoad[] {
  return sol.ids.map((id, e) => {
    let fx = 0;
    let fz = 0;
    let per = 0;
    for (let p = sol.offsets[e]; p < sol.offsets[e + 1]; p++) {
      const ds = mmToM(sol.len[p]);
      fx += -sol.cp[p] * sol.tz[p] * ds;
      fz += -sol.cp[p] * -sol.tx[p] * ds;
      per += ds;
    }
    // Kutta–Joukowski: L′ = ρUΓ, so L′/q = 2Γ/U. Counter-clockwise circulation gives downforce.
    return { id, downforce: -fz, streamwise: fx, circulation: 2 * sol.gamma[e] * per };
  });
}

/** Streamwise position at which the vertical pressure force acts, mm. Null when it nearly cancels. */
export function centreOfPressure(sol: PanelSolution): number | null {
  let f = 0;
  let m = 0;
  let size = 0;
  for (let p = 0; p < sol.n; p++) {
    const d = -sol.cp[p] * sol.tx[p] * sol.len[p];
    f += d;
    m += d * sol.xc[p];
    size += Math.abs(d);
  }
  return Math.abs(f) > 0.02 * size ? m / f : null;
}

export interface SectionLoads {
  q: number;
  /** N per metre of span. */
  downforce: number;
  perElement: { id: string; downforce: number; share: number }[];
  /** Downforce coefficient on the fixed reference chord. Null when there is no flow. */
  coefficient: number | null;
  referenceChordMm: number;
  /** Should vanish for a closed inviscid system. A discretisation check, not a drag prediction. */
  streamwiseClosure: number;
  /** Relative difference between the pressure integral and Kutta–Joukowski. */
  circulationMismatch: number;
}

export function sectionLoads(unit: UnitLoad[], flow: FlowCondition): SectionLoads {
  const q = dynamicPressure(flow.rho, kmhToMs(flow.speedKmh));
  const total = unit.reduce((a, u) => a + u.downforce, 0);
  const circ = unit.reduce((a, u) => a + u.circulation, 0);
  const cRef = mmToM(REFERENCE_CHORD_MM);
  return {
    q,
    downforce: q * total,
    perElement: unit.map((u) => ({ id: u.id, downforce: q * u.downforce, share: total !== 0 ? u.downforce / total : 0 })),
    coefficient: q > 0 ? total / cRef : null,
    referenceChordMm: REFERENCE_CHORD_MM,
    streamwiseClosure: unit.reduce((a, u) => a + u.streamwise, 0) / cRef,
    circulationMismatch: total !== 0 ? Math.abs(circ - total) / Math.abs(total) : 0,
  };
}
