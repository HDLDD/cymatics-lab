import { ORDER_COUNT } from './modes';

// Explicit radial interpolation avoids requiring floating-point linear filtering.
export const modalFieldGLSL = /* glsl */ `
uniform sampler2D uRadialTable;
uniform vec2 uTableSize;
uniform float uAngularWeights[${ORDER_COUNT}];

float radialValue(float radius, float row) {
  float sampleIndex = clamp(radius, 0.0, 1.0) * (uTableSize.x - 1.0);
  float left = floor(sampleIndex);
  float v = (row + 0.5) / uTableSize.y;
  float a = texture2D(uRadialTable, vec2((left + 0.5) / uTableSize.x, v)).r;
  float b = texture2D(uRadialTable, vec2((min(left + 1.0, uTableSize.x - 1.0) + 0.5) / uTableSize.x, v)).r;
  return mix(a, b, fract(sampleIndex));
}

float modalField(vec2 worldXZ) {
  vec2 p = worldXZ / 3.0;
  float radius = length(p);
  if (radius >= 1.0) return 0.0;
  float theta = radius < 0.000001 ? 0.0 : atan(p.y, p.x);
  float field = 0.0;
  for (int n = 0; n < ${ORDER_COUNT}; n++) {
    if (uAngularWeights[n] > 0.0) {
      field += radialValue(radius, float(n)) * cos(float(n) * theta);
    }
  }
  return field;
}
`;

// Both ping-pong variables evaluate the same symplectic step from OLD textures.
// This avoids mixing a next-frame velocity with a previous-frame position.
const sandStepGLSL = /* glsl */ `
${modalFieldGLSL}
uniform float uDt;
uniform float uTime;
uniform float uEnergy;
uniform float uSandDrive;
uniform float uCorePush;
uniform float uDamping;
uniform float uHigh;
uniform float uSandRadius;
uniform float uGrainFloor;
uniform float uRekick;

float hashSeed(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
float potential(vec2 p) { float f = modalField(p); return f * f; }

void sandStep(vec4 oldPosition, vec3 oldVelocity, out vec3 p, out vec3 v) {
  p = oldPosition.xyz;
  v = oldVelocity;
  if (uDt <= 0.0) return;
  float seed = oldPosition.w;
  float floorY = uGrainFloor + 0.014 * seed * seed;
  float contact = 1.0 - smoothstep(floorY + 0.006, floorY + 0.09, p.y);
  float energy = clamp(uSandDrive, 0.0, 2.0);
  float damping = clamp(uDamping, 0.0, 1.0);
  const float e = 0.012;
  vec2 gradient = vec2(
    potential(p.xz + vec2(e, 0.0)) - potential(p.xz - vec2(e, 0.0)),
    potential(p.xz + vec2(0.0, e)) - potential(p.xz - vec2(0.0, e))
  ) / (2.0 * e);
  float slope = length(gradient);
  vec2 direction = slope > 0.0001 ? gradient / slope : vec2(0.0);
  // Flat near-zero plateaus (the centre of high-order modes) get no pull;
  // elsewhere grains are driven firmly onto the nodal set.
  float pull = smoothstep(0.015, 0.1, slope);
  gradient /= max(1.0, slope / 3.5);
  v.xz -= gradient * energy * (8.0 + 24.0 * contact) * pull * uDt;
  v.xz *= exp(-uDt * (0.45 + damping + contact * (1.75 + 14.0 * damping)));
  v.y -= 6.8 * uDt;
  v.y *= exp(-uDt * (0.12 + 0.9 * damping));

  // Drive only at contact, in short periodic impulses. No energy -> no drive.
  float beat = fract(uTime * 6.0 + seed);
  if (energy > 0.00001 && p.y <= floorY + 0.022 && beat < uDt * 6.0) {
    float field = abs(modalField(p.xz));
    float kick = energy * (0.13 + 2.4 * pow(field, 0.65)) * (1.0 - 0.55 * damping);
    v.y = max(v.y, kick);
    float direction = 6.2831853 * hashSeed(seed + floor(uTime * 6.0));
    v.xz += vec2(cos(direction), sin(direction)) * energy * (0.018 + 0.1 * uHigh) * field;
  }
  v.xz = clamp(v.xz, vec2(-5.0), vec2(5.0));
  v.y = clamp(v.y, -7.0, 5.5);
  // Light drift along nodal lines fills gaps without washing out the pattern.
  if (energy > 0.02 && p.y <= floorY + 0.05) {
    float nearLine = 1.0 - smoothstep(0.15, 0.55, slope);
    if (slope > 0.002) {
      vec2 tangent = vec2(-direction.y, direction.x);
      float wander = hashSeed(seed * 37.0 + floor(uTime * 16.0)) * 2.0 - 1.0;
      v.xz += tangent * wander * energy * nearLine * 13.0 * uDt;
    } else {
      float drift = 6.2831853 * hashSeed(seed * 37.0 + floor(uTime * 16.0));
      v.xz += vec2(cos(drift), sin(drift)) * energy * 0.33 * uDt;
    }
  }
  // Wide flat cores of high-order modes barely pull grains; a gentle outward
  // bias lets them reach the first inner nodal ring instead of piling up.
  float coreRadius = length(p.xz);
  float coreBand = 1.0 - smoothstep(uSandRadius * 0.40, uSandRadius * 0.62, coreRadius);
  if (uCorePush > 0.001 && energy > 0.02 && coreBand > 0.001 && p.y <= floorY + 0.06) {
    float flatness = 1.0 - smoothstep(0.03, 0.12, slope);
    v.xz += (p.xz / max(coreRadius, 0.0001)) * coreBand * flatness * energy * 1.8 * uCorePush * uDt;
  }
  // The fixed rim is a node for every mode, so an unreachable lip plus inward
  // recovery prevents grains from staying pinned to the boundary ring.
  float rimBand = smoothstep(uSandRadius * 0.96, uSandRadius, length(p.xz));
  v.xz -= (p.xz / max(length(p.xz), 0.0001)) * rimBand * 26.0 * uDt;
  if (uRekick > 0.01 && p.y <= floorY + 0.03) {
    float angle = 6.2831853 * hashSeed(seed + 91.7);
    v.xz += vec2(cos(angle), sin(angle)) * uRekick * (0.08 + 0.12 * seed);
    v.y = max(v.y, uRekick * (0.12 + 0.1 * seed));
    // A fresh mode must still be able to reclaim grains piled on the old rim ring.
    float radiusNow = length(p.xz);
    if (radiusNow > uSandRadius * 0.72) {
      v.xz -= (p.xz / max(radiusNow, 0.0001)) * uRekick * (2.4 + 1.0 * seed);
    }
  }
  p += v * uDt;
  if (p.y < floorY) {
    p.y = floorY;
    v.y = abs(v.y) * mix(0.42, 0.08, damping);
    if (v.y < 0.055) v.y = 0.0;
  }
  float radius = length(p.xz);
  if (radius > uSandRadius) {
    vec2 normal = p.xz / radius;
    p.xz = normal * uSandRadius;
    v.xz = v.xz * 0.25 - normal * 0.35;
  }
}
`;

