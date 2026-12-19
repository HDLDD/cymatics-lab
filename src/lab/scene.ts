import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import type { Variable } from 'three/addons/misc/GPUComputationRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createRadialTable, MEMBRANE_RADIUS, mixRadialProfiles, modeValue, MODES, ORDER_COUNT } from './modes';
import type { LabFrame, LabSettings, Mode, Quality } from './types';
import {
  contactFragment, contactVertex, liquidFragment, liquidVertex,
  sandFragment, sandPositionFragment, sandVelocityFragment, sandVertex,
} from './shaders';

export const SAND_RADIUS = MEMBRANE_RADIUS;
export const GRAIN_FLOOR = 0.045;
const SAND_TEXTURE = { balanced: 176, high: 224 } as const;
const TAU = Math.PI * 2;
const TARGET = new THREE.Vector3(0, -0.12, 0);
const HERO_DIRECTION = new THREE.Vector3(7.6, 8.6, 11.2).normalize();

type Uniforms = Record<string, THREE.IUniform>;
interface SandSimulation {
  gpu: GPUComputationRenderer;
  position: Variable;
  velocity: Variable;
  points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  size: number;
  grainBase: number;
  step: THREE.IUniform<number>;
}

/** One center vertex and closed rings: no degenerate triangles at the pole. */
export function createPolarGeometry(radius = 2.94, radialSegments = 144, angularSegments = 224): THREE.BufferGeometry {
  if (!Number.isFinite(radius) || radius <= 0 || !Number.isInteger(radialSegments)
    || radialSegments < 1 || !Number.isInteger(angularSegments) || angularSegments < 3) {
    throw new RangeError('Polar geometry requires a positive radius and integer radial/angular segments (at least 1/3).');
  }
  const count = 1 + radialSegments * angularSegments;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  normals[1] = 1;
  uvs[0] = uvs[1] = 0.5;
  for (let ring = 1; ring <= radialSegments; ring++) {
    const r = radius * ring / radialSegments;
    for (let angle = 0; angle < angularSegments; angle++) {
      const index = 1 + (ring - 1) * angularSegments + angle;
      const theta = angle / angularSegments * TAU;
      const x = r * Math.cos(theta), z = r * Math.sin(theta);
      positions[index * 3] = x;
      positions[index * 3 + 2] = z;
      normals[index * 3 + 1] = 1;
      uvs[index * 2] = x / (2 * radius) + 0.5;
      uvs[index * 2 + 1] = z / (2 * radius) + 0.5;
    }
  }
  const IndexArray = count > 65535 ? Uint32Array : Uint16Array;
  const indices = new IndexArray(angularSegments * (radialSegments * 2 - 1) * 3);
  let cursor = 0;
  for (let angle = 0; angle < angularSegments; angle++) {
    const next = (angle + 1) % angularSegments;
    indices.set([0, 1 + next, 1 + angle], cursor);
    cursor += 3;
  }
  for (let ring = 1; ring < radialSegments; ring++) {
    for (let angle = 0; angle < angularSegments; angle++) {
      const next = (angle + 1) % angularSegments;
      const a = 1 + (ring - 1) * angularSegments + angle;
      const b = 1 + (ring - 1) * angularSegments + next;
      const c = 1 + ring * angularSegments + angle;
      const d = 1 + ring * angularSegments + next;
      indices.set([a, b, c, b, d, c], cursor);
      cursor += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  // Shader displacement is not reflected by computeBoundingSphere().
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-radius, -0.3, -radius), new THREE.Vector3(radius, 2.1, radius));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), Math.hypot(radius, 1.2));
  return geometry;
}

