import type { DesignDocument, PoseName } from '../model/document';
import { hasMotion } from '../model/document';
import { designToScene, designToSI, type Vec3 } from '../core/frames';
import { hashCoordinates } from '../core/hash';
import type { EvaluatedAssembly } from '../geometry/evaluate';
import { auditMesh, type Finish, type MeshAudit, type MeshData } from '../geometry/mesh';
import { poseAngle, rotatePlanar } from '../geometry/motion';
import { SEAT_DEPTH } from '../parts/wingElement';
import { serialiseDesign } from '../model/schema';
import { findDefects } from '../geometry/checks';
import type { EvaluatedBody } from '../parts/registry';

/** Bodies that shape the flow. Screw heads are for the eye only and are listed as left out. */
export const isCosmetic = (b: EvaluatedBody): boolean => b.id.includes('fastener');

/** Rotate a finished mesh into a pose, from its Corner coordinates. */
export function posed(ev: EvaluatedAssembly, b: EvaluatedBody, mesh: MeshData, pose: PoseName): MeshData {
  const angle = poseAngle(ev.assembly.motion, pose);
  if (b.group !== 'moving' || angle === 0) return mesh;
  const m = ev.assembly.motion;
  const positions = mesh.positions.slice();
  const normals = mesh.normals.slice();
  for (let i = 0; i < positions.length; i += 3) {
    [positions[i], positions[i + 2]] = rotatePlanar(m, angle, positions[i], positions[i + 2]);
    const [nx, nz] = rotatePlanar(m, angle, m.axisX + normals[i], m.axisZ + normals[i + 2]);
    normals[i] = nx - m.axisX;
    normals[i + 2] = nz - m.axisZ;
  }
  return { ...mesh, positions, normals };
}

export interface SurfaceEntry { solid: string; bodyId: string; partId: string; patch: string; group: string; audit: MeshAudit; closed: boolean }
export interface SurfaceSet { stl: string; entries: SurfaceEntry[]; meshes: { body: EvaluatedBody; mesh: MeshData }[]; omitted: string[]; geometryHash: string }

const solidName = (b: EvaluatedBody) => `${b.patch}.${b.id.replace(/[^\w]+/g, '_')}`;

