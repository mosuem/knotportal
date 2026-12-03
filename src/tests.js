// Logic tests. They run in the browser (open test.html); there is no build
// step and no test runner to install.

import { v3 } from './math.js';
import { enumerateCosets } from './group.js';
import { buildScene, worldAfterMove, MAX_WORLDS } from './scene.js';
import { MAX_CHUNKS } from './cone.js';
import { ResolutionController } from './resolution.js';
import { KNOTS, APEX_MODES } from './knots.js';

// Small deterministic random generator, so failures can be reproduced.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail) });
}

// ---------------------------------------------------------------- groups

function testCosetEnumeration() {
  const order = (n, rels, cap) => {
    const r = enumerateCosets(n, rels, cap);
    return r ? r.numWorlds : null;
  };
  const rep = (w, n) => Array.from({ length: n }, () => w).flat();
  for (const n of [3, 5, 7, 12]) {
    check(`dihedral group of order ${2 * n}`,
      order(2, [[1, 1], [2, 2], rep([1, 2], n)]) === 2 * n);
  }
  // Coxeter: the braid group on 3 strands with sigma^n = 1 has order 6, 24, 96, 600.
  for (const [n, expected] of [[2, 6], [3, 24], [4, 96], [5, 600]]) {
    const got = order(2, [[1, 2, 1, -2, -1, -2], rep([1], n)]);
    check(`B3 / sigma^${n} has order ${expected}`, got === expected, got);
  }
  check('A5 has order 60', order(2, [[1, 1], [2, 2, 2], rep([1, 2], 5)]) === 60);
  check('(2,3,7) triangle group does not close',
    order(2, [[1, 1], [2, 2, 2], rep([1, 2], 7)], 20000) === null);
  check('trivial group', order(1, [[1]]) === 1);
  check('Z/6', order(2, [[1, 1], [2, 2, 2], [1, 2, -1, -2]]) === 6);
}

// ---------------------------------------------------------------- knots

// Number of worlds for "index times around": known values from the
// literature, confirmed by a separate computation.
const EXPECTED = {
  unknot: { 2: 2, 3: 3, 4: 4, 5: 5 },
  twisted: { 2: 2, 3: 3 },
  trefoil: { 2: 6, 3: 24, 4: 96, 5: 600 },
  figure8: { 2: 10 },
  solomon: { 2: 10, 3: 360 },
  hopf: { 2: 4, 3: 9, 4: 16 },
  t34: { 2: 48 },
};
const EXPECTED_INFINITE = [['figure8', 3], ['trefoil', 6], ['t34', 3]];

function monodromy(scene, world, loop) {
  // loop: closed polygon given by its vertices
  let w = world;
  for (let i = 0; i < loop.length; i++) {
    w = worldAfterMove(scene, w, loop[i], loop[(i + 1) % loop.length]);
  }
  return w;
}

// True if the curve passes through the flat triangle, or comes so close to
// its edge that the answer is not reliable.
function curvePiercesTriangle(scene, tri) {
  const [a, b, c] = tri;
  const e1 = v3.sub(b, a);
  const e2 = v3.sub(c, a);
  const n = v3.cross(e1, e2);
  const nn = v3.dot(n, n);
  const MARGIN = 0.02;
  for (const P of scene.fine) {
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      const q = P[(i + 1) % P.length];
      const dp = v3.dot(n, v3.sub(p, a));
      const dq = v3.dot(n, v3.sub(q, a));
      if ((dp > 0) === (dq > 0)) continue;
      const x = v3.sub(v3.lerp(p, q, dp / (dp - dq)), a);
      const alpha = v3.dot(v3.cross(x, e2), n) / nn;
      const beta = v3.dot(v3.cross(e1, x), n) / nn;
      if (alpha > -MARGIN && beta > -MARGIN && alpha + beta < 1 + MARGIN) return true;
    }
  }
  return false;
}

function perpFrame(t) {
  const a = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = v3.normalize(v3.cross(t, a));
  const w = v3.cross(t, u);
  return [u, w];
}

