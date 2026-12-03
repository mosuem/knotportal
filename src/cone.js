// The cut surface: the cone over the knot from an apex point.
//
// Space is cut along the cone. Each face of the cone (the part of the cone
// lying over one arc of the knot) carries one generator of the group; crossing
// a face multiplies the current world by that generator, or by its inverse
// when crossing the other way.
//
// Everything here is computed from the curve and the apex:
//   * the crossings of the knot as seen from the apex,
//   * the arcs (faces): the nearer strand of every crossing is cut,
//   * one relation per crossing (a small loop around the line where two
//     sheets of the cone intersect must not change the world),
//   * exact, watertight intersection of a segment or ray with the cone.

import { v3 } from './math.js';

const EPS_PARAM = 1e-7;
const EPS_DIST = 1e-6;

// components: array of closed polylines, each an array of [x, y, z].
// Returns null if the apex is not in general position for this curve.
export function buildCone(components, apex) {
  // 1. Raw segments.
  const raw = [];
  const firstRaw = [];
  components.forEach((P, c) => {
    firstRaw.push(raw.length);
    for (let i = 0; i < P.length; i++) {
      raw.push({ c, i, a: P[i], b: P[(i + 1) % P.length], cuts: [] });
    }
  });

  // 2. Crossings as seen from the apex: points A on one segment and B on
  // another that lie on the same ray from the apex.
  const crossings = [];
  for (let s1 = 0; s1 < raw.length; s1++) {
    const S1 = raw[s1];
    const n1 = v3.cross(v3.sub(S1.b, S1.a), v3.sub(S1.a, apex));
    for (let s2 = s1 + 1; s2 < raw.length; s2++) {
      const S2 = raw[s2];
      if (S1.c === S2.c) {
        const n = components[S1.c].length;
        const d = (S2.i - S1.i + n) % n;
        if (d === 1 || d === n - 1) continue; // neighbours share a vertex
      }
      const f2a = v3.dot(n1, v3.sub(S2.a, apex));
      const f2b = v3.dot(n1, v3.sub(S2.b, apex));
      if ((f2a > 0) === (f2b > 0)) continue;
      const n2 = v3.cross(v3.sub(S2.b, S2.a), v3.sub(S2.a, apex));
      const g1a = v3.dot(n2, v3.sub(S1.a, apex));
      const g1b = v3.dot(n2, v3.sub(S1.b, apex));
      if ((g1a > 0) === (g1b > 0)) continue;
      const u = g1a / (g1a - g1b);
      const v = f2a / (f2a - f2b);
      const A = v3.lerp(S1.a, S1.b, u);
      const B = v3.lerp(S2.a, S2.b, v);
      const dA = v3.sub(A, apex);
      const dB = v3.sub(B, apex);
      if (v3.dot(dA, dB) <= 0) continue; // on opposite sides of the apex
      const la = v3.len(dA);
      const lb = v3.len(dB);
      if (
        u < EPS_PARAM || u > 1 - EPS_PARAM || v < EPS_PARAM || v > 1 - EPS_PARAM ||
        Math.abs(la - lb) < EPS_DIST
      ) {
        return null; // degenerate view of the knot from this apex
      }
      const firstIsNear = la < lb;
      const crossing = {
        nearRaw: firstIsNear ? s1 : s2,
        nearParam: firstIsNear ? u : v,
        nearPoint: firstIsNear ? A : B,
        farRaw: firstIsNear ? s2 : s1,
        farParam: firstIsNear ? v : u,
        farPoint: firstIsNear ? B : A,
      };
      crossing.id = crossings.length;
      crossings.push(crossing);
      raw[crossing.nearRaw].cuts.push(crossing);
    }
  }

  // 3. Insert the cut points as vertices. The nearer strand's sheet is cut
  // there, because the farther strand's sheet passes through that point.
  const segA = [];
  const segB = [];
  const segArc = [];
  const segFirst = []; // first segment of its component
  const segLast = []; // last segment of its component
  const rawStart = new Array(raw.length); // refined index of each raw segment's first piece
  const cutVertexSeg = new Array(crossings.length); // refined segment starting at the cut
  let numArcs = 0;

  components.forEach((P, c) => {
    const base = segA.length;
    const verts = []; // { p, cut: crossing or null }
    for (let i = 0; i < P.length; i++) {
      const R = raw[firstRaw[c] + i];
      rawStart[firstRaw[c] + i] = base + verts.length;
      verts.push({ p: R.a, cut: null });
      R.cuts.sort((x, y) => x.nearParam - y.nearParam);
      for (const cr of R.cuts) verts.push({ p: cr.nearPoint, cut: cr });
    }
    const m = verts.length;
    for (let j = 0; j < m; j++) {
      segA.push(verts[j].p);
      segB.push(verts[(j + 1) % m].p);
      segArc.push(-1);
      segFirst.push(j === 0);
      segLast.push(j === m - 1);
      if (verts[j].cut) cutVertexSeg[verts[j].cut.id] = base + j;
    }
    // Arcs: a new arc starts at every cut vertex.
    let start = verts.findIndex((v) => v.cut);
    if (start < 0) {
      for (let j = 0; j < m; j++) segArc[base + j] = numArcs;
      numArcs++;
    } else {
      let arc = -1;
      for (let k = 0; k < m; k++) {
        const j = (start + k) % m;
        if (verts[j].cut) arc = numArcs++;
        segArc[base + j] = arc;
      }
    }
  });

  const numSeg = segA.length;
  const prevSeg = (s) => {
    // previous segment within the same component
    if (!segFirst[s]) return s - 1;
    let e = s;
    while (!segLast[e]) e++;
    return e;
  };

  // 4. One relation per crossing. Let a and b be the arcs of the near strand
  // before and after the cut (in the direction of the curve) and c the arc of
  // the far strand. Going once around the line from the apex to the crossing,
  // one passes through the faces b, c, a, c; the signs depend on how the two
  // strands are turned relative to each other. See README, "How it works".
  const relators = [];
  for (const cr of crossings) {
    const sAfter = cutVertexSeg[cr.id];
    const sBefore = prevSeg(sAfter);
    const R = raw[cr.farRaw];
    let piece = rawStart[cr.farRaw];
    for (const other of R.cuts) if (other.nearParam < cr.farParam) piece++;
    const a = segArc[sBefore] + 1;
    const b = segArc[sAfter] + 1;
    const c = segArc[piece] + 1;
    const N = raw[cr.nearRaw];
    const ell = v3.sub(cr.nearPoint, apex);
    const tn = v3.sub(N.b, N.a);
    const tf = v3.sub(R.b, R.a);
    const s = v3.dot(ell, v3.cross(tn, tf));
    relators.push(s > 0 ? [b, c, -a, -c] : [b, -c, -a, c]);
    cr.arcBefore = a - 1;
    cr.arcAfter = b - 1;
    cr.arcFar = c - 1;
  }

  return new Cone({
    apex, segA, segB, segArc, segFirst, segLast, numSeg, numArcs, crossings, relators,
    numComponents: components.length,
  });
}