/** One named closed solid per body, metres, in the design axes. */
export function buildSurfaces(ev: EvaluatedAssembly, pose: PoseName): SurfaceSet {
  const lines: string[] = [];
  const entries: SurfaceEntry[] = [];
  const meshes: SurfaceSet['meshes'] = [];
  const omitted = ev.bodies.filter(isCosmetic).map((b) => b.id);
  for (const body of ev.bodies) {
    if (isCosmetic(body)) continue;
    const mesh = posed(ev, body, body.tessellate('analysis'), pose);
    const audit = auditMesh(mesh);
    const name = solidName(body);
    meshes.push({ body, mesh });
    entries.push({ solid: name, bodyId: body.id, partId: body.partId, patch: body.patch, group: body.group, audit, closed: audit.boundaryEdges === 0 && audit.nonManifoldEdges === 0 && audit.inconsistentEdges === 0 && audit.volume > 0 });
    lines.push(`solid ${name}`);
    const P = mesh.positions;
    const at = (i: number): Vec3 => designToSI([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
    const f = (v: number) => (Object.is(v, -0) ? 0 : v).toFixed(8);
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [at(mesh.indices[t]), at(mesh.indices[t + 1]), at(mesh.indices[t + 2])];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(n[0], n[1], n[2]);
      if (l < 1e-16) continue;
      lines.push(`facet normal ${(n[0] / l).toFixed(6)} ${(n[1] / l).toFixed(6)} ${(n[2] / l).toFixed(6)}`, 'outer loop', ...[a, b, c].map((p) => `vertex ${f(p[0])} ${f(p[1])} ${f(p[2])}`), 'endloop', 'endfacet');
    }
    lines.push(`endsolid ${name}`);
  }
  return { stl: `${lines.join('\n')}\n`, entries, meshes, omitted, geometryHash: hashCoordinates(meshes.map((m) => m.mesh.positions)) };
}

export function surfaceManifest(doc: DesignDocument, ev: EvaluatedAssembly, pose: PoseName, set: SurfaceSet): object {
  const m = doc.assembly.motion;
  return {
    schema: 'strata.surface.v1', purpose: 'Tagged geometry for meshing. No flow result is included.',
    design: { id: doc.id, name: doc.name, schema: doc.schema, designHash: ev.designHash, shapeHash: ev.shapeHash() },
    pose, movingGroupAngleDeg: poseAngle(m, pose), hinge: hasMotion(doc.assembly) ? { xr: m.axisX, z: m.axisZ, unit: 'mm' } : null,
    file: 'rear-wing.stl', units: 'm', frame: 'X aft from the rear axle (XR), Y to the driver\'s right, Z up',
    geometryHash: set.geometryHash, closed: set.entries.every((e) => e.closed), omitted: { cosmetic: set.omitted },
    joints: `Solids overlap where parts join; profiles continue ${SEAT_DEPTH} mm into the endplates. Take the union in the mesher. No two faces are meant to coincide.`,
    defects: findDefects(ev).map((d) => ({ severity: d.severity, part: d.partId, message: d.message, at: d.at ?? null })),
    solids: set.entries.map((e) => ({ solid: e.solid, body: e.bodyId, part: e.partId, patch: e.patch, group: e.group, closed: e.closed, triangles: e.audit.triangles, volumeMm3: Number(e.audit.volume.toFixed(1)), boundaryEdges: e.audit.boundaryEdges, nonManifoldEdges: e.audit.nonManifoldEdges })),
  };
}

/* --------------------------------------------------------------------- zip */

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** Uncompressed ZIP archive. */
export function zip(files: { name: string; text: string }[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.text);
    const crc = crc32(data);
    const head = (sig: number, extra: number) => {
      const h = new DataView(new ArrayBuffer(extra));
      h.setUint32(0, sig, true);
      const o = sig === 0x02014b50 ? 6 : 4;
      if (o === 6) h.setUint16(4, 20, true);
      h.setUint16(o, 20, true); h.setUint16(o + 2, 0x0800, true);
      h.setUint16(o + 8, 0x21, true); // 1 January 1980, so equal content gives an equal archive
      h.setUint32(o + 10, crc, true); h.setUint32(o + 14, data.length, true); h.setUint32(o + 18, data.length, true); h.setUint16(o + 22, name.length, true);
      return h;
    };
    const local = new Uint8Array(head(0x04034b50, 30).buffer);
    const entry = head(0x02014b50, 46);
    entry.setUint32(42, offset, true);
    parts.push(local, name, data);
    central.push(new Uint8Array(entry.buffer), name);
    offset += local.length + name.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}

export function analysisArchive(doc: DesignDocument, ev: EvaluatedAssembly, poses: PoseName[]): Uint8Array<ArrayBuffer> {
  return zip([
    ...poses.flatMap((pose) => {
      const s = buildSurfaces(ev, pose);
      return [{ name: `${pose}/rear-wing.stl`, text: s.stl }, { name: `${pose}/manifest.json`, text: `${JSON.stringify(surfaceManifest(doc, ev, pose, s), null, 2)}\n` }];
    }),
    { name: 'design.strata.json', text: serialiseDesign(doc) },
  ]);
}

/* --------------------------------------------------------------------- glb */

const LOOK: Record<Finish, { color: [number, number, number]; metal: number; rough: number }> = {
  pearl: { color: [0.78, 0.77, 0.74], metal: 0, rough: 0.32 }, carbon: { color: [0.03, 0.033, 0.037], metal: 0, rough: 0.4 },
  titanium: { color: [0.18, 0.176, 0.16], metal: 1, rough: 0.42 }, graphite: { color: [0.018, 0.02, 0.024], metal: 0.1, rough: 0.42 }, cap: { color: [0.03, 0.033, 0.037], metal: 0, rough: 0.5 },
};

/** glTF 2.0 binary for viewers: metres, Y up, one named node per body in the given pose. */
export function buildGlb(ev: EvaluatedAssembly, pose: PoseName, name: string): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let at = 0;
  const views: object[] = [];
  const accessors: object[] = [];
  const push = (data: Float32Array | Uint32Array, target: number, type: string, count: number, extra: object = {}): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    views.push({ buffer: 0, byteOffset: at, byteLength: bytes.length, target });
    accessors.push({ bufferView: views.length - 1, componentType: data instanceof Float32Array ? 5126 : 5125, count, type, ...extra });
    chunks.push(bytes);
    at += bytes.length;
    return accessors.length - 1;
  };
  const finishes = Object.keys(LOOK) as Finish[];
  const meshes: object[] = [];
  const nodes: object[] = [];
  for (const b of ev.bodies) {
    const m = posed(ev, b, b.tessellate('render'), pose);
    const n = m.positions.length / 3;
    const pos = new Float32Array(n * 3);
    const nor = new Float32Array(n * 3);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      const p = designToScene([m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]]);
      pos.set(p, i * 3);
      const l = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]) || 1;
      nor.set([m.normals[i * 3] / l, m.normals[i * 3 + 2] / l, -m.normals[i * 3 + 1] / l], i * 3);
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos[i * 3 + k]); hi[k] = Math.max(hi[k], pos[i * 3 + k]); }
    }
    const POSITION = push(pos, 34962, 'VEC3', n, { min: lo, max: hi });
    const NORMAL = push(nor, 34962, 'VEC3', n);
    meshes.push({ name: b.id, primitives: m.groups.map((g) => ({ attributes: { POSITION, NORMAL }, indices: push(m.indices.slice(g.start, g.start + g.count), 34963, 'SCALAR', g.count), material: finishes.indexOf(g.finish) })) });
    nodes.push({ name: b.label, mesh: meshes.length - 1, extras: { bodyId: b.id, partId: b.partId, patch: b.patch, group: b.group } });
  }
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0', generator: 'STRATA/26' }, scene: 0, scenes: [{ name, nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: at }],
    materials: finishes.map((f) => ({ name: f, pbrMetallicRoughness: { baseColorFactor: [...LOOK[f].color, 1], metallicFactor: LOOK[f].metal, roughnessFactor: LOOK[f].rough } })),
  }));
  const pad = (n: number) => (4 - (n % 4)) % 4;
  const jl = json.length + pad(json.length);
  const out = new Uint8Array(12 + 8 + jl + 8 + at).fill(0x20, 20, 20 + jl);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, out.length, true);
  v.setUint32(12, jl, true); v.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  v.setUint32(20 + jl, at, true); v.setUint32(24 + jl, 0x004e4942, true);
  let o = 28 + jl;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
