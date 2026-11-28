import * as THREE from "three";

/**
 * The Aether Core: a living, shader-driven 3D entity used as the assistant's
 * avatar, the boot sequence centrepiece and the dashboard backdrop.
 *
 * - A noise-displaced plasma sphere with fresnel rim light (surface ripples with
 *   the microphone level while listening and with the voice while speaking)
 * - Expressive eyes that blink and follow the cursor, plus a voice "mouth" bar
 * - Wireframe lattice shell, tilted orbit rings and a swirling particle halo
 * - Optional starfield and scrolling holographic grid floor (dashboard/boot)
 *
 * It is plain Three.js (no React) so callers can drive it at 60fps without
 * re-rendering React components.
 */

export type CoreMode =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "success"
  | "warning"
  | "error"
  | "sleep"
  | "booting";

export type CoreVariant = "hero" | "avatar" | "boot";

export interface CoreSignal {
  mode: CoreMode;
  /** Microphone level 0..1 */
  level: number;
  /** Mouth openness 0..1 while speaking */
  mouth: number;
  /** Gaze -1..1 */
  eyeX: number;
  eyeY: number;
  /** 0 = open, 1 = closed */
  blink: number;
}

export interface AetherCoreOptions {
  variant: CoreVariant;
  /** Where the core sits on screen (0..1 of the canvas), hero/boot only. */
  anchor?: { x: number; y: number };
  /** Lower particle counts and pixel ratio for low-power devices. */
  quality?: "high" | "low";
}

interface Palette {
  primary: THREE.Color;
  secondary: THREE.Color;
  energy: number;
  spin: number;
}

const PALETTES: Record<CoreMode, { primary: THREE.Color; secondary: THREE.Color; energy: number; spin: number }> = {
  idle: { primary: new THREE.Color("#38bdf8"), secondary: new THREE.Color("#f97316"), energy: 0.28, spin: 1 },
  listening: { primary: new THREE.Color("#22d3ee"), secondary: new THREE.Color("#a5f3fc"), energy: 0.45, spin: 1.4 },
  thinking: { primary: new THREE.Color("#a855f7"), secondary: new THREE.Color("#38bdf8"), energy: 0.85, spin: 3.2 },
  speaking: { primary: new THREE.Color("#60a5fa"), secondary: new THREE.Color("#fb923c"), energy: 0.6, spin: 1.8 },
  success: { primary: new THREE.Color("#34d399"), secondary: new THREE.Color("#22d3ee"), energy: 0.55, spin: 1.6 },
  warning: { primary: new THREE.Color("#f59e0b"), secondary: new THREE.Color("#f97316"), energy: 0.5, spin: 1.2 },
  error: { primary: new THREE.Color("#f43f5e"), secondary: new THREE.Color("#fb7185"), energy: 0.5, spin: 0.6 },
  sleep: { primary: new THREE.Color("#475569"), secondary: new THREE.Color("#1e293b"), energy: 0.12, spin: 0.4 },
  booting: { primary: new THREE.Color("#38bdf8"), secondary: new THREE.Color("#f97316"), energy: 0.7, spin: 2.4 },
};

// Ashima Arts 3D simplex noise (MIT) — compact GLSL implementation.
const NOISE_GLSL = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
`;

const CORE_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uEnergy;
uniform float uVoice;
varying vec3 vNormal;
varying vec3 vView;
varying float vDisp;
varying vec3 vPos;
${NOISE_GLSL}
void main(){
  vec3 dir = normalize(position);
  float slow = snoise(dir * 1.4 + vec3(uTime * 0.22, uTime * 0.17, 0.0));
  float fast = snoise(dir * 3.6 - vec3(0.0, uTime * 0.9, uTime * 0.5));
  float disp = slow * (0.05 + 0.09 * uEnergy) + fast * 0.07 * uVoice;
  vDisp = disp;
  vec3 displaced = position + normal * disp;
  vec4 mv = modelViewMatrix * vec4(displaced, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  vPos = position;
  gl_Position = projectionMatrix * mv;
}
`;

