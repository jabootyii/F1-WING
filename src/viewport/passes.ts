import {
  AddEquation, Color, ConstantAlphaFactor, CustomBlending, HalfFloatType, Mesh, NoBlending, OneMinusConstantAlphaFactor, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial,
  Vector2, WebGLRenderTarget, type Texture, type WebGLRenderer,
} from 'three';

const VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Fullscreen helper with the accumulation and output passes. */
export class Passes {
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new Mesh(new PlaneGeometry(2, 2));
  readonly accumulate = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: /* glsl */ `uniform sampler2D tMap; varying vec2 vUv;
      void main(){ gl_FragColor = min(texture2D(tMap, vUv), vec4(24.0)); }`,
    uniforms: { tMap: { value: null } },
    // The weight is a blend constant, so alpha is averaged like the colours.
    depthTest: false, depthWrite: false, transparent: true, blending: CustomBlending, blendEquation: AddEquation,
    blendSrc: ConstantAlphaFactor, blendDst: OneMinusConstantAlphaFactor, blendAlpha: 1,
  });
  readonly output = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      uniform sampler2D tMap; uniform sampler2D tMask; uniform vec2 uPx; uniform float uMask; uniform vec3 uAccent; uniform float uDim; uniform float uFlat;
      varying vec2 vUv;
      // Identity below 0.62, then a smooth shoulder. Near-black studio values keep their exact colour.
      vec3 shoulder(vec3 c){
        float p = max(c.r, max(c.g, c.b));
        const float a = 0.62;
        if (p <= a) return c;
        float q = a + (1.0 - a) * (1.0 - exp(-(p - a) / (1.0 - a)));
        c *= q / p;
        return mix(c, vec3(q), 1.0 - 1.0 / (0.12 * (p - q) + 1.0));
      }
      vec3 toSrgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
      float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void main(){
        vec4 s = texture2D(tMap, vUv);
        vec3 c = shoulder(s.rgb * uDim);
        // Field colours carry alpha 0. They skip the tone curve and stay exactly the colours of the legend.
        if (uFlat > 0.0) c = mix(s.rgb, c, clamp(s.a, 0.0, 1.0));
        if (uMask > 0.0) {
          float hi = 0.0; float lo = 1.0;
          for (int i = 0; i < 8; i++) {
            float an = float(i) * 0.7853982;
            float m = texture2D(tMask, vUv + vec2(cos(an), sin(an)) * uPx).r;
            hi = max(hi, m); lo = min(lo, m);
          }
          c = mix(c, uAccent, (hi - lo) * uMask);
        }
        c = toSrgb(c);
        c += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 17.3) - 1.0) / 255.0;
        gl_FragColor = vec4(c, 1.0);
      }`,
    uniforms: {
      tMap: { value: null }, tMask: { value: null }, uPx: { value: new Vector2() }, uMask: { value: 0 },
      uAccent: { value: new Color('#98D9F0') }, uDim: { value: 1 }, uFlat: { value: 0 },
    },
    depthTest: false, depthWrite: false, blending: NoBlending,
  });

  constructor(private readonly renderer: WebGLRenderer) {
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }
  run(material: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.quad.material = material;
    const auto = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
    this.renderer.autoClear = auto;
  }
  blend(map: Texture, target: WebGLRenderTarget, weight: number): void {
    this.accumulate.uniforms.tMap.value = map;
    this.accumulate.blendAlpha = weight;
    this.run(this.accumulate, target);
  }
  dispose(): void {
    this.quad.geometry.dispose();
    this.accumulate.dispose();
    this.output.dispose();
  }
}

export const hdrTarget = (w: number, h: number, samples: number, depth: boolean): WebGLRenderTarget =>
  new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: HalfFloatType, samples, depthBuffer: depth, stencilBuffer: false });
