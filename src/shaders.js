// GLSL sources.
//
// The scene pass draws one full-screen triangle. For every pixel it follows
// the eye ray, finds where the ray passes through the cut surface, and so
// splits the ray into pieces that lie in different worlds. Each piece is
// tested against the scenery of its own world; the first piece that hits
// something gives the colour. The world is therefore decided per pixel and
// per depth, and the cost does not depend on the number of worlds.
//
// Most of a picture does not look through the knot at all. Three tests keep
// the work per pixel small:
//   1. a ray that misses a sphere around the whole cut surface skips it;
//   2. the cut surface is tested in chunks, and a chunk is skipped when a
//      sphere around it shows that the ray cannot meet it;
//   3. a landmark is only examined when the ray comes near it.

import { MAX_CHUNKS } from './cone.js';

export const FULLSCREEN_VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const SCENE_FS = `#version 300 es
precision highp float;
precision highp int;

const int MAX_CHUNKS = ${MAX_CHUNKS};
const int KMAX = 16;   // most times a ray may pass through the cut surface
const int NOBJ = 7;    // landmarks per world
const float PI = 3.14159265358979;
const float FOG = 0.016;

uniform highp sampler2D uVerts;   // curve vertices relative to the apex; w = arc of the segment starting there
uniform highp sampler2D uTrans;   // world table: x = face code, y = world
uniform highp sampler2D uWorld;   // one row per world: colour, sun, landmarks (see worlds.js)
uniform vec4 uChunkSphere[MAX_CHUNKS]; // sphere around each chunk of the curve, relative to the apex
uniform ivec2 uChunkRange[MAX_CHUNKS]; // first texel and number of segments of each chunk
uniform int uNumChunks;
uniform vec4 uCutBound;           // sphere around the whole cut surface
uniform int uCutClear;            // 1: no landmark of any world reaches into that sphere
uniform vec3 uApex;
uniform vec3 uEye;
uniform int uEyeWorld;
uniform mat4 uInvViewProj;
uniform mat4 uViewProj;
uniform vec4 uViewport;           // x, y, width, height in framebuffer pixels
uniform vec3 uCenter;             // centre of the knot
uniform float uPixelAngle;        // angular size of one pixel
uniform int uShowCut;             // tint the cut surface
uniform int uDebug;               // 1: output the world index instead of a picture

out vec4 fragColor;

// ---------------------------------------------------------------- worlds

vec3 horizonColor(vec3 base) { return mix(base, vec3(1.0), 0.42) + 0.03; }

vec3 skyColor(int w, vec3 rd) {
  vec3 b = texelFetch(uWorld, ivec2(0, w), 0).rgb;
  vec3 sun = texelFetch(uWorld, ivec2(1, w), 0).xyz;
  vec3 zen = b * 0.52 + 0.02;
  float t = clamp(rd.y, 0.0, 1.0);
  vec3 c = mix(horizonColor(b), zen, pow(t, 0.55));
  float sd = max(dot(rd, sun), 0.0);
  c += vec3(1.0, 0.96, 0.88) * (pow(sd, 700.0) * 1.6 + pow(sd, 14.0) * 0.10);
  return c;
}

// Can the piece tmin..tmax of the ray come within the sphere?
bool mayHit(vec4 sphere, vec3 ro, vec3 rd, float tmin, float tmax) {
  vec3 oc = sphere.xyz - ro;
  float b = dot(oc, rd);
  return dot(oc, oc) - b * b <= sphere.w * sphere.w && b + sphere.w >= tmin && b - sphere.w <= tmax;
}

// Interval [t0, t1] in which the ray is inside a landmark, and the normal
// where it enters. A pillar is a box with half size h around c; a boulder is
// a sphere of radius h.x around c.
bool objInterval(bool boulder, vec3 c, vec3 h, vec3 ro, vec3 rd,
                 out float t0, out float t1, out vec3 n) {
  if (!boulder) {
    vec3 d = rd;
    d.x = abs(d.x) < 1e-7 ? 1e-7 : d.x;
    d.y = abs(d.y) < 1e-7 ? 1e-7 : d.y;
    d.z = abs(d.z) < 1e-7 ? 1e-7 : d.z;
    vec3 ta = (c - h - ro) / d;
    vec3 tb = (c + h - ro) / d;
    vec3 tn = min(ta, tb);
    vec3 tf = max(ta, tb);
    t0 = max(max(tn.x, tn.y), tn.z);
    t1 = min(min(tf.x, tf.y), tf.z);
    if (t1 < t0) return false;
    n = -sign(d) * step(tn.yzx, tn.xyz) * step(tn.zxy, tn.xyz);
    return true;
  }
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float q = dot(oc, oc) - h.x * h.x;
  float disc = b * b - q;
  if (disc < 0.0) return false;
  float sq = sqrt(disc);
  t0 = -b - sq;
  t1 = -b + sq;
  n = normalize(oc + rd * t0);
  return true;
}

float sunShadow(int w, vec3 p, vec3 s) {
  for (int i = 0; i < NOBJ; i++) {
    vec4 around = texelFetch(uWorld, ivec2(2 + 2 * i, w), 0);
    if (!mayHit(around, p, s, 0.0, 1.0e20)) continue;
    vec4 shape = texelFetch(uWorld, ivec2(3 + 2 * i, w), 0);
    float t0; float t1; vec3 n;
    if (objInterval(shape.w >= 2.0, around.xyz, shape.xyz, p, s, t0, t1, n) && t1 > 0.0) return 0.5;
  }
  return 1.0;
}

// Ground pattern: a 1 m grid, rings or a checkerboard, centred under the
// knot, so that the same spot can be recognised in every world.
//
// A pixel covers a patch of ground that is long in the viewing direction and
// narrow across it. foot() is the size of that patch measured along a given
// direction on the ground; lines are blurred by that much and no more, so
// lines running away from the viewer stay sharp.
float foot(vec2 axis, vec2 h, float along, float across) {
  float a = along * dot(h, axis);
  float c = across * (h.x * axis.y - h.y * axis.x);
  return max(sqrt(a * a + c * c), 0.002);
}

float lineMask(float dist, float halfWidth, float fw, float coverage) {
  float m = 1.0 - smoothstep(halfWidth, halfWidth + fw, dist);
  return mix(coverage, m, 1.0 - smoothstep(0.15, 0.6, fw));
}

vec3 groundColor(int w, vec3 b, vec3 p, float t, vec3 rd) {
  vec2 q = p.xz - uCenter.xz;
  float across = t * uPixelAngle;
  float along = across / max(-rd.y, 0.02);
  vec2 h = normalize(rd.xz + vec2(1e-6, 0.0));
  int pat = w % 3;
  float m;
  if (pat == 0) {
    vec2 g = abs(fract(q + 0.5) - 0.5);
    float mx = lineMask(g.x, 0.02, foot(vec2(1.0, 0.0), h, along, across), 0.04);
    float my = lineMask(g.y, 0.02, foot(vec2(0.0, 1.0), h, along, across), 0.04);
    m = max(mx, my);
  } else if (pat == 1) {
    float rr = max(length(q), 1e-4);
    vec2 radial = q / rr;
    float ring = abs(fract(rr + 0.5) - 0.5);
    m = lineMask(ring, 0.025, foot(radial, h, along, across), 0.05);
    float a = atan(q.y, q.x);
    float spoke = abs(fract(a * 6.0 / PI + 0.5) - 0.5) * PI / 6.0 * rr;
    float ms = lineMask(spoke, 0.02, foot(vec2(-radial.y, radial.x), h, along, across), 0.04);
    m = max(m, ms * step(1.0, rr));
  } else {
    vec2 tri = abs(fract(q * 0.5) - 0.5) * 4.0 - 1.0;
    float fx = foot(vec2(1.0, 0.0), h, along, across);
    float fy = foot(vec2(0.0, 1.0), h, along, across);
    float sx = clamp(tri.x / (2.0 * fx), -1.0, 1.0) * (1.0 - smoothstep(0.3, 1.0, fx));
    float sy = clamp(tri.y / (2.0 * fy), -1.0, 1.0) * (1.0 - smoothstep(0.3, 1.0, fy));
    m = 0.5 + 0.5 * sx * sy;
  }
  float lum = dot(b, vec3(0.3, 0.6, 0.1));
  vec3 light = b * 0.82 + 0.04;
  vec3 dark = lum < 0.3 ? b + 0.22 : b * (pat == 2 ? 0.60 : 0.40);
  return mix(light, dark, m);
}

// Scenery of world w along the piece tmin < t < tmax of the ray. With
// "landmarks" false only the ground is looked for.
bool traceWorld(int w, vec3 ro, vec3 rd, float tmin, float tmax, bool landmarks,
                out vec3 col, out float thit) {
  float best = tmax;
  int what = -1; // 0 ground, 1 landmark, 2 landmark cut open by the cut surface
  float stone = 0.0;
  vec3 n = vec3(0.0, 1.0, 0.0);
  if (rd.y < 0.0) {
    float tg = -ro.y / rd.y;
    if (tg > tmin && tg < best) { best = tg; what = 0; }
  }
  if (landmarks) {
    for (int i = 0; i < NOBJ; i++) {
      vec4 around = texelFetch(uWorld, ivec2(2 + 2 * i, w), 0);
      if (!mayHit(around, ro, rd, tmin, best)) continue;
      vec4 shape = texelFetch(uWorld, ivec2(3 + 2 * i, w), 0);
      bool boulder = shape.w >= 2.0;
      float t0; float t1; vec3 nn;
      if (!objInterval(boulder, around.xyz, shape.xyz, ro, rd, t0, t1, nn)) continue;
      if (t1 <= tmin) continue;
      if (t0 > tmin) {
        if (t0 < best) { best = t0; what = 1; n = nn; stone = shape.w - (boulder ? 2.0 : 0.0); }
      } else if (tmin < best) {
        best = tmin; what = 2; n = -rd; stone = shape.w - (boulder ? 2.0 : 0.0);
      }
    }
  }
  if (what < 0) return false;
  vec3 b = texelFetch(uWorld, ivec2(0, w), 0).rgb;
  vec3 s = texelFetch(uWorld, ivec2(1, w), 0).xyz;
  vec3 p = ro + rd * best;
  vec3 alb;
  float sh = 1.0;
  if (what == 0) {
    alb = groundColor(w, b, p, best, rd);
    sh = sunShadow(w, p + vec3(0.0, 1e-3, 0.0), s);
  } else {
    alb = mix(b * 0.70, vec3(0.93, 0.91, 0.86), stone);
    if (what == 2) alb *= 0.5;
  }
  float dif = max(dot(n, s), 0.0) * sh;
  col = alb * (0.46 + 0.66 * dif);
  col = mix(col, horizonColor(b), 1.0 - exp(-best * FOG));
  thit = best;
  return true;
}

vec3 arcColor(int a) {
  return 0.5 + 0.5 * cos(6.2831853 * (float(a) * 0.381966 + vec3(0.0, 0.33, 0.67)));
}

// ---------------------------------------------------------------- main

void main() {
  vec2 ndc = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw * 2.0 - 1.0;
  vec4 pf = uInvViewProj * vec4(ndc, 1.0, 1.0);
  vec3 ro = uEye;
  vec3 rd = normalize(pf.xyz / pf.w - uEye);

  // Where does the ray pass through the cut surface?
  float hitT[KMAX];
  int hitCode[KMAX];
  int nHits = 0;
  vec3 toBound = uCutBound.xyz - uEye;
  float along = dot(toBound, rd);
  float dist2 = dot(toBound, toBound);
  float r2 = uCutBound.w * uCutBound.w;
  if (dist2 - along * along < r2 && (along > 0.0 || dist2 < r2)) {
    vec3 pe = uApex - uEye;
    // For a vertex v (relative to the apex), dot(v, plane) says on which side
    // of the plane through the ray and the apex it lies. The triangle over a
    // segment can only be hit if its two ends lie on different sides. The
    // same number, computed in the same place, is used for both triangles
    // that share a vertex, which makes the test watertight.
    vec3 plane = cross(pe, rd);
    float planeLen = length(plane);
    // Within that plane the cut surface is a set of straight lines from the
    // apex to the points where the curve passes through the plane. Such a
    // line reaches the ray only if the curve's end of it lies on the other
    // side of the ray from the apex, and not if both ends lie behind the eye.
    vec3 across = cross(rd, plane);   // from the ray towards the apex; as long as "plane"
    float apexAhead = dot(pe, rd);
    for (int c = 0; c < uNumChunks; c++) {
      vec4 sphere = uChunkSphere[c];
      if (abs(dot(sphere.xyz, plane)) > sphere.w * planeLen) continue;
      vec3 centre = pe + sphere.xyz;
      if (dot(centre, across) > sphere.w * planeLen) continue;
      if (apexAhead < 0.0 && dot(centre, rd) < -sphere.w) continue;
      ivec2 range = uChunkRange[c];
      float sPrev = 0.0;
      vec4 prev = vec4(0.0);
      for (int j = 0; j <= range.y; j++) {
        vec4 v = texelFetch(uVerts, ivec2(range.x + j, 0), 0);
        float s = dot(v.xyz, plane);
        if (j > 0 && (sPrev > 0.0) != (s > 0.0)) {
          vec3 n = cross(prev.xyz, v.xyz);
          float den = dot(rd, n);
          float t = dot(pe, n) / den;
          float sum = (s - sPrev) / den;   // position of the hit across the triangle
          if (den != 0.0 && t > 0.0 && sum > 0.0 && sum <= 1.0 && nHits < KMAX) {
            int k = nHits;
            while (k > 0 && hitT[k - 1] > t) {
              hitT[k] = hitT[k - 1];
              hitCode[k] = hitCode[k - 1];
              k--;
            }
            hitT[k] = t;
            hitCode[k] = 2 * int(prev.w + 0.5) + (den > 0.0 ? 0 : 1);
            nHits++;
          }
        }
        sPrev = s;
        prev = v;
      }
    }
  }

  if (uDebug == 1) {
    int wf = uEyeWorld;
    for (int i = 0; i < nHits; i++) {
      wf = int(texelFetch(uTrans, ivec2(hitCode[i], wf), 0).r + 0.5);
    }
    fragColor = vec4(float(wf & 255) / 255.0, float((wf >> 8) & 255) / 255.0, float(nHits) / 255.0, 1.0);
    gl_FragDepth = 0.5;
    return;
  }

  // Walk along the ray from world to world until something is hit. A piece
  // between two passes through the cut surface lies inside the sphere around
  // that surface, so it cannot reach a landmark if the sphere is clear of them.
  int w = uEyeWorld;
  float tmin = 0.0;
  vec3 col = vec3(0.0);
  float thit = -1.0;
  bool found = false;
  for (int i = 0; i <= nHits; i++) {
    float tmax = i < nHits ? hitT[i] : 1.0e20;
    bool landmarks = i == 0 || i == nHits || uCutClear == 0;
    if (traceWorld(w, ro, rd, tmin, tmax, landmarks, col, thit)) { found = true; break; }
    if (i < nHits) {
      w = int(texelFetch(uTrans, ivec2(hitCode[i], w), 0).r + 0.5);
      tmin = tmax;
    }
  }
  float depth = 1.0;
  if (found) {
    vec4 clip = uViewProj * vec4(ro + rd * thit, 1.0);
    depth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
  } else {
    col = skyColor(w, rd);
    thit = 1.0e20;
  }

  if (uShowCut == 1) {
    for (int i = nHits - 1; i >= 0; i--) {
      if (hitT[i] < thit) col = mix(col, arcColor(hitCode[i] >> 1), 0.28);
    }
  }

  fragColor = vec4(col, 1.0);
  gl_FragDepth = depth;
}
`;

export const TUBE_VS = `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
uniform mat4 uViewProj;
out vec3 vNormal;
out vec3 vPos;
void main() {
  vNormal = aNormal;
  vPos = aPos;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

export const TUBE_FS = `#version 300 es
precision highp float;
uniform vec3 uEye;
in vec3 vNormal;
in vec3 vPos;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vPos);
  vec3 l = normalize(vec3(0.35, 0.85, 0.40));
  float dif = max(dot(n, l), 0.0);
  float spec = pow(max(dot(n, normalize(l + v)), 0.0), 48.0);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 metal = vec3(0.80, 0.77, 0.70);
  vec3 col = metal * (0.30 + 0.62 * dif) + vec3(0.9) * spec * 0.55 + vec3(0.25) * rim;
  fragColor = vec4(col, 1.0);
}
`;
