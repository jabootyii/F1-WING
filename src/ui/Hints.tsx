import { shownDoc, useStore } from '../store/store';
import { select, setTool } from '../store/actions';
import { defectsOf } from '../store/derived';
import { compareModes } from '../store/compare';
import { findPart, hasMotion, isWingElement } from '../model/document';
import { rotatePlanar } from '../geometry/motion';
import { minus } from './format';
import { useCamera } from './view';

/** One short instruction at a time. Each goes away for good once the person has done it. */
export function Hints() {
  const vp = useCamera();
  const s = useStore((q) => q);
  if (!vp || s.mode !== 'design' || s.overlay || s.draft || s.saveStatus === 'loading') return null;
  const { elementOrder } = s.doc.assembly;
  const done = (id: string) => s.learned.includes(id);
  const element = s.selectedId ? findPart(s.doc, s.selectedId) : undefined;
  let text: React.ReactNode = null;
  if (!elementOrder.length) return null;
  if (s.tool === 'section') { if (!done('drag')) text = 'Drag a square point or a round handle to shape the section. Shift is finer, Esc cancels.'; }
  else if (s.tool === 'span') { if (!done('station') && !s.region) text = 'Double-click the ruler to add a station. Its shape stays the same until you drag it.'; }
  else if (s.tool === 'mechanism') return null;
  else if (!done('select') && !element) text = 'Click a surface to shape it.';
  else if (!done('drag') && element && isWingElement(element)) text = 'Drag a square on the wing. Shift is finer, Esc cancels.';
  else if (elementOrder.length === 1 && !done('flap')) text = 'Add a flap with the plus button on the left.';
  else if (!done('compare') && hasMotion(s.doc.assembly)) text = <>See what Straight does to the load. <button type="button" onClick={compareModes}>Compare modes</button></>;
  if (!text) return null;
  return <p className="hint" data-testid="hint" style={{ left: vp.rig.insets.left, right: vp.rig.insets.right, bottom: vp.rig.insets.bottom + (s.tool === 'span' ? 76 : 20) }}><span>{text}</span></p>;
}

/** Defects marked where they are. A mark found in one position is shown only in that position. */
export function DefectMarks() {
  const vp = useCamera();
  const s = useStore((q) => q);
  if (!vp || s.mode !== 'design' || s.overlay || s.draft || s.scrub !== null) return null;
  const { motion } = shownDoc(s).assembly;
  const list = defectsOf(s.doc).filter((d) => d.at && d.id !== 'travel' && !(d.id.endsWith(':corner') && s.pose !== 'corner') && !(d.id.endsWith(':straight') && s.pose !== 'straight'));
  if (!list.length) return null;
  const angle = vp.poseAngle;
  return (
    <div className="defect-marks">
      {list.map((d) => {
        const [x, y, z] = d.at as readonly [number, number, number];
        const part = findPart(s.doc, d.partId);
        // Marks that carry a position are already posed. The others are stored as drawn and follow their part.
        const posed = /:(corner|straight)$/.test(d.id);
        const moving = !posed && part && isWingElement(part) && part.movableInboard && Math.abs(y) <= motion.movableToAbsY;
        const [px, pz] = moving ? rotatePlanar(motion, angle, x, z) : [x, z];
        const [sx, sy] = vp.project([px, y, pz]);
        return <button key={d.id} type="button" className={`defect-mark ${d.severity}`} style={{ transform: `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)` }} aria-label={minus(d.message)} title={`${minus(d.message)}. ${d.fix}`} onClick={() => { if (part && isWingElement(part) && d.id.startsWith('solid')) { select(d.partId); setTool('section'); } else select(d.partId); }}><i /></button>;
      })}
    </div>
  );
}
