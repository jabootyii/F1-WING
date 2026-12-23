import type { RearWingAssembly, StationKey, WingElementPart } from '../model/document';
import { stationKeys } from '../model/document';
import { hermite, hermiteSlope, type Knot } from './hermite';
import type { SectionParams } from './section';
import { CUBIC_KEYS, CubicShape, type CubicValues } from './cubic';

/** Vertical displacement shared by every profile at span position Y. */
export class Spine {
  private readonly knots: Knot[];
  constructor(private readonly assembly: RearWingAssembly) {
    this.knots = assembly.spine.stations.map((s) => ({ y: s.y, v: s.dz, m: s.slope }));
  }
  rise(y: number): number {
    const s = y / this.assembly.halfSpan;
    return this.assembly.spine.tipRise * s * s + hermite(this.knots, y);
  }
  slope(y: number): number {
    const h = this.assembly.halfSpan;
    return (2 * this.assembly.spine.tipRise * y) / (h * h) + hermiteSlope(this.knots, y);
  }
}

/** The evaluated lofted surface of one lifting element in Corner coordinates. */
export class ElementLoft {
  readonly id: string;
  private readonly knots: Partial<Record<StationKey, Knot[]>>;
  /** Set when a drawn section is the same at every station. */
  private readonly constant: CubicShape | null = null;
  constructor(readonly part: WingElementPart, private readonly spine: Spine) {
    this.id = part.id;
    const knots: Partial<Record<StationKey, Knot[]>> = {};
    for (const k of stationKeys(part.section)) knots[k] = part.stations.map((s) => ({ y: s.y, v: s.v[k] ?? 0, m: s.m[k] ?? 0 }));
    this.knots = knots;
    if (part.section === 'cubic') {
      const first = part.stations[0].v;
      if (part.stations.every((s) => CUBIC_KEYS.every((k) => s.v[k] === first[k] && !s.m[k]))) this.constant = new CubicShape(first as CubicValues);
    }
  }
  value(key: StationKey, y: number): number {
    const k = this.knots[key];
    return k ? hermite(k, y) : 0;
  }
  /** Drawn section at Y, or null for the analytic family. */
  shapeAt(y: number): CubicShape | null {
    if (this.part.section !== 'cubic') return null;
    if (this.constant) return this.constant;
    const v = {} as CubicValues;
    for (const k of CUBIC_KEYS) v[k] = this.value(k, y);
    return new CubicShape(v);
  }
  paramsAt(y: number): SectionParams {
    const cubic = this.shapeAt(y);
    return {
      x: this.part.origin.x + this.value('dx', y),
      z: this.part.origin.z + this.value('dz', y) + this.spine.rise(y),
      chord: this.value('chord', y),
      camber: this.value('camber', y),
      thickness: this.value('thickness', y),
      incidence: this.value('incidence', y),
      ...(cubic ? { cubic } : {}),
    };
  }
}