const CORE_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uEnergy;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
varying vec3 vNormal;
varying vec3 vView;
varying float vDisp;
varying vec3 vPos;
void main(){
  float facing = max(dot(normalize(vNormal), normalize(vView)), 0.0);
  float fres = pow(1.0 - facing, 2.4);
  float bands = 0.5 + 0.5 * sin(vDisp * 55.0 + uTime * 2.2);
  float scan = 0.5 + 0.5 * sin(vPos.y * 42.0 - uTime * 3.0);
  vec3 deep = uPrimary * 0.12 + uSecondary * 0.04;
  vec3 col = mix(deep, uPrimary, fres);
  col += uPrimary * bands * (0.08 + 0.18 * uEnergy);
  col += uSecondary * smoothstep(0.55, 1.0, bands) * 0.12 * uEnergy;
  col += vec3(1.0) * pow(fres, 5.0) * 0.75;
  col += uPrimary * scan * 0.04;
  float alpha = clamp(0.42 + fres * 0.85, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

const POINTS_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uSize;
uniform float uPixelRatio;
uniform float uFormation;
uniform float uPhase;
attribute float aScale;
attribute float aSeed;
attribute vec3 aOrigin;
varying float vAlpha;
varying float vSeed;
void main(){
  vec3 p = mix(aOrigin, position, uFormation);
  float angle = uPhase * (0.08 + aSeed * 0.12);
  float c = cos(angle), s = sin(angle);
  p.xz = mat2(c, -s, s, c) * p.xz;
  p.y += sin(uTime * 0.6 + aSeed * 30.0) * 0.06;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uSize * aScale * uPixelRatio * (1.0 / -mv.z);
  vAlpha = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 2.0) + aSeed * 40.0));
  vSeed = aSeed;
  gl_Position = projectionMatrix * mv;
}
`;

const POINTS_FRAGMENT = /* glsl */ `
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform float uOpacity;
varying float vAlpha;
varying float vSeed;
void main(){
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv);
  if (d > 0.5) discard;
  float glow = smoothstep(0.5, 0.0, d);
  vec3 col = mix(uPrimary, uSecondary, step(0.86, vSeed));
  gl_FragColor = vec4(col, glow * glow * vAlpha * uOpacity);
}
`;

const GRID_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
void main(){
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const GRID_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uPrimary;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vWorld;
float gridLine(vec2 coord, float width){
  vec2 g = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
  return 1.0 - min(min(g.x, g.y) / width, 1.0);
}
void main(){
  vec2 coord = vWorld.xz * 0.9 + vec2(0.0, uTime * 0.35);
  float line = gridLine(coord, 1.1);
  float major = gridLine(coord * 0.2, 1.4) * 0.6;
  float dist = length(vWorld.xz);
  float fade = smoothstep(26.0, 4.0, dist) * smoothstep(0.0, 3.0, dist + 2.0);
  float pulse = 0.5 + 0.5 * sin(dist * 0.9 - uTime * 1.6);
  vec3 col = uPrimary * (0.55 + 0.45 * pulse);
  gl_FragColor = vec4(col, max(line, major) * fade * uOpacity);
}
`;

const WHITE = new THREE.Color("#ffffff");

function makeGlowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.25, "rgba(255,255,255,0.55)");
    gradient.addColorStop(0.6, "rgba(255,255,255,0.12)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function randomOnSphere(radius: number): THREE.Vector3 {
  const u = Math.random() * 2 - 1;
  const theta = Math.random() * Math.PI * 2;
  const r = Math.sqrt(1 - u * u);
  return new THREE.Vector3(r * Math.cos(theta) * radius, u * radius, r * Math.sin(theta) * radius);
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.damp(current, target, lambda, dt);
}

export function isWebGLAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGLRenderingContext && (canvas.getContext("webgl2") || canvas.getContext("webgl"))
    );
  } catch {
    return false;
  }
}