function polygonAround(center, axis, radius, sides = 8) {
  const [u, w] = perpFrame(v3.normalize(axis));
  return Array.from({ length: sides }, (_, k) => {
    const a = (2 * Math.PI * k) / sides;
    return v3.add(center, v3.add(v3.scale(u, radius * Math.cos(a)), v3.scale(w, radius * Math.sin(a))));
  });
}

function testKnot(knot, index, apexMode) {
  const tag = `${knot.id}, ${index} times around, tip ${apexMode}`;
  const scene = buildScene(knot, index, MAX_WORLDS, apexMode);
  const expected = EXPECTED[knot.id] && EXPECTED[knot.id][index];
  if (!scene.ok) {
    check(`${tag}: builds`, false, scene.reason);
    return;
  }
  const cone = scene.cone;
  check(`${tag}: ${expected} worlds`, scene.numWorlds === expected,
    `got ${scene.numWorlds}; ${cone.crossings.length} crossings seen from the apex, ` +
    `${cone.numArcs} faces, ${cone.numSeg} segments`);

  const rand = rng(12345 + index * 7 + knot.id.length);
  const center = [0, 2.1, 0];
  const randomPoint = (r) => [
    center[0] + (rand() * 2 - 1) * r,
    center[1] + (rand() * 2 - 1) * r,
    center[2] + (rand() * 2 - 1) * r - 0.5,
  ];

  // (a) The watertight intersection routine agrees with a plain per-triangle test.
  let mismatches = 0;
  let totalHits = 0;
  let maxHits = 0;
  const N_SEG = 3000;
  for (let i = 0; i < N_SEG; i++) {
    const e = randomPoint(3.5);
    const d = v3.sub(randomPoint(3.5), e);
    const h1 = cone.cross(e, d, 1);
    const h2 = cone.crossBruteForce(e, d, 1);
    totalHits += h1.length;
    maxHits = Math.max(maxHits, h1.length);
    if (h1.length !== h2.length || h1.some((h, k) => h.code !== h2[k].code)) mismatches++;
  }
  check(`${tag}: intersection routine matches reference`, mismatches <= 2,
    `${mismatches} of ${N_SEG} differ; ${totalHits} hits, at most ${maxHits} on one segment`);

  // (b) Large loops that the knot does not pass through never change the
  // world. A triangle whose flat inside is not pierced by the curve can be
  // shrunk to a point without touching the curve, so walking around it must
  // lead back to the starting world, whatever it does to the cut surface.
  let bad = 0;
  let tested = 0;
  let facesCrossed = 0;
  for (let i = 0; i < 1500; i++) {
    const loop = [randomPoint(3.0), randomPoint(3.0), randomPoint(3.0)];
    if (curvePiercesTriangle(scene, loop)) continue;
    tested++;
    for (let k = 0; k < 3; k++) {
      facesCrossed += cone.cross(loop[k], v3.sub(loop[(k + 1) % 3], loop[k]), 1).length;
    }
    const w0 = Math.floor(rand() * scene.numWorlds);
    if (monodromy(scene, w0, loop) !== w0) bad++;
  }
  check(`${tag}: large loops not pierced by the knot keep the world`, bad === 0 && tested > 100,
    `${bad} of ${tested} changed it; these loops crossed ${facesCrossed} faces in total`);

  // (c) A loop around the line where two sheets of the cone meet keeps the
  // world, for every starting world. This is what the relations encode.
  let badLines = 0;
  let fourFaces = 0;
  for (const cr of cone.crossings) {
    const mid = v3.lerp(cone.apex, cr.nearPoint, 0.6);
    const loop = polygonAround(mid, v3.sub(cr.nearPoint, cone.apex), 0.004, 8);
    let faces = 0;
    for (let k = 0; k < loop.length; k++) {
      faces += cone.cross(loop[k], v3.sub(loop[(k + 1) % loop.length], loop[k]), 1).length;
    }
    if (faces === 4) fourFaces++;
    for (let w0 = 0; w0 < scene.numWorlds; w0++) {
      if (monodromy(scene, w0, loop) !== w0) {
        badLines++;
        break;
      }
    }
  }
  check(`${tag}: loops around sheet intersections keep the world`, badLines === 0,
    `${badLines} of ${cone.crossings.length} fail; ${fourFaces} loops pass through exactly 4 faces`);

  // (d) A loop around a strand changes the world and comes back after
  // exactly "index" turns.
  let badMeridians = 0;
  let testedMeridians = 0;
  for (const P of scene.fine) {
    for (let k = 0; k < 12; k++) {
      const i = Math.floor(((k + 0.5) * P.length) / 12);
      const p = P[i];
      const tangent = v3.sub(P[(i + 1) % P.length], P[(i - 1 + P.length) % P.length]);
      const loop = polygonAround(p, tangent, 0.09, 10);
      // Skip loops that come close to another part of the curve.
      let nearOther = false;
      for (const Q of scene.fine) {
        for (let j = 0; j < Q.length; j++) {
          if (Q === P) {
            const gap = Math.min((j - i + P.length) % P.length, (i - j + P.length) % P.length);
            if (gap < P.length / 20) continue;
          }
          if (v3.dist(Q[j], p) < 0.25) nearOther = true;
        }
      }
      if (nearOther) continue;
      testedMeridians++;
      let w = 0;
      let ok = true;
      for (let turn = 1; turn <= index; turn++) {
        w = monodromy(scene, w, loop);
        if (turn < index && w === 0) ok = false;
      }
      if (w !== 0) ok = false;
      if (!ok) badMeridians++;
    }
  }
  check(`${tag}: going around a strand has order exactly ${index}`,
    badMeridians === 0 && testedMeridians > 0, `${badMeridians} of ${testedMeridians} fail`);

  // (e) The world seen along a ray does not depend on where the ray is cut:
  // walking e -> x directly or e -> m -> x through a point m on the way.
  let badSplit = 0;
  for (let i = 0; i < 500; i++) {
    const e = randomPoint(3.5);
    const x = randomPoint(3.5);
    const m = v3.lerp(e, x, 0.2 + 0.6 * rand());
    const direct = worldAfterMove(scene, 0, e, x);
    const viaM = worldAfterMove(scene, worldAfterMove(scene, 0, e, m), m, x);
    if (direct !== viaM) badSplit++;
  }
  check(`${tag}: splitting a straight path does not change the result`, badSplit === 0, badSplit);
}

