import { ShapeUtils, Vector2 } from 'three';
import type { Vec3 } from '../core/frames';

/** Surface finish is a display tag only. `patch` on the body is what force integration uses. */
export type Finish = 'pearl' | 'carbon' | 'titanium' | 'graphite' | 'cap';

export interface MeshGroup { finish: Finish; start: number; count: number }

/** Design-frame triangle mesh in millimetres. Triangles wind counter-clockwise seen from the fluid. */
export interface MeshData {
  positions: Float64Array;
  normals: Float32Array;
  /** Millimetres along the surface, so materials can use real-world scale. */
  uvs: Float32Array;
  indices: Uint32Array;
  groups: MeshGroup[];
}

export type Tessellation = 'drag' | 'render' | 'analysis';

export interface Loop { p: Vec3[]; n: Vec3[] }

/**
 * The triangulator leaves out rim points on straight runs, which would open a crack against the neighbouring
 * strip. Put them back: a triangle that spans several rim points is split into a fan over them.
 */
function keepRim(tris: number[][], points: Vec3[]): number[][] {
  const m = points.length;
  const used = new Uint8Array(m);
  const uses = new Map<number, number>();
  const edge = (a: number, b: number) => Math.min(a, b) * m + Math.max(a, b);
  for (const t of tris) for (let k = 0; k < 3; k++) { used[t[k]] = 1; const e = edge(t[k], t[(k + 1) % 3]); uses.set(e, (uses.get(e) ?? 0) + 1); }
  const between = (a: number, b: number): number[] | null => {
    for (const d of [1, m - 1]) {
      const run: number[] = [];
      let i = (a + d) % m;
      while (i !== b && !used[i]) { run.push(i); i = (i + d) % m; }
      if (i === b) return run;
    }
    return null;
  };
  const out: number[][] = [];
  for (const t of tris) {
    let queue = [t];
    for (let k = 0; k < 3; k++) {
      const [a, b] = [t[k], t[(k + 1) % 3]];
      if (uses.get(edge(a, b)) !== 1) continue;
      const run = between(a, b);
      if (!run?.length) continue;
      queue = queue.flatMap((q) => {
        const j = q.findIndex((v, n) => v === a && q[(n + 1) % 3] === b);
        if (j < 0) return [q];
        const c = q[(j + 2) % 3];
        const chain = [a, ...run, b];
        return chain.slice(1).map((v, n) => [chain[n], v, c]);
      });
    }
    out.push(...queue);
  }
  return out;
}

export class MeshBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];
  private groups: MeshGroup[] = [];

  begin(finish: Finish): void {
    this.groups.push({ finish, start: this.idx.length, count: 0 });
  }
  vertex(p: Vec3, n: Vec3, u = 0, v = 0): number {
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }
  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
    this.groups[this.groups.length - 1].count += 3;
  }
  /** Skin successive closed loops of equal length. `flip` reverses the winding. */
  skin(loops: Loop[], flip: boolean): void {
    const m = loops[0].p.length;
    const rows = loops.map((loop, k) => {
      let along = 0;
      return Array.from({ length: m + 1 }, (_, j) => {
        const i = j % m;
        if (j > 0) {
          const a = loop.p[j - 1];
          const b = loop.p[i];
          along += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        }
        return this.vertex(loop.p[i], loop.n[i], along, k * 4);
      });
    });
    for (let k = 0; k + 1 < rows.length; k++)
      for (let j = 0; j < m; j++) {
        const a = rows[k][j];
        const b = rows[k][j + 1];
        const c = rows[k + 1][j + 1];
        const d = rows[k + 1][j];
        if (flip) { this.tri(a, d, c); this.tri(a, c, b); } else { this.tri(a, b, c); this.tri(a, c, d); }
      }
  }
  /** Fill a planar loop. (u,v) are the planar coordinates used for triangulation. */
  fill(loop: Vec3[], normal: Vec3, planar: (p: Vec3) => [number, number]): void {
    // An inset corner can shrink to one point. Repeats confuse the triangulator and carry no shape.
    const points = loop.filter((p, i) => { const q = loop[(i + loop.length - 1) % loop.length]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-6; });
    const pts2 = points.map((p) => new Vector2(...planar(p)));
    const ids = points.map((p, i) => this.vertex(p, normal, pts2[i].x, pts2[i].y));
    for (const [a, b, c] of keepRim(ShapeUtils.triangulateShape(pts2, []), points)) {
      const [pa, pb, pc] = [points[a], points[b], points[c]];
      const e1: Vec3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
      const e2: Vec3 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const d = (e1[1] * e2[2] - e1[2] * e2[1]) * normal[0] + (e1[2] * e2[0] - e1[0] * e2[2]) * normal[1]
        + (e1[0] * e2[1] - e1[1] * e2[0]) * normal[2];
      if (d >= 0) this.tri(ids[a], ids[b], ids[c]); else this.tri(ids[a], ids[c], ids[b]);
    }
  }
  build(): MeshData {
    return {
      positions: new Float64Array(this.pos),
      normals: new Float32Array(this.nor),
      uvs: new Float32Array(this.uv),
      indices: new Uint32Array(this.idx),
      groups: this.groups.filter((g) => g.count > 0),
    };
  }
}

export const normalize = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

export interface MeshAudit {
  triangles: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  inconsistentEdges: number;
  degenerateTriangles: number;
  /** Signed volume, mm³. Positive when triangles face outwards. */
  volume: number;
}

/** Weld by position and count edge defects. A closed, consistently oriented solid returns zeros. */
export function auditMesh(mesh: MeshData, weld = 1e-5): MeshAudit {
  const ids = new Map<string, number>();
  const map = new Uint32Array(mesh.positions.length / 3);
  for (let i = 0; i < map.length; i++) {
    const key = `${Math.round(mesh.positions[i * 3] / weld)},${Math.round(mesh.positions[i * 3 + 1] / weld)},${Math.round(mesh.positions[i * 3 + 2] / weld)}`;
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    map[i] = id;
  }
  const directed = new Map<string, number>();
  let degenerate = 0;
  let volume = 0;
  let triangles = 0;
  const P = mesh.positions;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [ia, ib, ic] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    const [a, b, c] = [map[ia], map[ib], map[ic]];
    if (a === b || b === c || a === c) { degenerate++; continue; }
    triangles++;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) directed.set(`${p},${q}`, (directed.get(`${p},${q}`) ?? 0) + 1);
    const ax = P[ia * 3], ay = P[ia * 3 + 1], az = P[ia * 3 + 2];
    const bx = P[ib * 3], by = P[ib * 3 + 1], bz = P[ib * 3 + 2];
    const cx = P[ic * 3], cy = P[ic * 3 + 1], cz = P[ic * 3 + 2];
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  let boundary = 0;
  let nonManifold = 0;
  let inconsistent = 0;
  const seen = new Set<string>();
  for (const [key, n] of directed) {
    const [p, q] = key.split(',');
    const und = Number(p) < Number(q) ? key : `${q},${p}`;
    if (seen.has(und)) continue;
    seen.add(und);
    const back = directed.get(`${q},${p}`) ?? 0;
    if (n + back === 1) boundary++;
    else if (n + back > 2) nonManifold++;
    else if (n !== back) inconsistent++;
  }
  return { triangles, boundaryEdges: boundary, nonManifoldEdges: nonManifold, inconsistentEdges: inconsistent, degenerateTriangles: degenerate, volume };
}
