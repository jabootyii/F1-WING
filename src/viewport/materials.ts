import {
  CanvasTexture, Color, DoubleSide, MeshPhysicalMaterial, NoColorSpace, RepeatWrapping, ShaderChunk,
  type Material, type Plane, type Texture,
} from 'three';
import type { Finish } from '../geometry/mesh';

const swap = (src: string, from: string, to: string): string => {
  if (!src.includes(from)) throw new Error(`three.js shader chunk changed; cannot patch: ${from.slice(0, 60)}`);
  return src.replace(from, to);
};

/**
 * Lighting split. Diffuse light comes only from the shadowed key and dome samples. Specular light
 * comes only from the softbox environment. Nothing is counted twice, and the soft area shadows
 * converge without scattering point highlights over the clear coat.
 */
/** Total and unoccluded direct light, compared to dim reflections inside slots and under the flaps. */
const VISIBILITY = /* glsl */ `
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular ) && NUM_DIR_LIGHTS > 0
  float gFull = 0.0;
  #pragma unroll_loop_start
  for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
    gFull += saturate( dot( geometryNormal, directionalLights[ i ].direction ) ) * directionalLights[ i ].color.g;
  }
  #pragma unroll_loop_end
  float gVis = gFull > 1e-3 ? mix( 0.22, 1.0, clamp( gLit / gFull, 0.0, 1.0 ) ) : 1.0;
  radiance *= gVis;
  #ifdef USE_CLEARCOAT
    clearcoatRadiance *= gVis;
  #endif
#endif
`;

let physicalPars: string | null = null;
let fragmentMaps: string | null = null;
export function patchLighting(material: Material): void {
  physicalPars ??= swap(
    swap(swap(ShaderChunk.lights_physical_pars_fragment,
      'vec3 irradiance = dotNL * directLight.color;', 'vec3 irradiance = dotNL * directLight.color;\n\tgLit += irradiance.g;'),
      'clearcoatSpecularDirect += ccIrradiance * BRDF_GGX_Clearcoat( directLight.direction, geometryViewDir, geometryClearcoatNormal, material );', ''),
    'reflectedLight.directSpecular += irradiance * specularBRDF * material.multiScatteringCompensation;', '');
  fragmentMaps ??= swap(ShaderChunk.lights_fragment_maps, 'irradiance += getIBLIrradiance( geometryNormal );', 'irradiance += 0.035 * getIBLIrradiance( geometryNormal );');
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', `float gLit = 0.0;\n${physicalPars}`)
      .replace('#include <lights_fragment_maps>', `${fragmentMaps}\n${VISIBILITY}`);
  };
}

/** 2×2 twill as an anisotropy direction map plus a faint tow relief in roughness. */
function twill(): { direction: Texture; rough: Texture } {
  const cells = 4;
  const px = 32;
  const size = cells * px;
  const make = (paint: (warp: boolean, across: number, along: number) => [number, number, number]) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const cx = Math.floor(x / px);
        const cy = Math.floor(y / px);
        const warp = (cx + cy) % 4 < 2;
        const fx = (x % px) / px - 0.5;
        const fy = (y % px) / px - 0.5;
        const [r, g, b] = paint(warp, warp ? fx : fy, warp ? fy : fx);
        const k = (y * size + x) * 4;
        img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b; img.data[k + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
    const t = new CanvasTexture(canvas);
    t.colorSpace = NoColorSpace;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.anisotropy = 8;
    // UVs are millimetres; one tile is four 1.5 mm tows.
    t.repeat.set(1 / 6, 1 / 6);
    return t;
  };
  return {
    direction: make((warp) => (warp ? [128, 255, 200] : [255, 128, 200])),
    rough: make((_w, across) => { const v = 205 + 40 * (2 * Math.abs(across)) ** 3; return [v, v, v]; }),
  };
}

export type MaterialSet = Record<Finish, MeshPhysicalMaterial>;

export function createMaterials(clip: Plane[]): MaterialSet {
  const weave = twill();
  const set: MaterialSet = {
    pearl: new MeshPhysicalMaterial({
      color: new Color('#d3cfc7'), roughness: 0.36, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.11,
    }),
    carbon: new MeshPhysicalMaterial({
      color: new Color('#15171a'), roughness: 0.52, metalness: 0.2, anisotropy: 0.42, anisotropyMap: weave.direction,
      roughnessMap: weave.rough, clearcoat: 0.7, clearcoatRoughness: 0.16,
    }),
    graphite: new MeshPhysicalMaterial({ color: new Color('#24272b'), roughness: 0.42, metalness: 0.1, clearcoat: 0.55, clearcoatRoughness: 0.24 }),
    titanium: new MeshPhysicalMaterial({ color: new Color('#77756f'), roughness: 0.42, metalness: 1 }),
    cap: new MeshPhysicalMaterial({ color: new Color('#24272b'), roughness: 0.6, metalness: 0 }),
  };
  for (const m of Object.values(set)) {
    m.side = DoubleSide;
    m.clippingPlanes = clip;
    patchLighting(m);
  }
  return set;
}
