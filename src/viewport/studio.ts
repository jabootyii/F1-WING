import {
  AdditiveBlending, BoxGeometry, BufferAttribute, Color, DoubleSide, Mesh, MeshBasicMaterial, PMREMGenerator, PlaneGeometry, Scene,
  type Texture, type WebGLRenderer,
} from 'three';

/**
 * Procedural softbox studio used only for reflections. Directions are in the graphics scene:
 * +x is aft, +y is up, −z is the driver's right.
 */
export function buildStudioEnvironment(renderer: WebGLRenderer, size: number): Texture {
  const scene = new Scene();
  scene.background = new Color(0.012, 0.0135, 0.016);
  // Softboxes with a feathered edge, so reflections roll off instead of ending in a hard line.
  const panel = (w: number, h: number, intensity: number, tint: string, pos: [number, number, number], feather: number) => {
    const g = new PlaneGeometry(w, h, 24, 24);
    const uv = g.getAttribute('uv');
    const base = new Color(tint).multiplyScalar(intensity);
    const colors = new Float32Array(uv.count * 3);
    for (let i = 0; i < uv.count; i++) {
      const edge = (t: number) => { const q = Math.min(1, Math.min(t, 1 - t) / feather); return q * q * (3 - 2 * q); };
      const k = edge(uv.getX(i)) * edge(uv.getY(i));
      colors.set([base.r * k, base.g * k, base.b * k], i * 3);
    }
    g.setAttribute('color', new BufferAttribute(colors, 3));
    const m = new Mesh(g, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, transparent: true, blending: AdditiveBlending, depthWrite: false }));
    m.position.set(...pos);
    m.lookAt(0, 0, 0);
    scene.add(m);
  };
  // One long bank ahead of the wing. Upper surfaces seen from behind mirror it as a single arc.
  panel(17, 1.75, 8.6, '#fff6ec', [-8, 3.75, 0], 0.42);
  // A dim upper fill keeps the rest of the skin satin rather than black.
  panel(16, 5, 0.75, '#e6eef7', [-6, 7.5, 0], 0.5);
  // Slim overhead strip along the span for the nose and trailing-edge lines.
  panel(1.5, 13, 2.6, '#eef4ff', [1.6, 9, 0], 0.3);
  // Side banks for the endplates, higher at the front so each face carries a gradient.
  panel(9, 2.6, 2.6, '#dcecfb', [-3.5, 4.2, 8], 0.45);
  panel(9, 2.6, 2.6, '#dcecfb', [-3.5, 4.2, -8], 0.45);
  panel(5, 1.2, 2.2, '#e8f1fa', [7.5, 1.4, 5.5], 0.4);
  // Raised cameras see the floor in vertical faces. These pools put a gradient on the endplates.
  panel(6.5, 5, 2.3, '#dfe6ec', [-7.6, -2.6, 4.6], 0.5);
  panel(6.5, 5, 2.3, '#dfe6ec', [-7.6, -2.6, -4.6], 0.5);
  // Low strip behind the wing that picks out the undersides and the slots.
  panel(13, 1.1, 3.4, '#ffeedd', [8.5, -1.9, 0], 0.4);
  // Working light for the other elevations. The raised hero camera never mirrors these directions:
  // a wide aft bank for the underside, a forward pool seen in the flaps from behind, side walls for
  // the endplates seen square on.
  panel(24, 3.4, 1.15, '#dde8f2', [9.5, -2.6, 0], 0.5);
  panel(5, 5, 5, '#e3ebf2', [-4.6, -7.4, 0], 0.5);
  panel(2.6, 14, 1.5, '#e8f0f8', [0.5, -8.5, 0], 0.4);
  for (const z of [9.5, -9.5]) panel(11, 4.6, 1.25, '#dfe9f2', [1.2, 0.9, z], 0.5);
  const floor = new Mesh(new BoxGeometry(30, 0.1, 30), new MeshBasicMaterial({ color: new Color(0.02, 0.0215, 0.024) }));
  floor.position.y = -7;
  scene.add(floor);

  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.012, 0.1, 60, { size });
  scene.traverse((o) => { if (o instanceof Mesh) { o.geometry.dispose(); (o.material as MeshBasicMaterial).dispose(); } });
  pmrem.dispose();
  return target.texture;
}