function testInfinite(id, index, apexMode) {
  const knot = KNOTS.find((k) => k.id === id);
  const scene = buildScene(knot, index, MAX_WORLDS, apexMode);
  check(`${id}, ${index} times around, tip ${apexMode}: reported as too many worlds`, !scene.ok,
    scene.ok ? scene.numWorlds : '');
}

// ------------------------------------------------- data for the shader

// The same steps as main() in the scene shader, on the same packed data:
// skip the cut surface if the ray misses the sphere around it, skip chunks
// that the ray cannot meet, test the rest segment by segment.
function crossPacked(cut, apex, e, dir, stats) {
  const d = v3.normalize(dir);
  const hits = [];
  const toBound = [cut.bound[0] - e[0], cut.bound[1] - e[1], cut.bound[2] - e[2]];
  const along = v3.dot(toBound, d);
  const dist2 = v3.dot(toBound, toBound);
  const r2 = cut.bound[3] * cut.bound[3];
  if (!(dist2 - along * along < r2 && (along > 0 || dist2 < r2))) return hits;
  stats.raysNearCut++;
  const pe = v3.sub(apex, e);
  const plane = v3.cross(pe, d);
  const planeLen = v3.len(plane);
  const across = v3.cross(d, plane);
  const apexAhead = v3.dot(pe, d);
  for (let c = 0; c < cut.numChunks; c++) {
    const sphere = cut.chunkSpheres.subarray(c * 4, c * 4 + 4);
    if (Math.abs(v3.dot(sphere, plane)) > sphere[3] * planeLen) continue;
    const centre = [pe[0] + sphere[0], pe[1] + sphere[1], pe[2] + sphere[2]];
    if (v3.dot(centre, across) > sphere[3] * planeLen) continue;
    if (apexAhead < 0 && v3.dot(centre, d) < -sphere[3]) continue;
    stats.chunksExamined++;
    const first = cut.chunkRanges[c * 2];
    const count = cut.chunkRanges[c * 2 + 1];
    let sPrev = 0;
    let prev = null;
    for (let j = 0; j <= count; j++) {
      const v = cut.verts.subarray((first + j) * 4, (first + j) * 4 + 4);
      const s = v3.dot(v, plane);
      if (j > 0 && (sPrev > 0) !== (s > 0)) {
        const n = v3.cross(prev, v);
        const den = v3.dot(d, n);
        const t = v3.dot(pe, n) / den;
        const sum = (s - sPrev) / den;
        if (den !== 0 && t > 0 && sum > 0 && sum <= 1) {
          hits.push({ t, code: 2 * Math.round(prev[3]) + (den > 0 ? 0 : 1) });
        }
      }
      sPrev = s;
      prev = v;
    }
  }
  hits.sort((x, y) => x.t - y.t);
  return hits;
}