export class AetherCore {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly clock = new THREE.Clock();
  private readonly root = new THREE.Group();
  private readonly coreGroup = new THREE.Group();
  private readonly coreMaterial: THREE.ShaderMaterial;
  private readonly innerGlow: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly shell: THREE.LineSegments<THREE.WireframeGeometry, THREE.LineBasicMaterial>;
  private readonly rings: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly haloMaterial: THREE.ShaderMaterial;
  private readonly halo: THREE.Points;
  private readonly glowSprite: THREE.Sprite;
  private readonly eyes: THREE.Mesh<THREE.CapsuleGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly mouthBars: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly face = new THREE.Group();
  private starsMaterial: THREE.ShaderMaterial | null = null;
  private stars: THREE.Points | null = null;
  private gridMaterial: THREE.ShaderMaterial | null = null;
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly resizeObserver: ResizeObserver;
  private readonly palette: Palette;
  private readonly variant: CoreVariant;
  private anchor: { x: number; y: number };
  private signal: CoreSignal = { mode: "idle", level: 0, mouth: 0, eyeX: 0, eyeY: 0, blink: 0 };
  private formation = 1;
  private energy = 0.3;
  private voice = 0;
  private spin = 1;
  private pointer = new THREE.Vector2(0, 0);
  private pointerTarget = new THREE.Vector2(0, 0);
  private frameId: number | null = null;
  private running = false;
  private disposed = false;
  private elapsed = 0;
  private swirlPhase = 0;
  private readonly onPointerMove = (event: PointerEvent) => {
    this.pointerTarget.set(
      (event.clientX / window.innerWidth) * 2 - 1,
      -((event.clientY / window.innerHeight) * 2 - 1)
    );
  };
  private readonly onVisibility = () => {
    if (document.hidden) {
      this.pauseLoop();
    } else if (this.running) {
      this.resumeLoop();
    }
  };

  static create(container: HTMLElement, options: AetherCoreOptions): AetherCore | null {
    if (!isWebGLAvailable()) {
      return null;
    }
    try {
      return new AetherCore(container, options);
    } catch (error) {
      console.warn("[AetherCore] WebGL initialisation failed:", error);
      return null;
    }
  }