/** CPU work is initialization-only; all evolving grain state stays on the GPU. */
export function createSandState(size: number, mode: Mode): { positions: Float32Array; velocities: Float32Array } {
  if (!Number.isInteger(size) || size < 1 || size > 512) throw new RangeError('Sand texture size must be an integer from 1 to 512.');
  const count = size * size;
  const positions = new Float32Array(count * 4);
  const velocities = new Float32Array(count * 4);
  let state = (0x5eeda11 + mode.index * 7919) >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    let x = 0, z = 0, best = Infinity;
    // The remaining 14% is a uniform dusting. For the fundamental mode with
    // only the boundary node, best-of sampling naturally concentrates at the lip.
    const nodal = i < Math.floor(count * 0.9);
    const attempts = nodal ? 128 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const radius = SAND_RADIUS * Math.sqrt(random());
      const theta = random() * TAU;
      const px = radius * Math.cos(theta), pz = radius * Math.sin(theta);
      const score = nodal ? Math.abs(modeValue(mode, px / 3, pz / 3)) : 0;
      if (score < best) { best = score; x = px; z = pz; }
      if (score < 0.04) break;
    }
    const seed = random();
    positions.set([x, GRAIN_FLOOR + 0.014 * seed * seed, z, seed], i * 4);
  }
  return { positions, velocities };
}

const finite = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;
const unit = (value: number) => THREE.MathUtils.clamp(finite(value), 0, 1);