function testPacking(knot, apexMode) {
  const tag = `${knot.id}, tip ${apexMode}`;
  const scene = buildScene(knot, 2, MAX_WORLDS, apexMode);
  const cone = scene.cone;
  const cut = cone.packForShader();

  // Every segment is in exactly one chunk, every chunk's sphere holds its
  // vertices, and the sphere around the cut surface holds everything.
  const covered = new Map();
  let problems = 0;
  for (let c = 0; c < cut.numChunks; c++) {
    const first = cut.chunkRanges[c * 2];
    const count = cut.chunkRanges[c * 2 + 1];
    const sphere = cut.chunkSpheres.subarray(c * 4, c * 4 + 4);
    for (let j = 0; j <= count; j++) {
      const v = cut.verts.subarray((first + j) * 4, (first + j) * 4 + 3);
      if (v3.dist(v, sphere) > sphere[3]) problems++;
      if (j < count) {
        if (cut.verts[(first + j) * 4 + 3] < 0) problems++; // no segment starts at a repeated vertex
        covered.set(first + j, (covered.get(first + j) || 0) + 1);
      }
    }
  }
  if (covered.size !== cone.numSeg || [...covered.values()].some((k) => k !== 1)) problems++;
  for (let t = 0; t < cut.numTexels; t++) {
    const p = [0, 1, 2].map((k) => cut.verts[t * 4 + k] + cone.apex[k]);
    if (v3.dist(p, cut.bound) > cut.bound[3]) problems++;
  }
  if (v3.dist(cone.apex, cut.bound) > cut.bound[3]) problems++;
  check(`${tag}: data for the shader is complete`, problems === 0 && cut.numChunks <= MAX_CHUNKS,
    `${cone.numSeg} segments in ${cut.numChunks} chunks of up to ${cut.chunkSize}`);

  // Skipping chunks must never lose a place where a ray meets the cut surface.
  const rand = rng(777 + knot.id.length + apexMode.length);
  const stats = { raysNearCut: 0, chunksExamined: 0 };
  let differ = 0;
  let hitsFound = 0;
  const RAYS = 4000;
  for (let i = 0; i < RAYS; i++) {
    const e = [(rand() * 2 - 1) * 4, 2.1 + (rand() * 2 - 1) * 3, (rand() * 2 - 1) * 4];
    // Aim at a point near the knot, so that most rays come close to the cut surface.
    const target = [(rand() * 2 - 1) * 2, 2.1 + (rand() * 2 - 1) * 2, (rand() * 2 - 1) * 2 - 0.5];
    const d = v3.sub(target, e);
    const reference = cone.cross(e, d);
    const packed = crossPacked(cut, cone.apex, e, d, stats);
    hitsFound += reference.length;
    if (reference.length !== packed.length || reference.some((h, k) => h.code !== packed[k].code)) differ++;
  }
  check(`${tag}: skipping chunks loses nothing`, differ <= 2 && hitsFound > 500,
    `${differ} of ${RAYS} rays differ; ${hitsFound} passes through the cut surface; ` +
    `${(stats.chunksExamined / Math.max(1, stats.raysNearCut)).toFixed(1)} of ${cut.numChunks} chunks ` +
    `examined per ray near the cut surface`);
}