export const sandPositionFragment = /* glsl */ `
${sandStepGLSL}
void main() {
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec4 oldPosition = texture2D(texturePosition, uv);
  vec3 oldVelocity = texture2D(textureVelocity, uv).xyz;
  vec3 p; vec3 v;
  sandStep(oldPosition, oldVelocity, p, v);
  gl_FragColor = vec4(p, oldPosition.w);
}
`;

export const sandVelocityFragment = /* glsl */ `
${sandStepGLSL}
void main() {
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec4 oldPosition = texture2D(texturePosition, uv);
  vec3 oldVelocity = texture2D(textureVelocity, uv).xyz;
  vec3 p; vec3 v;
  sandStep(oldPosition, oldVelocity, p, v);
  gl_FragColor = vec4(v, 0.0);
}
`;

export const sandVertex = /* glsl */ `
uniform sampler2D uPositions;
uniform float uPointScale;
uniform float uGrainSize;
uniform float uPixelRatio;
attribute vec2 reference;
varying float vSeed;
varying float vHeight;
void main() {
  vec4 grain = texture2D(uPositions, reference);
  vSeed = grain.w;
  vHeight = grain.y;
  vec4 eye = modelViewMatrix * vec4(grain.xyz, 1.0);
  gl_Position = projectionMatrix * eye;
  gl_PointSize = clamp(uGrainSize * (0.78 + 0.44 * grain.w) * uPointScale / max(0.1, -eye.z), 1.0, 10.0 * uPixelRatio);
}
`;

export const sandFragment = /* glsl */ `
uniform vec3 uGrainLight;
uniform float uCool;
varying float vSeed;
varying float vHeight;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  q.y = -q.y;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float alpha = smoothstep(1.0, 0.30, r2);
  vec3 normal = normalize(vec3(q, sqrt(max(0.0, 1.0 - r2))));
  vec3 light = normalize(uGrainLight);
  float diffuse = max(dot(normal, light), 0.0);
  vec3 halfVector = normalize(light + vec3(0.0, 0.0, 1.0));
  float specular = pow(max(dot(normal, halfVector), 0.0), 24.0);
  float rim = pow(1.0 - normal.z, 3.0);
  vec3 gold = mix(vec3(0.36, 0.225, 0.085), vec3(0.77, 0.59, 0.32), vSeed);
  vec3 color = gold * (0.68 + 0.70 * diffuse);
  color += vec3(1.0, 0.89, 0.65) * specular * (0.55 + 0.35 * vSeed);
  color += vec3(0.18, 0.20, 0.18) * rim;
  color += vec3(0.035, 0.030, 0.020) * (1.0 - r2);
  color *= 0.92 + 0.08 * smoothstep(0.04, 0.6, vHeight);
  color *= mix(vec3(1.08, 1.0, 0.9), vec3(0.88, 0.98, 1.12), uCool);
  gl_FragColor = vec4(color, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const surfaceHeightGLSL = /* glsl */ `
