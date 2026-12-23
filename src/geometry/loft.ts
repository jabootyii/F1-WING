import type { RearWingAssembly, StationKey, WingElementPart } from '../model/document';
import { STATION_KEYS } from '../model/document';
import { hermite, hermiteSlope, type Knot } from './hermite';
import type { SectionParams } from './section';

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
  private readonly knots: Record<StationKey, Knot[]>;
  constructor(readonly part: WingElementPart, private readonly spine: Spine) {
    this.id = part.id;
    const knots = {} as Record<StationKey, Knot[]>;
    for (const k of STATION_KEYS) knots[k] = part.stations.map((s) => ({ y: s.y, v: s.v[k], m: s.m[k] }));
    this.knots = knots;
  }
  value(key: StationKey, y: number): number {
    return hermite(this.knots[key], y);
  }
  paramsAt(y: number): SectionParams {
    return {
      x: this.part.origin.x + this.value('dx', y),
      z: this.part.origin.z + this.value('dz', y) + this.spine.rise(y),
      chord: this.value('chord', y),
      camber: this.value('camber', y),
      thickness: this.value('thickness', y),
      incidence: this.value('incidence', y),
    };
  }
}
