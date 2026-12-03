// Logic tests. They run in the browser (open test.html); there is no build
// step and no test runner to install.

import { v3, m4 } from './math.js';
import { enumerateCosets } from './group.js';
import { buildScene, worldAfterMove, MAX_WORLDS } from './scene.js';
import { MAX_CHUNKS } from './cone.js';
import { ResolutionController } from './resolution.js';
import { KNOTS, APEX_MODES, KNOT_CENTER } from './knots.js';
import { worldTexture, WORLD_TEXELS, NUM_LANDMARKS } from './worlds.js';
import { TILES_X, TILES_Y, NUM_TILES, SHADOW_BIT, setView, chunkTiles, landmarkTiles } from './tiles.js';
import { placeKnot, knotAt, knotRadius, levelDirection } from './ar.js';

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
// look only at the chunks whose bit is set (bitsLow, bitsHigh: what the tile
// of the pixel says), skip chunks that the ray cannot meet, test the rest
// segment by segment.
function crossPacked(cut, apex, e, dir, bitsLow, bitsHigh, stats) {
  const d = v3.normalize(dir);
  const hits = [];
  if ((bitsLow | bitsHigh) === 0) return hits;
  stats.raysNearCut++;
  const pe = v3.sub(apex, e);
  const plane = v3.cross(pe, d);
  const planeLen = v3.len(plane);
  const across = v3.cross(d, plane);
  const apexAhead = v3.dot(pe, d);
  for (let c = 0; c < cut.numChunks; c++) {
    if ((((c < 32 ? bitsLow : bitsHigh) >>> (c & 31)) & 1) === 0) continue;
    stats.chunksTested++;
    const sphere = cut.chunkSpheres.subarray(c * 4, c * 4 + 4);
    if (Math.abs(v3.dot(sphere, plane)) > sphere[3] * planeLen) continue;
    const centre = [pe[0] + sphere[0], pe[1] + sphere[1], pe[2] + sphere[2]];
    if (v3.dot(centre, across) > sphere[3] * planeLen) continue;
    if (apexAhead < 0 && v3.dot(centre, d) < -sphere[3]) continue;
    stats.chunksExamined++;
    const first = c * cut.chunkSize;
    let sPrev = 0;
    let prev = null;
    for (let j = 0; j <= cut.chunkSize; j++) {
      const v = cut.verts.subarray((first + j) * 4, (first + j) * 4 + 4);
      const s = v3.dot(v, plane);
      if (j > 0 && (sPrev > 0) !== (s > 0) && prev[3] >= 0) {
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

// Does the ray from o along d pass through landmark i of the world whose
// data starts at "row"? The same test as objInterval() in the shader, with
// "some of it lies ahead" as the answer.
function rayMeetsLandmark(data, row, i, o, d) {
  const a = row + (2 + 2 * i) * 4;
  const b = a + 4;
  if (data[b + 3] >= 2) {
    const oc = [o[0] - data[a], o[1] - data[a + 1], o[2] - data[a + 2]];
    const half = v3.dot(oc, d);
    const disc = half * half - (v3.dot(oc, oc) - data[b] * data[b]);
    return disc >= 0 && -half + Math.sqrt(disc) > 0;
  }
  let t0 = -Infinity;
  let t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    const dk = Math.abs(d[k]) < 1e-7 ? 1e-7 : d[k];
    const ta = (data[a + k] - data[b + k] - o[k]) / dk;
    const tb = (data[a + k] + data[b + k] - o[k]) / dk;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  }
  return t1 >= t0 && t1 > 0;
}

function testPacking(knot, apexMode) {
  const tag = `${knot.id}, tip ${apexMode}`;
  const scene = buildScene(knot, 2, MAX_WORLDS, apexMode);
  const cone = scene.cone;
  const cut = cone.packForShader();

  // Every segment is in exactly one chunk, every chunk's sphere holds its
  // vertices, and the sphere around the cut surface holds everything.
  let segments = 0;
  let problems = 0;
  for (let c = 0; c < cut.numChunks; c++) {
    const sphere = cut.chunkSpheres.subarray(c * 4, c * 4 + 4);
    for (let j = 0; j <= cut.chunkSize; j++) {
      const t = c * cut.chunkSize + j;
      if (v3.dist(cut.verts.subarray(t * 4, t * 4 + 3), sphere) > sphere[3]) problems++;
      if (j < cut.chunkSize && cut.verts[t * 4 + 3] >= 0) segments++; // a segment starts here
    }
  }
  if (segments !== cone.numSeg) problems++;
  if (cut.numTexels !== cut.numChunks * cut.chunkSize + 1) problems++;
  for (let t = 0; t < cut.numTexels; t++) {
    const p = [0, 1, 2].map((k) => cut.verts[t * 4 + k] + cone.apex[k]);
    if (v3.dist(p, cut.bound) > cut.bound[3]) problems++;
  }
  if (v3.dist(cone.apex, cut.bound) > cut.bound[3]) problems++;
  check(`${tag}: data for the shader is complete`, problems === 0 && cut.numChunks <= MAX_CHUNKS,
    `${cone.numSeg} segments in ${cut.numChunks} chunks of ${cut.chunkSize}`);

  // Screen tiles. For made-up views, work out the tiles as the renderer
  // does, then follow the rays of some pixels. Looking only at what the
  // pixel's tile allows must lose nothing: no place where the ray passes
  // through the cut surface, no landmark, no shadow.
  const rand = rng([...tag].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 777));
  const WIDTH = 640, HEIGHT = 360, VIEWS = 60, RAYS = 150;
  const proj = m4.perspective((70 * Math.PI) / 180, WIDTH / HEIGHT, 0.05, 500);
  const worlds = worldTexture(scene.numWorlds, KNOT_CENTER);
  const chunkBits = new Uint32Array(NUM_TILES * 2);
  const objectBits = new Uint16Array(NUM_TILES);
  const stats = { raysNearCut: 0, chunksTested: 0, chunksExamined: 0 };
  let differ = 0, passes = 0, rays = 0;
  let landmarksSeen = 0, landmarksLost = 0, shadowsSeen = 0, shadowsLost = 0, objectBitsSet = 0;
  for (let view = 0; view < VIEWS; view++) {
    // A third of the eyes are right in the knot, the others up to 8 m away.
    // Two thirds look towards the knot, the others anywhere.
    const reach = view % 3 === 0 ? 1.3 : 8;
    const eye = [(rand() * 2 - 1) * reach, view % 3 === 0 ? 2.1 + (rand() * 2 - 1) * 1.2 : 0.2 + rand() * 4.5,
      (rand() * 2 - 1) * reach];
    let yaw = rand() * 2 * Math.PI;
    let pitch = (rand() * 2 - 1) * 1.3;
    if (view % 3 !== 1) {
      const to = v3.normalize(v3.sub([rand() - 0.5, 2.1 + rand() - 0.5, rand() - 1], eye));
      yaw = Math.atan2(-to[0], -to[2]);
      pitch = Math.asin(to[1]);
    }
    const viewProj = m4.multiply(proj, m4.viewFromYawPitch(eye, yaw, pitch));
    const inverse = m4.invert(viewProj);
    const world = Math.floor(rand() * scene.numWorlds);
    const row = world * WORLD_TEXELS * 4;
    const sun = [worlds.data[row + 4], worlds.data[row + 5], worlds.data[row + 6]];
    setView(viewProj, [0, 0, WIDTH, HEIGHT]);
    chunkBits.fill(0);
    chunkTiles(cut, cone.apex, chunkBits, 2);
    objectBits.fill(0);
    landmarkTiles(worlds.data, world, eye, objectBits, 0, 1);
    for (let t = 0; t < NUM_TILES; t++) {
      for (let i = 0; i < 2 * SHADOW_BIT; i++) objectBitsSet += (objectBits[t] >> i) & 1;
    }
    for (let i = 0; i < RAYS; i++) {
      const px = Math.floor(rand() * WIDTH), py = Math.floor(rand() * HEIGHT);
      const tile = Math.floor(((py + 0.5) * TILES_Y) / HEIGHT) * TILES_X + Math.floor(((px + 0.5) * TILES_X) / WIDTH);
      const ndc = [((px + 0.5) / WIDTH) * 2 - 1, ((py + 0.5) / HEIGHT) * 2 - 1, 1];
      const d = v3.normalize(v3.sub(m4.transformPoint(inverse, ndc), eye));
      rays++;

      const reference = cone.cross(eye, d);
      const packed = crossPacked(cut, cone.apex, eye, d, chunkBits[2 * tile], chunkBits[2 * tile + 1], stats);
      passes += reference.length;
      if (reference.length !== packed.length || reference.some((h, k) => h.code !== packed[k].code)) differ++;

      // The ground point the ray reaches, if any, lifted as in the shader.
      const ground = d[1] < 0 ? [eye[0] - (eye[1] / d[1]) * d[0], 1e-3, eye[2] - (eye[1] / d[1]) * d[2]] : null;
      for (let k = 0; k < NUM_LANDMARKS; k++) {
        if (rayMeetsLandmark(worlds.data, row, k, eye, d)) {
          landmarksSeen++;
          if (((objectBits[tile] >> k) & 1) === 0) landmarksLost++;
        }
        if (ground && rayMeetsLandmark(worlds.data, row, k, ground, sun)) {
          shadowsSeen++;
          if (((objectBits[tile] >> (SHADOW_BIT + k)) & 1) === 0) shadowsLost++;
        }
      }
    }
  }
  check(`${tag}: screen tiles and skipped chunks lose no pass through the cut surface`, differ <= 2 && passes > 500,
    `${differ} of ${rays} rays differ; ${passes} passes through the cut surface; per ray near it ` +
    `${(stats.chunksTested / Math.max(1, stats.raysNearCut)).toFixed(1)} of ${cut.numChunks} chunks are in its tile ` +
    `and ${(stats.chunksExamined / Math.max(1, stats.raysNearCut)).toFixed(1)} are examined`);
  check(`${tag}: screen tiles lose no landmark and no shadow`,
    landmarksLost === 0 && shadowsLost === 0 && landmarksSeen > 20 && shadowsSeen > 20,
    `${landmarksLost} of ${landmarksSeen} landmark sightings lost, ${shadowsLost} of ${shadowsSeen} shadows; ` +
    `${((100 * objectBitsSet) / (VIEWS * NUM_TILES * 2 * NUM_LANDMARKS)).toFixed(1)}% of the bits are set`);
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

// ------------------------------------------------- augmented reality

function testPlacement() {
  const rand = rng(99);
  let worst = 0; // largest error, in metres in the room
  let wrongSize = 0;
  let worstResize = 0;
  for (let i = 0; i < 200; i++) {
    const head = [(rand() * 2 - 1) * 3, 0.5 + rand() * 1.5, (rand() * 2 - 1) * 3];
    const angle = rand() * 2 * Math.PI;
    const ahead = [Math.cos(angle), 0, Math.sin(angle)];
    const center = [rand() - 0.5, 2.1, rand() - 0.5];
    const radius = 0.8 + rand();
    const size = 0.3 + rand();
    const distance = 0.6 + rand();
    const { toRoom, toModel, scale } = placeKnot(head, ahead, center, radius, size, distance);
    if (Math.abs(scale * 2 * radius - size) > 1e-9) wrongSize++;
    // The centre lands in front of the phone, at the phone's height.
    const c = m4.transformPoint(toRoom, center);
    worst = Math.max(worst, v3.dist(c, [head[0] + ahead[0] * distance, head[1], head[2] + ahead[2] * distance]));
    // The knot's front (+z in the model) faces the phone, up stays up, and
    // nothing is mirrored.
    const front = v3.sub(m4.transformPoint(toRoom, v3.add(center, [0, 0, 1])), c);
    const up = v3.sub(m4.transformPoint(toRoom, v3.add(center, [0, 1, 0])), c);
    const side = v3.sub(m4.transformPoint(toRoom, v3.add(center, [1, 0, 0])), c);
    worst = Math.max(worst, v3.dist(front, v3.scale(ahead, -scale)));
    worst = Math.max(worst, v3.dist(up, [0, scale, 0]));
    worst = Math.max(worst, v3.dist(side, v3.scale(v3.cross(up, front), 1 / scale)));
    // And back again.
    const p = [rand() * 4 - 2, rand() * 4, rand() * 4 - 2];
    worst = Math.max(worst, v3.dist(m4.transformPoint(toModel, m4.transformPoint(toRoom, p)), p) * scale);

    // Another size: the centre stays where it is, and seen from the model
    // the phone moves straight towards the centre or away from it, by the
    // ratio of the sizes.
    const factor = 0.4 + 2 * rand();
    const resized = knotAt(c, ahead, center, radius, size * factor);
    worstResize = Math.max(worstResize, v3.dist(m4.transformPoint(resized.toRoom, center), c));
    const before = v3.sub(m4.transformPoint(toModel, head), center);
    const after = v3.sub(m4.transformPoint(resized.toModel, head), center);
    worstResize = Math.max(worstResize, v3.dist(after, v3.scale(before, 1 / factor)) * resized.scale);
  }
  check('augmented reality: the knot is put in front of the phone, upright, facing it, at the size asked for',
    wrongSize === 0 && worst < 1e-4, `largest error ${worst.toExponential(1)} m in 200 placements`);
  check('augmented reality: the knot grows and shrinks about its centre', worstResize < 1e-4,
    `largest error ${worstResize.toExponential(1)} m in 200 changes of size`);

  // Whether the phone is held upright or flat, looking down or up, "ahead"
  // is the level direction the person holding it faces.
  let off = 0;
  for (let i = 0; i < 200; i++) {
    const yaw = rand() * 2 * Math.PI;
    const pitch = (rand() * 2 - 1) * 1.5;
    const pose = m4.invert(m4.viewFromYawPitch([rand(), rand(), rand()], yaw, pitch));
    const d = levelDirection(pose);
    off = Math.max(off, v3.dist(d, [-Math.sin(yaw), 0, -Math.cos(yaw)]));
  }
  const r = knotRadius([[[0, 2, 3], [0, 2, 0]], [[0, 6, 0]]], [0, 2, 0]);
  check('augmented reality: the direction ahead of the phone, and the size of the knot', off < 1e-4 && r === 4,
    `largest error ${off.toExponential(1)}; radius ${r}`);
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
  testPlacement();
  const failed = results.filter((r) => !r.ok);
  return {
    total: results.length,
    failed: failed.length,
    ms: Math.round(performance.now() - t0),
    results,
  };
}