// Most chunks the shader can take (the size of its uniform arrays).
export const MAX_CHUNKS = 64;

// Sphere around "count" texels of "verts" starting at "first", and around the
// origin as well if asked. Slightly enlarged, so that tests against it stay
// on the safe side in single precision.
function boundingSphere(verts, first, count, withOrigin) {
  const lo = withOrigin ? [0, 0, 0] : [Infinity, Infinity, Infinity];
  const hi = withOrigin ? [0, 0, 0] : [-Infinity, -Infinity, -Infinity];
  for (let j = first; j < first + count; j++) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], verts[j * 4 + k]);
      hi[k] = Math.max(hi[k], verts[j * 4 + k]);
    }
  }
  const mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  let radius = withOrigin ? Math.hypot(mid[0], mid[1], mid[2]) : 0;
  for (let j = first; j < first + count; j++) {
    radius = Math.max(radius, Math.hypot(
      verts[j * 4] - mid[0], verts[j * 4 + 1] - mid[1], verts[j * 4 + 2] - mid[2]));
  }
  return [mid[0], mid[1], mid[2], radius * 1.0001 + 1e-5];
}

export class Cone {
  constructor(data) {
    Object.assign(this, data);
    const n = this.numSeg;
    // Edge vectors from the apex, kept flat for speed.
    this.ax = new Float64Array(n); this.ay = new Float64Array(n); this.az = new Float64Array(n);
    this.bx = new Float64Array(n); this.by = new Float64Array(n); this.bz = new Float64Array(n);
    for (let s = 0; s < n; s++) {
      this.ax[s] = this.segA[s][0] - this.apex[0];
      this.ay[s] = this.segA[s][1] - this.apex[1];
      this.az[s] = this.segA[s][2] - this.apex[2];
      this.bx[s] = this.segB[s][0] - this.apex[0];
      this.by[s] = this.segB[s][1] - this.apex[1];
      this.bz[s] = this.segB[s][2] - this.apex[2];
    }
  }

  // Intersections of the path e + t*d, 0 < t <= tMax, with the cone, sorted
  // by t. Each hit is { t, code } with code = 2*arc for a crossing in the
  // direction of the face normal and 2*arc + 1 against it. The code is also
  // the column of the world table.
  //
  // The test is watertight along the lines from the apex to the vertices:
  // one number per vertex decides on which side of that line the path
  // passes, and the two triangles sharing the line use the same number.
  // The fragment shader does exactly the same computation.
  cross(e, d, tMax = Infinity) {
    const p = this.apex;
    const px = p[0] - e[0], py = p[1] - e[1], pz = p[2] - e[2];
    const dx = d[0], dy = d[1], dz = d[2];
    const hits = [];
    let sFirst = 0, sPrev = 0;
    for (let s = 0; s < this.numSeg; s++) {
      const ax = this.ax[s], ay = this.ay[s], az = this.az[s];
      const bx = this.bx[s], by = this.by[s], bz = this.bz[s];
      let sa;
      if (this.segFirst[s]) {
        sa = dx * (ay * pz - az * py) + dy * (az * px - ax * pz) + dz * (ax * py - ay * px);
        sFirst = sa;
      } else {
        sa = sPrev;
      }
      const sb = this.segLast[s]
        ? sFirst
        : dx * (by * pz - bz * py) + dy * (bz * px - bx * pz) + dz * (bx * py - by * px);
      sPrev = sb;
      if ((sa > 0) === (sb > 0)) continue;
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const den = dx * nx + dy * ny + dz * nz;
      if (den === 0) continue;
      const t = (px * nx + py * ny + pz * nz) / den;
      if (!(t > 0) || t > tMax) continue;
      const sum = (sb - sa) / den; // alpha + beta of the hit point in the triangle
      if (!(sum > 0) || sum > 1) continue;
      hits.push({ t, code: 2 * this.segArc[s] + (den > 0 ? 0 : 1) });
    }
    hits.sort((x, y) => x.t - y.t);
    return hits;
  }