/** The app owns the only RAF. update(0, ...) renders without advancing physics. */
export class AcousticScene {
  public readonly renderer: THREE.WebGLRenderer;
  private readonly host: HTMLElement;
  private readonly world = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.08, 100);
  private readonly resources = new Set<{ dispose(): void }>();
  private readonly lightDirection = new THREE.Vector3(-0.6, 1.0, 0.45).normalize();
  private controls?: OrbitControls;
  private observer?: ResizeObserver;
  private simulation?: SandSimulation;
  private plate?: THREE.Mesh;
  private water?: THREE.Mesh;
  private ferro?: THREE.Mesh;
  private keyLight?: THREE.SpotLight;
  private environment?: THREE.WebGLRenderTarget;
  private fieldUniforms: Uniforms = {};
  private modalTable!: ReturnType<typeof createRadialTable>;
  private modalTexture!: THREE.DataTexture;
  private modalWeights = new Float32Array(MODES.length);
  private angularWeights = new Float32Array(ORDER_COUNT);
  private motionUniforms: Uniforms = {};
  private liquidUniforms: Uniforms = {};
  private quality: Quality;
  private currentMode: Mode;
  private width = 1;
  private height = 1;
  private fitDistance = 8;
  private energy = 0;
  private liquidEnergy = 0;
  private cool = 0.5;
  private disposed = false;
  private failure?: Error;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pickPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly pickPoint = new THREE.Vector3();

  public get particleCount(): number { return this.simulation ? this.simulation.size ** 2 : 0; }

  constructor(host: HTMLElement, quality: Quality, initialMode: Mode) {
    this.host = host;
    this.quality = quality;
    this.currentMode = initialMode;
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch (cause) {
      throw new Error('The acoustic scene requires WebGL 2 with hardware acceleration. A WebGL renderer could not be created.', { cause });
    }
    try {
      const gl = this.renderer.getContext();
      if (!('texImage3D' in gl) || !this.renderer.extensions.has('EXT_color_buffer_float')
        || this.renderer.capabilities.maxVertexTextures < 1) {
        throw new Error('The acoustic scene requires WebGL 2, floating-point render targets (EXT_color_buffer_float), and vertex texture sampling.');
      }
      this.renderer.debug.onShaderError = (context, program, vertex, fragment) => {
        this.failure = new Error(`Acoustic scene shader compilation failed: ${context.getProgramInfoLog(program) || context.getShaderInfoLog(vertex) || context.getShaderInfoLog(fragment) || 'unknown GLSL error'}`);
        throw this.failure;
      };
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.12;
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.renderer.setClearColor('#101414', 1);
      this.world.background = new THREE.Color('#101414');
      this.world.fog = new THREE.Fog('#101414', 21, 48);
      const canvas = this.renderer.domElement;
      canvas.style.display = 'block';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.touchAction = 'none';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'Interactive three-dimensional acoustic dish. Drag to rotate; scroll or pinch to zoom.');
      canvas.tabIndex = 0;
      canvas.addEventListener('webglcontextlost', this.onContextLost, false);
      host.appendChild(canvas);
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.enablePan = false;
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.075;
      this.controls.rotateSpeed = 0.65;
      this.controls.zoomSpeed = 0.8;
      this.controls.autoRotate = false;
      this.controls.minPolarAngle = 0.018;
      this.controls.maxPolarAngle = Math.PI * 0.485;
      this.controls.target.copy(TARGET);
      this.makeUniforms(initialMode);
      this.makeStudio();
      this.makeDish();
      this.makeLiquids();
      this.resetView();
      this.setQuality(quality);
      this.observer = new ResizeObserver(this.resize);
      this.observer.observe(host);
      this.resize();
      this.renderer.compile(this.world, this.camera);
      this.renderer.render(this.world, this.camera);
    } catch (cause) {
      this.dispose();
      throw new Error(`Unable to initialize the acoustic scene: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
  }

  private own<T extends { dispose(): void }>(resource: T): T {
    this.resources.add(resource);
    return resource;
  }

  private makeUniforms(mode: Mode): void {
    const table = createRadialTable(512);
    if (table.width < 2 || table.height < 1 || table.data.length !== table.width * table.height * 4) {
      throw new Error('The membrane radial table must contain RGBA floating-point rows indexed by Mode.index.');
    }
    this.modalTable = table;
    this.modalWeights[mode.index] = 1;
    const profiles = new Float32Array(ORDER_COUNT * table.width * 4);
    mixRadialProfiles(table, this.modalWeights, profiles, this.angularWeights);
    const radial = this.own(new THREE.DataTexture(profiles, table.width, ORDER_COUNT, THREE.RGBAFormat, THREE.FloatType));
    this.modalTexture = radial;
    radial.minFilter = radial.magFilter = THREE.NearestFilter;
    radial.generateMipmaps = false;
    radial.colorSpace = THREE.NoColorSpace;
    radial.needsUpdate = true;
    this.fieldUniforms = {
      uRadialTable: { value: radial }, uTableSize: { value: new THREE.Vector2(table.width, ORDER_COUNT) },
      uAngularWeights: { value: this.angularWeights },
    };
    this.motionUniforms = {
      uTime: { value: 0 }, uEnergy: { value: 0 }, uDamping: { value: 0.65 },
      uHigh: { value: 0 }, uSandRadius: { value: SAND_RADIUS }, uGrainFloor: { value: GRAIN_FLOOR },
      uSandDrive: { value: 0 }, uRekick: { value: 0 }, uCool: { value: 0.5 },
      uCorePush: { value: 0 },
    };
    this.liquidUniforms = {
      ...this.fieldUniforms, uTime: this.motionUniforms.uTime,
      uDamping: this.motionUniforms.uDamping, uHigh: this.motionUniforms.uHigh,
      uEnergy: { value: 0 }, uBass: { value: 0 }, uCool: this.motionUniforms.uCool,
    };
  }

  private makeStudio(): void {
    const room = new RoomEnvironment();
    const generator = new THREE.PMREMGenerator(this.renderer);
    try {
      this.environment = generator.fromScene(room, 0.045);
      this.world.environment = this.environment.texture;
      this.world.environmentIntensity = 0.65;
    } finally {
      room.dispose();
      generator.dispose();
    }
    this.world.add(new THREE.HemisphereLight(0xd9e4df, 0x172021, 1.15));
    const key = new THREE.SpotLight(0xfff4dc, 95, 35, Math.PI / 4.4, 0.85, 2);
    key.position.set(-4.5, 8, 4);
    key.target.position.set(0, -0.2, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 24;
    key.shadow.bias = -0.00025;
    key.shadow.normalBias = 0.025;
    key.shadow.radius = 4;
    this.world.add(key, key.target);
    this.keyLight = key;
    const fill = new THREE.DirectionalLight(0xc8e4ed, 1.9);
    fill.position.set(4, 4.5, -5);
    this.world.add(fill);
    const rim = new THREE.DirectionalLight(0xf3f4e7, 1.0);
    rim.position.set(-4, 1.8, -3);
    this.world.add(rim);
    const ground = new THREE.Mesh(this.own(new THREE.PlaneGeometry(70, 70)), this.own(new THREE.ShadowMaterial({ opacity: 0.2 })));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -1.01;
    ground.receiveShadow = true;
    this.world.add(ground);
    const contact = new THREE.Mesh(this.own(new THREE.PlaneGeometry(8.8, 8.8)), this.own(new THREE.ShaderMaterial({
      vertexShader: contactVertex, fragmentShader: contactFragment,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
    })));
    contact.rotation.x = -Math.PI / 2;
    contact.position.y = -1.005;
    this.world.add(contact);
  }

  private makeDish(): void {
    // Radial brushed texture is generated once, never during update().
    const resolution = 256;
    const data = new Uint8Array(resolution * resolution * 4);
    const tint = new Uint8Array(resolution * resolution * 4);
    for (let y = 0; y < resolution; y++) {
      for (let x = 0; x < resolution; x++) {
        const r = Math.hypot(x - resolution / 2, y - resolution / 2);
        const noise = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
        // Fine spun finish: high-frequency rings at low amplitude read as sheen,
        // not the coarse fan-shaped moiré the old 8.7 rad pattern produced.
        const value = 200 + 7 * Math.sin(r * 21.0) + 4 * (noise - Math.floor(noise));
        const offset = (y * resolution + x) * 4;
        data[offset] = data[offset + 1] = data[offset + 2] = value;
        data[offset + 3] = 255;
        // Very soft centre-to-rim gradient so a bare dish still reads as an object.
        const radial = Math.min(1, r / (resolution / 2));
        const shade = 27 + 15 * radial * radial;
        tint[offset] = shade * 0.86;
        tint[offset + 1] = shade;
        tint[offset + 2] = shade * 0.98;
        tint[offset + 3] = 255;
      }
    }
    const bowlTint = this.own(new THREE.DataTexture(tint, resolution, resolution));
    bowlTint.minFilter = THREE.LinearMipmapLinearFilter;
    bowlTint.magFilter = THREE.LinearFilter;
    bowlTint.generateMipmaps = true;
    bowlTint.colorSpace = THREE.SRGBColorSpace;
    bowlTint.needsUpdate = true;
    const brushed = this.own(new THREE.DataTexture(data, resolution, resolution));
    brushed.minFilter = THREE.LinearMipmapLinearFilter;
    brushed.magFilter = THREE.LinearFilter;
    brushed.generateMipmaps = true;
    brushed.needsUpdate = true;
    const dark = this.own(new THREE.MeshStandardMaterial({ color: 0x242e2e, metalness: 0.88, roughness: 0.47 }));
    const face = this.own(new THREE.MeshStandardMaterial({
      color: 0xffffff, metalness: 0.58, roughness: 0.74, map: bowlTint,
      roughnessMap: brushed, bumpMap: brushed, bumpScale: 0.0022, envMapIntensity: 0.5,
    }));
    const silver = this.own(new THREE.MeshStandardMaterial({ color: 0xaab5b2, metalness: 0.96, roughness: 0.25 }));
    const black = this.own(new THREE.MeshStandardMaterial({ color: 0x141b1b, metalness: 0.65, roughness: 0.45 }));
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, y: number) => {
      const object = new THREE.Mesh(this.own(geometry), material);
      object.position.y = y;
      object.castShadow = true;
      object.receiveShadow = true;
      this.world.add(object);
      return object;
    };
    // Open top leaves space for the signed water troughs below the rim.
    mesh(new THREE.CylinderGeometry(3, 2.92, 0.31, 192, 1, true), dark, -0.155);
    const bottom = mesh(new THREE.CircleGeometry(2.925, 192), black, -0.309);
    bottom.rotation.x = -Math.PI / 2;
    this.plate = mesh(new THREE.CircleGeometry(2.99, 192), face, 0);
    this.plate.rotation.x = -Math.PI / 2;
    const lip = mesh(new THREE.TorusGeometry(2.997, 0.028, 12, 224), silver, 0.023);
    lip.rotation.x = Math.PI / 2;
    const lowerLip = mesh(new THREE.TorusGeometry(2.944, 0.014, 8, 192), dark, -0.25);
    lowerLip.rotation.x = Math.PI / 2;
    const fineLip = mesh(new THREE.TorusGeometry(2.925, 0.005, 6, 192), silver, 0.006);
    fineLip.rotation.x = Math.PI / 2;
    mesh(new THREE.CylinderGeometry(0.80, 1.02, 0.53, 96), black, -0.575);
    mesh(new THREE.CylinderGeometry(1.12, 1.22, 0.10, 96), dark, -0.89);
    mesh(new THREE.CylinderGeometry(1.2, 1.18, 0.055, 96), black, -0.967);
    for (let i = 0; i < 3; i++) {
      const angle = i * TAU / 3 + Math.PI / 6;
      const foot = mesh(new THREE.CylinderGeometry(0.19, 0.23, 0.13, 32), black, -0.935);
      foot.position.x = Math.cos(angle) * 1.13;
      foot.position.z = Math.sin(angle) * 1.13;
    }
    const ticks: number[] = [];
    for (let i = 0; i < 120; i++) {
      const angle = i * TAU / 120;
      const inner = i % 10 === 0 ? 2.81 : i % 5 === 0 ? 2.85 : 2.88;
      for (const r of [inner, 2.91]) ticks.push(Math.cos(angle) * r, 0.009, Math.sin(angle) * r);
    }
    const marks = this.own(new THREE.BufferGeometry());
    marks.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
    this.world.add(new THREE.LineSegments(marks, this.own(new THREE.LineBasicMaterial({ color: 0x82908c, transparent: true, opacity: 0.37 }))));
  }

  private makeLiquids(): void {
    const geometry = this.own(createPolarGeometry());
    const make = (ferro: number) => {
      const material = this.own(new THREE.ShaderMaterial({
        uniforms: { ...this.liquidUniforms, uFerro: { value: ferro } },
        vertexShader: liquidVertex, fragmentShader: liquidFragment, side: THREE.DoubleSide,
      }));
      const surface = new THREE.Mesh(geometry, material);
      surface.visible = false;
      // Bounds include the maximum shader displacement, including bass lift.
      surface.frustumCulled = false;
      this.world.add(surface);
      return surface;
    };
    this.water = make(0);
    this.ferro = make(1);
  }

  private makeSand(size: number): SandSimulation {
    const gpu = new GPUComputationRenderer(size, size, this.renderer);
    let points: SandSimulation['points'] | undefined;
    try {
      const state = createSandState(size, this.currentMode);
      const positions = gpu.createTexture();
      const velocities = gpu.createTexture();
      (positions.image.data as Float32Array).set(state.positions);
      (velocities.image.data as Float32Array).set(state.velocities);
      const position = gpu.addVariable('texturePosition', sandPositionFragment, positions);
      const velocity = gpu.addVariable('textureVelocity', sandVelocityFragment, velocities);
      gpu.setVariableDependencies(position, [position, velocity]);
      gpu.setVariableDependencies(velocity, [position, velocity]);
      const step = { value: 0 };
      for (const variable of [position, velocity]) {
        Object.assign(variable.material.uniforms, this.fieldUniforms, this.motionUniforms, { uDt: step });
      }
      const error = gpu.init();
      if (error) throw new Error(`GPU sand initialization failed: ${error}`);
      const previousTarget = this.renderer.getRenderTarget();
      try {
        const gl = this.renderer.getContext();
        for (const variable of [position, velocity]) {
          for (const target of variable.renderTargets) {
            this.renderer.setRenderTarget(target);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
              throw new Error('GPU sand requires complete RGBA32F floating-point framebuffers, which this device could not allocate.');
            }
          }
        }
      } finally {
        this.renderer.setRenderTarget(previousTarget);
      }
      // Compile the actual compute programs with dt=0, preserving the preview.
      gpu.compute();
      const references = new Float32Array(size * size * 2);
      for (let i = 0; i < size * size; i++) {
        references[i * 2] = ((i % size) + 0.5) / size;
        references[i * 2 + 1] = (Math.floor(i / size) + 0.5) / size;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(size * size * 3), 3));
      geometry.setAttribute('reference', new THREE.BufferAttribute(references, 2));
      const grainBase = size >= 224 ? 0.0205 : 0.024;
      const material = new THREE.ShaderMaterial({
        uniforms: {
          uPositions: { value: gpu.getCurrentRenderTarget(position).texture },
          uPointScale: { value: 1 }, uGrainSize: { value: grainBase },
          uPixelRatio: { value: this.renderer.getPixelRatio() }, uGrainLight: { value: this.lightDirection.clone() },
          uCool: this.motionUniforms.uCool,
        },
        vertexShader: sandVertex, fragmentShader: sandFragment,
        transparent: true, depthWrite: true, depthTest: true,
      });
      points = new THREE.Points(geometry, material);
      points.name = 'GPU metallic sand';
      points.frustumCulled = false;
      return { gpu, position, velocity, points, size, grainBase, step };
    } catch (cause) {
      gpu.dispose();
      points?.geometry.dispose();
      points?.material.dispose();
      throw cause;
    }
  }

  private updateModalWeights(weights: Float32Array): void {
    if (weights.every((weight, index) => weight === this.modalWeights[index])) return;
    this.modalWeights.set(weights);
    mixRadialProfiles(this.modalTable, weights, this.modalTexture.image.data as Float32Array, this.angularWeights);
    this.modalTexture.needsUpdate = true;
  }

  private modalIndex = -1;
  private stableSeconds = 0;
  private tappedIndex = -1;
  private rekick = 0;

  public update(dt: number, settings: LabSettings, frame: LabFrame): void {
    if (this.disposed) return;
    if (this.failure) throw this.failure;
    if (settings.quality !== this.quality) this.setQuality(settings.quality);
    const simulation = this.simulation;
    if (!simulation) return;
    const stepTime = THREE.MathUtils.clamp(finite(dt), 0, 0.05);
    const damping = unit(settings.damping);
    this.currentMode = frame.mode;
    if (frame.mode.index !== this.modalIndex) {
      this.modalIndex = frame.mode.index;
      this.stableSeconds = 0;
    } else if (stepTime > 0) {
      this.stableSeconds += stepTime;
    }
    // Only tap once a new mode has settled, so dragging does not shake the dish.
    if (this.stableSeconds >= 0.4 && this.tappedIndex !== this.modalIndex) {
      this.tappedIndex = this.modalIndex;
      this.rekick = 0.32;
    }
    this.updateModalWeights(frame.weights);
    if (stepTime > 0) {
      this.motionUniforms.uDamping.value = damping;
      const baseEnergy = THREE.MathUtils.clamp(finite(frame.audio.energy), 0, 2);
      this.energy = THREE.MathUtils.clamp(baseEnergy * Math.max(0, finite(settings.amplitude)), 0, 2);
      this.motionUniforms.uEnergy.value = this.energy;
      // AGC-normalized energy is small; sqrt keeps grains moving, while amplitude stays linear.
      this.motionUniforms.uSandDrive.value = Math.min(2, Math.sqrt(baseEnergy) * 2.2 * Math.max(0, finite(settings.amplitude)));
      this.motionUniforms.uHigh.value = unit(frame.audio.high);
      let angular = 0, radial = 0;
      for (let i = 0; i < this.modalWeights.length; i++) {
        angular += this.modalWeights[i]! * MODES[i]!.n;
        radial += this.modalWeights[i]! * MODES[i]!.m;
      }
      this.motionUniforms.uCorePush.value = THREE.MathUtils.smoothstep(angular, 5.5, 9.0)
        * THREE.MathUtils.smoothstep(radial, 2.2, 3.8);
      this.liquidUniforms.uBass.value = unit(frame.audio.bass);
      const liquidTarget = Math.min(2, baseEnergy * 2.6 * Math.max(0, finite(settings.amplitude)));
      this.liquidEnergy = THREE.MathUtils.lerp(this.liquidEnergy, liquidTarget, 1 - Math.exp(-stepTime * (5 + damping * 11)));
      this.liquidUniforms.uEnergy.value = this.liquidEnergy;
      // Spectral centroid grade: low content warms the material, highs cool it.
      const coolTarget = THREE.MathUtils.clamp(finite(frame.audio.brightness, 0.5), 0, 1);
      this.cool = THREE.MathUtils.lerp(this.cool, coolTarget, 1 - Math.exp(-stepTime / 1.2));
      this.motionUniforms.uCool.value = this.cool;
      const elapsed = Math.max(0, finite(frame.elapsed));
      this.rekick = Math.max(0, this.rekick - stepTime * 1.3);
      this.motionUniforms.uRekick.value = this.rekick;
      if (settings.medium === 'sand') {
        const steps = Math.ceil(stepTime / (1 / 120));
        simulation.step.value = stepTime / steps;
        for (let i = 0; i < steps; i++) {
          this.motionUniforms.uTime.value = Math.max(0, elapsed - stepTime + (i + 1) * simulation.step.value);
          simulation.gpu.compute();
        }
        simulation.points.material.uniforms.uPositions.value = simulation.gpu.getCurrentRenderTarget(simulation.position).texture;
      }
      this.motionUniforms.uTime.value = elapsed;
    }
    simulation.points.visible = settings.medium === 'sand';
    if (this.water) this.water.visible = settings.medium === 'water';
    if (this.ferro) this.ferro.visible = settings.medium === 'ferro';
    if (this.plate) this.plate.visible = settings.medium !== 'water';
    this.controls?.update();
    this.camera.updateMatrixWorld();
    simulation.points.material.uniforms.uGrainLight.value.copy(this.lightDirection).transformDirection(this.camera.matrixWorldInverse);
    // Dense high-order modes need slightly fatter grains to read as continuous ridges.
    simulation.points.material.uniforms.uGrainSize.value = simulation.grainBase * (1 + 0.02 * (frame.mode.n + frame.mode.m));
    this.renderer.render(this.world, this.camera);
  }

  public setQuality(quality: Quality): void {
    if (this.disposed) return;
    if (this.failure) throw this.failure;
    const size = quality === 'high' ? SAND_TEXTURE.high : SAND_TEXTURE.balanced;
    if (!this.simulation || this.simulation.size !== size) {
      // Build before replacing: an allocation failure does not destroy a usable scene.
      const replacement = this.makeSand(size);
      const old = this.simulation;
      this.simulation = replacement;
      if (old) {
        replacement.points.visible = old.points.visible;
        this.destroySand(old);
      }
      this.world.add(replacement.points);
    }
    this.quality = quality;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'high' ? 1.75 : 1.25));
    if (this.keyLight) {
      const resolution = quality === 'high' ? 1536 : 768;
      if (this.keyLight.shadow.mapSize.x !== resolution) {
        this.keyLight.shadow.map?.dispose();
        this.keyLight.shadow.map = null;
        this.keyLight.shadow.mapSize.set(resolution, resolution);
      }
    }
    this.resize();
  }

  public resetPattern(mode?: Mode): void {
    if (this.disposed) return;
    if (this.failure) throw this.failure;
    if (mode) this.currentMode = mode;
    const old = this.simulation;
    if (old) {
      const replacement = this.makeSand(old.size);
      replacement.points.visible = old.points.visible;
      this.simulation = replacement;
      this.world.add(replacement.points);
      this.destroySand(old);
      this.resize();
    }
    this.rekick = 0.4;
    this.tappedIndex = this.currentMode.index;
    this.liquidEnergy = 0;
    this.liquidUniforms.uEnergy.value = 0;
    this.motionUniforms.uSandDrive.value = 0;
  }

  /** Map a client pointer position onto the dish plane; null outside the plate. */
  public pick(clientX: number, clientY: number): { x: number; z: number } | null {
    if (this.disposed) return null;
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.raycaster.setFromCamera(new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    ), this.camera);
    if (!this.raycaster.ray.intersectPlane(this.pickPlane, this.pickPoint)) return null;
    const { x, z } = this.pickPoint;
    return Math.hypot(x, z) <= SAND_RADIUS ? { x, z } : null;
  }

  /** Screen-space angle (radians) of a dish-plane direction, following the camera. */
  public probeDirection(x: number, z: number, dx: number, dz: number): number | null {
    if (this.disposed) return null;
    const canvas = this.renderer.domElement;
    const from = new THREE.Vector3(x, 0, z).project(this.camera);
    const to = new THREE.Vector3(x + dx * 0.25, 0, z + dz * 0.25).project(this.camera);
    const sx = (to.x - from.x) * canvas.clientWidth / 2;
    const sy = -(to.y - from.y) * canvas.clientHeight / 2;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || (Math.abs(sx) < 0.2 && Math.abs(sy) < 0.2)) return null;
    return Math.atan2(sy, sx);
  }

  /** Presentation mode: slow unattended orbit for screens and recordings. */
  public setPresentation(on: boolean): void {
    if (this.disposed || !this.controls) return;
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.controls.autoRotate = on && !reduced;
    this.controls.autoRotateSpeed = 0.55;
  }

  public resetView(): void {
    if (this.disposed) return;
    // With damping disabled, reset's update consumes and clears all inertia.
    if (this.controls) {
      this.controls.enableDamping = false;
      this.controls.reset();
      this.controls.target.copy(TARGET);
    }
    this.camera.position.copy(HERO_DIRECTION).multiplyScalar(this.fitDistance).add(TARGET);
    this.camera.lookAt(TARGET);
    this.controls?.update();
    if (this.controls) this.controls.enableDamping = true;
  }

  public topView(): void {
    if (this.disposed) return;
    if (this.controls) {
      this.controls.enableDamping = false;
      this.controls.reset();
      this.controls.target.copy(TARGET);
    }
    this.camera.position.copy(TARGET).add(new THREE.Vector3(0, this.fitDistance, this.fitDistance * 0.019));
    this.camera.lookAt(TARGET);
    this.controls?.update();
    if (this.controls) this.controls.enableDamping = true;
  }

  private resize = (): void => {
    if (this.disposed) return;
    const rect = this.host.getBoundingClientRect();
    this.width = Math.max(1, Math.round(rect.width));
    this.height = Math.max(1, Math.round(rect.height));
    const aspect = this.width / this.height;
    const nextFit = Math.max(8, 10.7 / Math.max(aspect, 0.35));
    const target = this.controls?.target ?? TARGET;
    this.camera.position.sub(target).multiplyScalar(nextFit / this.fitDistance).add(target);
    this.fitDistance = nextFit;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    if (this.controls) {
      this.controls.minDistance = this.fitDistance * 0.57;
      this.controls.maxDistance = this.fitDistance * 2.1;
    }
    this.renderer.setSize(this.width, this.height, false);
    if (this.simulation) {
      const uniforms = this.simulation.points.material.uniforms;
      uniforms.uPointScale.value = this.height * this.renderer.getPixelRatio() / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
      uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    }
  };

  private onContextLost = (event: Event): void => {
    event.preventDefault();
    // GPU state is not recoverable from CPU mirrors. Fail explicitly instead of
    // silently presenting a cleared simulation after the browser restores GL.
    this.failure = new Error('The acoustic scene lost its WebGL context. Reload the scene to recreate the GPU simulation; try Balanced quality if this repeats.');
    this.host.dispatchEvent(new CustomEvent('acousticsceneerror', { detail: this.failure }));
  };

  private destroySand(simulation: SandSimulation): void {
    this.world.remove(simulation.points);
    simulation.points.geometry.dispose();
    simulation.points.material.dispose();
    simulation.gpu.dispose();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observer?.disconnect();
    this.controls?.dispose();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost);
    if (this.simulation) this.destroySand(this.simulation);
    this.simulation = undefined;
    this.keyLight?.shadow.dispose();
    this.world.environment = null;
    this.environment?.dispose();
    for (const resource of this.resources) resource.dispose();
    this.resources.clear();
    this.world.clear();
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}