${modalFieldGLSL}
uniform float uTime;
uniform float uEnergy;
uniform float uBass;
uniform float uHigh;
uniform float uFerro;
uniform float uDamping;

float surfaceHeight(vec2 p) {
  float field = modalField(p);
  float edge = 1.0 - smoothstep(2.82, 2.94, length(p));
  float energy = min(uEnergy, 1.2);
  float detail = sin(p.x * 29.0 + uTime * 1.7) * cos(p.y * 31.0 - uTime * 1.3);
  if (uFerro > 0.5) {
    // Deliberately stylized magnetic-fluid extension, not membrane physics.
    float spike = pow(abs(field), 8.0);
    float lift = min(1.7, (1.35 + 1.25 * uBass) * energy);
    float micro = pow(max(0.0, detail), 8.0) * 0.042 * uHigh * energy * abs(field);
    return 0.035 + edge * (spike * lift + micro);
  }
  // Slowed phase makes the signed membrane displacement legible, not acoustic-time accurate.
  float wave = field * cos(uTime * 2.65);
  float ripples = detail * 0.006 * uHigh * (1.0 - 0.6 * uDamping);
  return 0.032 + edge * (min(energy * 0.42, 0.26) * wave + energy * ripples);
}
`;

export const liquidVertex = /* glsl */ `
${surfaceHeightGLSL}
varying vec3 vWorldPosition;
varying vec3 vWorldNormal;
varying float vHeight;
void main() {
  vec2 p = position.xz;
  float height = surfaceHeight(p);
  const float e = 0.008;
  float dx = (surfaceHeight(p + vec2(e, 0.0)) - surfaceHeight(p - vec2(e, 0.0))) / (2.0 * e);
  float dz = (surfaceHeight(p + vec2(0.0, e)) - surfaceHeight(p - vec2(0.0, e))) / (2.0 * e);
  vec3 localNormal = normalize(vec3(-dx, 1.0, -dz));
  vec4 world = modelMatrix * vec4(p.x, height, p.y, 1.0);
  vWorldPosition = world.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * localNormal);
  vHeight = height;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const liquidFragment = /* glsl */ `
uniform float uFerro;
uniform float uCool;
varying vec3 vWorldPosition;
varying vec3 vWorldNormal;
varying float vHeight;

// Broad photographic softboxes in the reflected direction. These vary with the
// displaced normal, not with a painted flat UV pattern.
vec3 studioReflection(vec3 r) {
  vec3 color = mix(vec3(0.006, 0.01, 0.012), vec3(0.034, 0.05, 0.052), smoothstep(-0.25, 0.8, r.y));
  vec3 key = normalize(vec3(-0.95, 0.95, -0.4));
  vec3 fill = normalize(vec3(0.75, 0.52, -0.70));
  float broad = pow(max(dot(r, key), 0.0), 18.0);
  float strip = pow(max(dot(r, fill), 0.0), 58.0);
  float overhead = pow(max(dot(r, normalize(vec3(0.05, 1.0, 0.12))), 0.0), 95.0);
  color += vec3(1.25, 1.32, 1.28) * broad;
  color += vec3(0.73, 0.92, 1.03) * strip;
  color += vec3(1.45, 1.37, 1.18) * overhead;
  return color;
}

void main() {
  vec3 normal = normalize(vWorldNormal);
  if (!gl_FrontFacing) normal = -normal;
  vec3 view = normalize(cameraPosition - vWorldPosition);
  vec3 reflection = reflect(-view, normal);
  float fresnel = pow(1.0 - max(dot(normal, view), 0.0), 5.0);
  vec3 light = normalize(vec3(-0.6, 1.0, 0.4));
  float diffuse = max(dot(normal, light), 0.0);
  vec3 halfVector = normalize(light + view);
  float gloss = pow(max(dot(normal, halfVector), 0.0), mix(130.0, 90.0, uFerro));
  vec3 base = mix(vec3(0.009, 0.025, 0.027), vec3(0.003, 0.005, 0.006), uFerro);
  float reflectivity = mix(0.38 + 0.55 * fresnel, 0.78 + 0.22 * fresnel, uFerro);
  vec3 color = base * (0.55 + 0.55 * diffuse) + studioReflection(reflection) * reflectivity;
  color += vec3(0.95, 1.0, 0.98) * gloss * 0.48;
  color *= 0.85 + 0.15 * smoothstep(-0.1, 0.4, vHeight);
  color *= mix(vec3(1.07, 1.0, 0.92), vec3(0.9, 0.98, 1.1), uCool);
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const contactVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const contactFragment = /* glsl */ `
varying vec2 vUv;
void main() {
  float radius = length((vUv - 0.5) * 2.0);
  float alpha = exp(-radius * radius * 4.5) * (1.0 - smoothstep(0.65, 1.0, radius)) * 0.43;
  gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
  #include <colorspace_fragment>
}
`;