  // Reference implementation used only by the tests: a plain ray-triangle
  // test for every triangle, without the shared per-vertex numbers.
  crossBruteForce(e, d, tMax = Infinity) {
    const hits = [];
    for (let s = 0; s < this.numSeg; s++) {
      const a = [this.ax[s], this.ay[s], this.az[s]];
      const b = [this.bx[s], this.by[s], this.bz[s]];
      const n = v3.cross(a, b);
      const den = v3.dot(d, n);
      if (den === 0) continue;
      const pe = v3.sub(this.apex, e);
      const t = v3.dot(pe, n) / den;
      if (!(t > 0) || t > tMax) continue;
      const x = v3.sub(v3.add(e, v3.scale(d, t)), this.apex);
      const nn = v3.dot(n, n);
      const alpha = v3.dot(v3.cross(x, b), n) / nn;
      const beta = v3.dot(v3.cross(a, x), n) / nn;
      if (alpha < 0 || beta < 0 || alpha + beta > 1) continue;
      hits.push({ t, code: 2 * this.segArc[s] + (den > 0 ? 0 : 1) });
    }
    hits.sort((x, y) => x.t - y.t);
    return hits;
  }

  // Packed data for the fragment shader.
  //
  // verts: one RGBA32F texel per vertex, in order along the curve, with the
  //   first vertex of each component repeated at its end. xyz is the vertex
  //   relative to the apex; w is the arc of the segment that starts at this
  //   texel, or -1 for the repeated vertex, where no segment starts.
  //
  // chunks: short runs of consecutive segments, each with a sphere around its
  //   vertices (again relative to the apex). A ray can only hit the triangle
  //   over a segment if the segment's two ends lie on different sides of the
  //   plane through the ray and the apex. If the sphere of a chunk lies wholly
  //   on one side of that plane, the shader skips the chunk.
  //
  // bound: a sphere around the whole cut surface (absolute position, radius).
  //   A ray that misses it cannot pass through the cut surface at all.
  packForShader() {
    const n = this.numSeg;
    const runs = []; // [first segment, number of segments] of each component
    for (let s = 0, start = 0; s < n; s++) {
      if (this.segFirst[s]) start = s;
      if (this.segLast[s]) runs.push([start, s - start + 1]);
    }
    const numTexels = n + runs.length;
    const verts = new Float32Array(numTexels * 4);
    const base = [];
    let t = 0;
    for (const [start, m] of runs) {
      base.push(t);
      for (let k = 0; k <= m; k++, t++) {
        const s = start + (k % m);
        verts[t * 4] = this.ax[s];
        verts[t * 4 + 1] = this.ay[s];
        verts[t * 4 + 2] = this.az[s];
        verts[t * 4 + 3] = k < m ? this.segArc[s] : -1;
      }
    }

    // Chunk length: about sqrt(n / 4) balances the number of chunks against
    // the segments tested in the few chunks that are not skipped.
    const chunkCount = (size) => runs.reduce((sum, [, m]) => sum + Math.ceil(m / size), 0);
    let size = Math.max(4, Math.min(16, Math.round(Math.sqrt(n / 4))));
    while (chunkCount(size) > MAX_CHUNKS) size++;
    const numChunks = chunkCount(size);
    const chunkSpheres = new Float32Array(MAX_CHUNKS * 4);
    const chunkRanges = new Int32Array(MAX_CHUNKS * 2);
    let c = 0;
    runs.forEach(([, m], r) => {
      for (let k0 = 0; k0 < m; k0 += size, c++) {
        const len = Math.min(size, m - k0);
        const first = base[r] + k0;
        const sphere = boundingSphere(verts, first, len + 1, false);
        chunkSpheres.set(sphere, c * 4);
        chunkRanges[c * 2] = first;
        chunkRanges[c * 2 + 1] = len;
      }
    });

    // The whole cut surface lies between the apex (the origin here) and the
    // curve, so a sphere around the apex and all vertices contains it.
    const whole = boundingSphere(verts, 0, numTexels, true);
    const bound = new Float32Array([
      whole[0] + this.apex[0], whole[1] + this.apex[1], whole[2] + this.apex[2], whole[3],
    ]);
    return { verts, numTexels, chunkSpheres, chunkRanges, numChunks, chunkSize: size, bound };
  }
}
