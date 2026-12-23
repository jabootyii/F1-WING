import { useSyncExternalStore } from 'react';
import type { Viewport } from '../viewport/Viewport';

/** Bridge between the imperative viewport and overlays that must follow its camera. */
export const view: { vp: Viewport | null } = { vp: null };
let version = 0;
let signature = '';
const listeners = new Set<() => void>();

export function cameraMoved(): void {
  const vp = view.vp;
  if (!vp) return;
  const s = vp.rig.state;
  const i = vp.rig.insets;
  const next = [s.x, s.y, s.z, s.yaw, s.pitch, s.scale, s.fov, vp.rig.width, vp.rig.height, i.left, i.right, i.top, i.bottom, vp.poseAngle].join();
  if (next === signature) return;
  signature = next;
  version++;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };

/** Re-renders the caller whenever the projection changes. */
export const useCamera = (): Viewport | null => { useSyncExternalStore(subscribe, () => version); return view.vp; };