// ------------------------------------------------- resolution control

// Runs the controller on a made-up machine: a frame costs fixedMs plus
// pixelMs at full resolution, in proportion to the number of pixels, and is
// shown at the next refresh of the display.
function simulateResolution({ pixelMs, fixedMs = 0, displayMs = 1000 / 60, seconds = 150 }) {
  const controller = new ResolutionController();
  const timeAtLevel = [0, 0, 0, 0, 0];
  let changes = 0;
  let time = 0;
  let lastLevel = 0;
  let deepest = 0;
  while (time < seconds * 1000) {
    const cost = fixedMs + (typeof pixelMs === 'function' ? pixelMs(time) : pixelMs) * controller.scale ** 2;
    const frameMs = Math.max(1, Math.ceil(cost / displayMs)) * displayMs;
    time += frameMs;
    if (time > 20000) timeAtLevel[controller.level] += frameMs;
    controller.update(frameMs);
    if (controller.level !== lastLevel) changes++;
    lastLevel = controller.level;
    deepest = Math.max(deepest, controller.level);
  }
  const total = timeAtLevel.reduce((a, b) => a + b, 0);
  return { level: controller.level, changes, deepest, share: timeAtLevel.map((t) => t / total) };
}

function testResolutionControl() {
  let r = simulateResolution({ pixelMs: 5 });
  check('resolution: a fast machine stays at full resolution', r.level === 0 && r.changes === 0,
    JSON.stringify(r));

  // 30 ms per full frame: 64% of the width takes 12 ms and fits a 60 Hz display.
  r = simulateResolution({ pixelMs: 30 });
  check('resolution: a medium machine settles two steps down', r.deepest === 2 && r.share[2] > 0.9,
    `share of time per level: ${r.share.map((x) => x.toFixed(2)).join(' ')}; ${r.changes} changes in 150 s`);

  r = simulateResolution({ pixelMs: 600 });
  check('resolution: a very slow machine goes to the lowest resolution and stays', r.level === 4 && r.share[4] > 0.99,
    JSON.stringify(r));

  // The display or browser shows only 30 frames per second: fewer pixels do not help.
  r = simulateResolution({ pixelMs: 5, displayMs: 1000 / 30 });
  check('resolution: a frame rate capped by the display does not lower the resolution',
    r.level === 0 && r.share[0] > 0.99, JSON.stringify(r));

  r = simulateResolution({ pixelMs: 4, displayMs: 1000 / 120 });
  check('resolution: a fast machine on a 120 Hz display stays at full resolution', r.level === 0 && r.changes === 0,
    JSON.stringify(r));

  // A frame rate limited by something other than pixels (here 40 ms of fixed work).
  r = simulateResolution({ pixelMs: 5, fixedMs: 40 });
  check('resolution: cost that does not depend on pixels does not lower the resolution',
    r.level === 0 && r.share[0] > 0.99, JSON.stringify(r));

  // Expensive for 60 s (say, standing in the knot), then cheap again.
  r = simulateResolution({ pixelMs: (t) => (t < 60000 ? 30 : 5), seconds: 100 });
  check('resolution: full resolution returns when frames get cheap again', r.level === 0 && r.deepest === 2,
    JSON.stringify(r));

  // A pause (hidden tab) is not a slow frame.
  const c = new ResolutionController();
  for (let i = 0; i < 600; i++) c.update(i % 100 === 50 ? 5000 : 1000 / 60);
  check('resolution: pauses are ignored', c.level === 0, `level ${c.level}`);
}

export function runAll() {
  const t0 = performance.now();
  testCosetEnumeration();
  for (const apexMode of APEX_MODES) {
    for (const knot of KNOTS) {
      for (const index of Object.keys(EXPECTED[knot.id] || {}).map(Number)) testKnot(knot, index, apexMode);
      testPacking(knot, apexMode);
    }
    for (const [id, index] of EXPECTED_INFINITE) testInfinite(id, index, apexMode);
  }
  testResolutionControl();
  const failed = results.filter((r) => !r.ok);
  return {
    total: results.length,
    failed: failed.length,
    ms: Math.round(performance.now() - t0),
    results,
  };
}
