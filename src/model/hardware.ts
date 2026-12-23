import type { DesignDocument } from './document';
import { sectionPoint } from '../geometry/section';
import { editHardware } from './construct';
import { loftOf } from './commands';

/** Endplate outline and mount edits. */
export const insertCorner = (doc: DesignDocument, id: string, after: number): DesignDocument =>
  editHardware<'endplate'>(doc, id, (p) => {
    const a = p.outline[after];
    const b = p.outline[(after + 1) % p.outline.length];
    if (!a) return p;
    let n = p.outline.length;
    while (p.outline.some((c) => c.id === `c${n}`)) n++;
    const mid = { id: `c${n}`, x: Math.round((a.x + b.x) / 2), z: Math.round((a.z + b.z) / 2), r: Math.round(Math.min(20, Math.hypot(b.x - a.x, b.z - a.z) / 4)) };
    return { ...p, outline: [...p.outline.slice(0, after + 1), mid, ...p.outline.slice(after + 1)] };
  });

export const removeCorner = (doc: DesignDocument, id: string, index: number): DesignDocument =>
  editHardware<'endplate'>(doc, id, (p) => (p.outline.length <= 4 || !p.outline[index] ? p : { ...p, outline: p.outline.filter((_, i) => i !== index) }));

/** Bring the neck back to its seat after the wing has moved. The base stays, the bend is stretched to fit. */
export const reseatPylon = (doc: DesignDocument, id: string): DesignDocument =>
  editHardware<'pylon'>(doc, id, (p) => {
    const [mx, mz] = sectionPoint(loftOf(doc, p.mount.elementId).paramsAt(p.y), p.mount.chordFraction, 1);
    const n = p.path.length - 1;
    const last = p.path[n];
    const [dx, dz] = [mx - last.x, mz + 13 - last.z];
    if (Math.hypot(dx, dz) < 1e-6) return p;
    return { ...p, path: p.path.map((q, i) => ({ ...q, x: q.x + dx * (i / n), z: q.z + dz * (i / n) })) };
  });