  private constructor(
    private readonly container: HTMLElement,
    options: AetherCoreOptions
  ) {
    this.variant = options.variant;
    this.anchor = options.anchor ?? { x: 0.5, y: 0.5 };
    const lowQuality = options.quality === "low";

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowQuality ? 1.25 : 2));
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    container.appendChild(this.renderer.domElement);

    const isAvatar = this.variant === "avatar";
    this.camera = new THREE.PerspectiveCamera(isAvatar ? 32 : 42, 1, 0.1, 120);
    this.camera.position.set(0, 0, isAvatar ? 6.2 : 10);

    const base = PALETTES.idle;
    this.palette = {
      primary: base.primary.clone(),
      secondary: base.secondary.clone(),
      energy: base.energy,
      spin: base.spin,
    };

    this.scene.add(this.root);
    this.root.add(this.coreGroup);

    // ── Plasma core ─────────────────────────────────────────────────────────
    const coreGeometry = new THREE.IcosahedronGeometry(1, lowQuality ? 24 : 48);
    this.coreMaterial = new THREE.ShaderMaterial({
      vertexShader: CORE_VERTEX,
      fragmentShader: CORE_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uEnergy: { value: 0.3 },
        uVoice: { value: 0 },
        uPrimary: { value: this.palette.primary.clone() },
        uSecondary: { value: this.palette.secondary.clone() },
      },
    });
    const coreMesh = new THREE.Mesh(coreGeometry, this.coreMaterial);
    coreMesh.renderOrder = 2;
    this.coreGroup.add(coreMesh);
    this.disposables.push(coreGeometry, this.coreMaterial);

    // Bright inner nucleus seen through the translucent shell.
    const innerGeometry = new THREE.SphereGeometry(0.55, 32, 32);
    const innerMaterial = new THREE.MeshBasicMaterial({
      color: this.palette.primary.clone(),
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.innerGlow = new THREE.Mesh(innerGeometry, innerMaterial);
    this.innerGlow.renderOrder = 1;
    this.coreGroup.add(this.innerGlow);
    this.disposables.push(innerGeometry, innerMaterial);

    // ── Lattice shell ───────────────────────────────────────────────────────
    const shellSource = new THREE.IcosahedronGeometry(1.32, 2);
    const shellGeometry = new THREE.WireframeGeometry(shellSource);
    shellSource.dispose();
    const shellMaterial = new THREE.LineBasicMaterial({
      color: this.palette.primary.clone(),
      transparent: true,
      opacity: 0.16,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.shell = new THREE.LineSegments(shellGeometry, shellMaterial);
    this.coreGroup.add(this.shell);
    this.disposables.push(shellGeometry, shellMaterial);

    // ── Orbit rings ─────────────────────────────────────────────────────────
    const ringSpecs = [
      { radius: 1.72, tube: 0.008, tilt: [1.2, 0.2, 0], opacity: 0.55 },
      { radius: 1.95, tube: 0.005, tilt: [1.75, -0.5, 0.3], opacity: 0.35 },
      { radius: 2.25, tube: 0.004, tilt: [0.5, 0.9, -0.2], opacity: 0.22 },
    ];
    for (const spec of ringSpecs) {
      const geometry = new THREE.TorusGeometry(spec.radius, spec.tube, 8, 220);
      const material = new THREE.MeshBasicMaterial({
        color: this.palette.primary.clone(),
        transparent: true,
        opacity: spec.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(geometry, material);
      ring.rotation.set(spec.tilt[0], spec.tilt[1], spec.tilt[2]);
      ring.userData.baseOpacity = spec.opacity;
      this.rings.push(ring);
      this.coreGroup.add(ring);
      this.disposables.push(geometry, material);
    }

    // ── Particle halo ───────────────────────────────────────────────────────
    const haloCount = isAvatar ? 260 : lowQuality ? 900 : 1800;
    const haloPositions = new Float32Array(haloCount * 3);
    const haloOrigins = new Float32Array(haloCount * 3);
    const haloScales = new Float32Array(haloCount);
    const haloSeeds = new Float32Array(haloCount);
    for (let i = 0; i < haloCount; i += 1) {
      const shellRadius = 1.55 + Math.pow(Math.random(), 1.6) * (isAvatar ? 0.9 : 2.2);
      const p = randomOnSphere(shellRadius);
      // Flatten slightly into a disc for a galaxy-like silhouette.
      p.y *= 0.55 + Math.random() * 0.35;
      haloPositions.set([p.x, p.y, p.z], i * 3);
      const origin = randomOnSphere(8 + Math.random() * 14);
      haloOrigins.set([origin.x, origin.y, origin.z], i * 3);
      haloScales[i] = 0.4 + Math.random() * 1.4;
      haloSeeds[i] = Math.random();
    }
    const haloGeometry = new THREE.BufferGeometry();
    haloGeometry.setAttribute("position", new THREE.BufferAttribute(haloPositions, 3));
    haloGeometry.setAttribute("aOrigin", new THREE.BufferAttribute(haloOrigins, 3));
    haloGeometry.setAttribute("aScale", new THREE.BufferAttribute(haloScales, 1));
    haloGeometry.setAttribute("aSeed", new THREE.BufferAttribute(haloSeeds, 1));
    this.haloMaterial = new THREE.ShaderMaterial({
      vertexShader: POINTS_VERTEX,
      fragmentShader: POINTS_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uSize: { value: isAvatar ? 26 : 34 },
        uPixelRatio: { value: this.renderer.getPixelRatio() },
        uFormation: { value: 1 },
        uPhase: { value: 0 },
        uOpacity: { value: 0.85 },
        uPrimary: { value: this.palette.primary.clone() },
        uSecondary: { value: this.palette.secondary.clone() },
      },
    });
    this.halo = new THREE.Points(haloGeometry, this.haloMaterial);
    this.root.add(this.halo);
    this.disposables.push(haloGeometry, this.haloMaterial);

    // ── Soft bloom sprite ───────────────────────────────────────────────────
    const glowTexture = makeGlowTexture();
    const glowMaterial = new THREE.SpriteMaterial({
      map: glowTexture,
      color: this.palette.primary.clone(),
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.glowSprite = new THREE.Sprite(glowMaterial);
    this.glowSprite.scale.setScalar(isAvatar ? 4.6 : 6.5);
    this.glowSprite.renderOrder = 0;
    this.coreGroup.add(this.glowSprite);
    this.disposables.push(glowTexture, glowMaterial);

    // ── Face: eyes + voice bars ─────────────────────────────────────────────
    const eyeGeometry = new THREE.CapsuleGeometry(0.075, 0.2, 6, 16);
    for (const side of [-1, 1]) {
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color("#e0faff"),
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      });
      const eye = new THREE.Mesh(eyeGeometry, material);
      eye.position.set(0.32 * side, 0.16, 1.02);
      eye.userData.side = side;
      this.eyes.push(eye);
      this.face.add(eye);
      this.disposables.push(material);
    }
    this.disposables.push(eyeGeometry);

    const barGeometry = new THREE.BoxGeometry(0.05, 1, 0.02);
    const barCount = 7;
    for (let i = 0; i < barCount; i += 1) {
      const material = new THREE.MeshBasicMaterial({
        color: this.palette.primary.clone(),
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const bar = new THREE.Mesh(barGeometry, material);
      const offset = i - (barCount - 1) / 2;
      bar.position.set(offset * 0.085, -0.3, 1.0 - Math.abs(offset) * 0.012);
      bar.userData.offset = offset;
      bar.scale.y = 0.04;
      this.mouthBars.push(bar);
      this.face.add(bar);
      this.disposables.push(material);
    }
    this.disposables.push(barGeometry);
    this.coreGroup.add(this.face);

    // ── Environment (hero / boot) ───────────────────────────────────────────
    if (!isAvatar) {
      this.createStars(lowQuality ? 1200 : 2600);
    }
    if (this.variant === "hero") {
      this.createGrid();
    }

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  private createStars(count: number): void {
    const positions = new Float32Array(count * 3);
    const origins = new Float32Array(count * 3);
    const scales = new Float32Array(count);
    const seeds = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const p = randomOnSphere(18 + Math.random() * 40);
      positions.set([p.x, p.y, p.z - 10], i * 3);
      origins.set([p.x, p.y, p.z - 10], i * 3);
      scales[i] = 0.5 + Math.random() * 1.6;
      seeds[i] = Math.random();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aOrigin", new THREE.BufferAttribute(origins, 3));
    geometry.setAttribute("aScale", new THREE.BufferAttribute(scales, 1));
    geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
    this.starsMaterial = new THREE.ShaderMaterial({
      vertexShader: POINTS_VERTEX,
      fragmentShader: POINTS_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uSize: { value: 60 },
        uPixelRatio: { value: this.renderer.getPixelRatio() },
        uFormation: { value: 1 },
        uPhase: { value: 0 },
        uOpacity: { value: 0.6 },
        uPrimary: { value: new THREE.Color("#93c5fd") },
        uSecondary: { value: new THREE.Color("#fdba74") },
      },
    });
    this.stars = new THREE.Points(geometry, this.starsMaterial);
    this.scene.add(this.stars);
    this.disposables.push(geometry, this.starsMaterial);
  }

  private createGrid(): void {
    const geometry = new THREE.PlaneGeometry(80, 80, 1, 1);
    this.gridMaterial = new THREE.ShaderMaterial({
      vertexShader: GRID_VERTEX,
      fragmentShader: GRID_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPrimary: { value: new THREE.Color("#38bdf8") },
        uOpacity: { value: 0.32 },
      },
    });
    const grid = new THREE.Mesh(geometry, this.gridMaterial);
    grid.rotation.x = -Math.PI / 2;
    grid.position.y = -3.4;
    this.scene.add(grid);
    this.disposables.push(geometry, this.gridMaterial);
  }

  /** Update the live signal (state, mic level, mouth, gaze, blink). */
  setSignal(partial: Partial<CoreSignal>): void {
    this.signal = { ...this.signal, ...partial };
  }

  /** 0 = scattered particles, 1 = fully formed core (boot animation). */
  setFormation(value: number): void {
    this.formation = THREE.MathUtils.clamp(value, 0, 1);
  }

  setAnchor(anchor: { x: number; y: number }): void {
    this.anchor = anchor;
    this.placeCore();
  }

  start(): void {
    if (this.disposed) return;
    this.running = true;
    this.resumeLoop();
  }

  stop(): void {
    this.running = false;
    this.pauseLoop();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.resizeObserver.disconnect();
    window.removeEventListener("pointermove", this.onPointerMove);
    document.removeEventListener("visibilitychange", this.onVisibility);
    for (const item of this.disposables) {
      try {
        item.dispose();
      } catch {
        /* ignore */
      }
    }
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  private resumeLoop(): void {
    if (this.frameId !== null || this.disposed || document.hidden) return;
    this.clock.getDelta();
    const loop = () => {
      this.frameId = requestAnimationFrame(loop);
      this.render();
    };
    this.frameId = requestAnimationFrame(loop);
  }

  private pauseLoop(): void {
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    // Keep the core a sensible size in narrow/wide hero viewports.
    if (this.variant !== "avatar") {
      const aspectBoost = this.camera.aspect < 1.2 ? 1.25 : 1;
      this.camera.position.z = 10 * aspectBoost;
    }
    this.camera.updateProjectionMatrix();
    this.placeCore();
    const ratio = this.renderer.getPixelRatio();
    this.haloMaterial.uniforms.uPixelRatio.value = ratio;
    if (this.starsMaterial) this.starsMaterial.uniforms.uPixelRatio.value = ratio;
  }

  /** Position the core group so it appears at `anchor` on screen. */
  private placeCore(): void {
    if (this.variant === "avatar") {
      this.root.position.set(0, 0, 0);
      return;
    }
    const distance = this.camera.position.z;
    const visibleHeight = 2 * distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const visibleWidth = visibleHeight * this.camera.aspect;
    this.root.position.set(
      (this.anchor.x - 0.5) * visibleWidth,
      (0.5 - this.anchor.y) * visibleHeight,
      0
    );
  }

  private render(): void {
    const dt = Math.min(0.05, this.clock.getDelta());
    this.elapsed += dt;
    const t = this.elapsed;
    const signal = this.signal;

    // ── Blend palette toward the current mode ──────────────────────────────
    const target = PALETTES[signal.mode] ?? PALETTES.idle;
    const blend = 1 - Math.exp(-4 * dt);
    this.palette.primary.lerp(target.primary, blend);
    this.palette.secondary.lerp(target.secondary, blend);

    const level = THREE.MathUtils.clamp(signal.level, 0, 1);
    const mouth = THREE.MathUtils.clamp(signal.mouth, 0, 1);
    const voiceTarget =
      signal.mode === "listening" ? level : signal.mode === "speaking" ? 0.25 + mouth * 0.9 : 0;
    this.voice = damp(this.voice, voiceTarget, 12, dt);
    this.energy = damp(this.energy, target.energy + this.voice * 0.4, 3, dt);
    this.spin = damp(this.spin, target.spin, 2, dt);

    const primary = this.palette.primary;
    const secondary = this.palette.secondary;

    // ── Core ───────────────────────────────────────────────────────────────
    const u = this.coreMaterial.uniforms;
    u.uTime.value = t;
    u.uEnergy.value = this.energy;
    u.uVoice.value = this.voice;
    (u.uPrimary.value as THREE.Color).copy(primary);
    (u.uSecondary.value as THREE.Color).copy(secondary);

    const formed = THREE.MathUtils.smoothstep(this.formation, 0.35, 1);
    const breathe = 1 + Math.sin(t * 1.6) * 0.015 + this.voice * 0.06;
    this.coreGroup.scale.setScalar(Math.max(0.001, formed * breathe));

    this.innerGlow.material.color.copy(primary);
    this.innerGlow.material.opacity = 0.22 + this.energy * 0.35;
    this.innerGlow.scale.setScalar(0.9 + this.voice * 0.25 + Math.sin(t * 3) * 0.02);

    this.shell.material.color.copy(primary);
    this.shell.material.opacity = 0.08 + this.energy * 0.14;
    this.shell.rotation.y += dt * 0.12 * this.spin;
    this.shell.rotation.x += dt * 0.05 * this.spin;

    this.rings.forEach((ring, index) => {
      ring.material.color.copy(index === 1 ? secondary : primary);
      ring.material.opacity = (ring.userData.baseOpacity as number) * (0.6 + this.energy * 0.7);
      ring.rotation.z += dt * (0.25 + index * 0.12) * this.spin * (index % 2 ? -1 : 1);
    });

    this.glowSprite.material.color.copy(primary);
    this.glowSprite.material.opacity = (0.28 + this.energy * 0.4) * formed;

    // ── Halo ───────────────────────────────────────────────────────────────
    const hu = this.haloMaterial.uniforms;
    hu.uTime.value = t;
    hu.uFormation.value = THREE.MathUtils.smoothstep(this.formation, 0, 0.85);
    this.swirlPhase += dt * this.spin;
    hu.uPhase.value = this.swirlPhase;
    (hu.uPrimary.value as THREE.Color).copy(primary);
    (hu.uSecondary.value as THREE.Color).copy(secondary);

    // ── Face ───────────────────────────────────────────────────────────────
    const blink = THREE.MathUtils.clamp(signal.blink, 0, 1);
    const sleeping = signal.mode === "sleep";
    const thinking = signal.mode === "thinking";
    for (const eye of this.eyes) {
      const side = eye.userData.side as number;
      eye.position.x = 0.32 * side + signal.eyeX * 0.07;
      eye.position.y = 0.16 + signal.eyeY * 0.05 + (thinking ? 0.04 : 0);
      const openness = sleeping ? 0.12 : 1 - blink * 0.92;
      eye.scale.set(1, Math.max(0.08, openness) * (signal.mode === "listening" ? 1.12 : 1), 1);
      eye.material.color.copy(primary).lerp(WHITE, 0.72);
      eye.material.opacity = formed * (sleeping ? 0.4 : 0.95);
    }
    this.mouthBars.forEach((bar) => {
      const offset = bar.userData.offset as number;
      const wave = 0.5 + 0.5 * Math.sin(t * 14 + offset * 1.7);
      const envelope = 1 - Math.abs(offset) / 4.2;
      const amplitude = this.voice * envelope * (0.55 + wave * 0.45);
      bar.scale.y = 0.035 + amplitude * 0.42;
      bar.material.color.copy(signal.mode === "speaking" ? secondary : primary);
      bar.material.opacity = formed * (0.35 + amplitude * 1.6);
    });

    // Face looks toward the cursor; the whole core leans subtly with it.
    this.pointer.lerp(this.pointerTarget, 1 - Math.exp(-3 * dt));
    this.coreGroup.rotation.y = damp(this.coreGroup.rotation.y, this.pointer.x * 0.35 + signal.eyeX * 0.1, 4, dt);
    this.coreGroup.rotation.x = damp(this.coreGroup.rotation.x, -this.pointer.y * 0.22, 4, dt);
    this.coreGroup.position.y = Math.sin(t * 0.9) * (this.variant === "avatar" ? 0.04 : 0.08);

    // ── Environment ────────────────────────────────────────────────────────
    if (this.starsMaterial && this.stars) {
      this.starsMaterial.uniforms.uTime.value = t;
      this.starsMaterial.uniforms.uPhase.value = t * 0.08;
      this.stars.rotation.y = t * 0.006;
    }
    if (this.gridMaterial) {
      this.gridMaterial.uniforms.uTime.value = t;
      (this.gridMaterial.uniforms.uPrimary.value as THREE.Color).copy(primary);
    }
    if (this.variant !== "avatar") {
      // Gentle parallax camera drift.
      this.camera.position.x = damp(this.camera.position.x, this.pointer.x * 0.45, 2, dt);
      this.camera.position.y = damp(this.camera.position.y, this.pointer.y * 0.3 + 0.15, 2, dt);
      this.camera.lookAt(this.root.position.x * 0.35, this.root.position.y * 0.35, 0);
    }

    this.renderer.render(this.scene, this.camera);
  }
}
