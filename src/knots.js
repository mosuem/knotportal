// Knot definitions and geometry.
//
// The curves for the unknot, twisted unknot, trefoil and figure-eight knot are
// the ones in the original Unity project (Assets/_scripts/Knot.cs), with the
// same sizes, so the knots are as large as in the original: a person can walk
// through them. Solomon's seal and the Hopf link are the ones given in the
// paper (Sec. 6.5 and 6.6); the original software did not include them.
//
// Curves are written in the original's axes (x right, y up, z forward, a
// left-handed system). toWorld() converts to the right-handed axes used here
// (x right, y up, z towards the viewer), so the knots look the same as in the
// original from the starting position.

import { v3 } from './math.js';

const { sin, cos, PI } = Math;

export const KNOT_CENTER = [0, 2.1, 0];
export const TUBE_RADIUS = 0.05;
const TUBE_SUBDIVISION = 4; // tube samples per cone segment
const TUBE_SIDES = 12;
const PHASE = 0.3713; // keeps sample points away from symmetric positions

export const KNOTS = [
  {
    id: 'unknot',
    name: 'Unknot',
    samples: [72],
    curves: [(t) => [0.8 * sin(t), 1.5 * cos(t), 0]],
  },
  {
    id: 'twisted',
    name: 'Twisted unknot',
    samples: [120],
    curves: [(t) => [2 * sin(t + 1), 3 * sin(t + 1) * cos(t + 1), sin(t)]],
  },
  {
    id: 'trefoil',
    name: 'Trefoil',
    samples: [120],
    curves: [
      (t) => v3.scale([sin(t) + 2 * sin(2 * t), cos(t) - 2 * cos(2 * t) - 1.2, -sin(3 * t)], 0.4),
    ],
  },
  {
    id: 'figure8',
    name: 'Figure-eight',
    samples: [160],
    curves: [
      (t) => v3.scale(
        [(2 + cos(2 * t)) * cos(3 * t), (2 + cos(2 * t)) * sin(3 * t), sin(4 * t)], 0.5),
    ],
  },
  {
    id: 'solomon',
    name: "Solomon's seal",
    samples: [180],
    curves: [
      (t) => v3.scale(
        [(3 + cos(5 * t)) * cos(2 * t), (3 + cos(5 * t)) * sin(2 * t), sin(5 * t)], 0.36),
    ],
  },
  {
    id: 'hopf',
    name: 'Hopf link',
    samples: [72, 72],
    behindOffset: [0.31, 0.83, -2.0],
    curves: [
      (t) => [-0.55 + 1.1 * cos(t), 1.1 * sin(t), 0],
      (t) => [0.55 + 1.1 * cos(t), 0, 1.1 * sin(t)],
    ],
  },
  {
    id: 't34',
    name: 'Torus knot (3,4)',
    samples: [240],
    curves: [
      (t) => v3.scale(
        [(3 + 1.1 * cos(4 * t)) * cos(3 * t), (3 + 1.1 * cos(4 * t)) * sin(3 * t), 1.1 * sin(4 * t)],
        0.34),
    ],
  },
];

// Where the tip (apex) of the cone-shaped cut surface is put.
//
// Any point off the curve (in general position) gives a valid cut surface,
// with the same worlds joined in the same way. The choice decides when the
// walker's world number changes, what the cut-surface overlay shows, and how
// the worlds are numbered: for the figure-eight knot the two choices below
// number, and so colour, the worlds differently.
//
//   'inside': in the middle of the knot. The cut surface then stays within
//             the knot, so the world number changes while one walks through
//             it. For the unknot the surface is simply the flat disc.
//   'behind': two units behind the knot, as in the original software. The
//             world number then changes later, on leaving a narrow pocket
//             that trails behind the knot.
//
// The small extra offsets keep the apex off the symmetry planes and axes of
// the curves.
export const APEX_MODES = ['inside', 'behind'];
const BEHIND_OFFSET = [0.0137, 0.0071, -2.0];
const INSIDE_OFFSET = [0.0137, 0.0071, 0.0113];

function toWorld(p) {
  return [KNOT_CENTER[0] + p[0], KNOT_CENTER[1] + p[1], KNOT_CENTER[2] - p[2]];
}

// Closed polylines for the cone (coarse) and for the tube (fine). Every
// vertex of a coarse polyline is also a vertex of the fine one.
export function sampleKnot(knot) {
  const coarse = [];
  const fine = [];
  knot.curves.forEach((f, c) => {
    const n = knot.samples[c];
    coarse.push(Array.from({ length: n }, (_, j) => toWorld(f((2 * PI * (j + PHASE)) / n))));
    const m = n * TUBE_SUBDIVISION;
    fine.push(Array.from({ length: m },
      (_, j) => toWorld(f((2 * PI * (j + PHASE * TUBE_SUBDIVISION)) / m))));
  });
  return { coarse, fine };
}

// coarse: the sampled curve (see sampleKnot). "nudge" moves the apex a little
// if it turns out not to be in general position.
export function apexFor(knot, mode, coarse, nudge = 0) {
  let base;
  let o;
  if (mode === 'behind') {
    base = KNOT_CENTER;
    o = knot.behindOffset || BEHIND_OFFSET;
  } else {
    base = [0, 0, 0];
    let count = 0;
    for (const P of coarse) {
      for (const p of P) {
        base = v3.add(base, p);
        count++;
      }
    }
    base = v3.scale(base, 1 / count);
    o = INSIDE_OFFSET;
  }
  return [
    base[0] + o[0] + 0.0173 * nudge,
    base[1] + o[1] + 0.0119 * nudge,
    base[2] + o[2] - 0.0071 * nudge,
  ];
}

// Triangle mesh of a tube around closed polylines.
export function buildTube(components, radius = TUBE_RADIUS, sides = TUBE_SIDES) {
  const positions = [];
  const normals = [];
  const indices = [];
  for (const P of components) {
    const m = P.length;
    const base = positions.length / 3;
    // Tangents and a twist-free frame carried along the curve.
    const tangents = P.map((_, i) => v3.normalize(v3.sub(P[(i + 1) % m], P[(i - 1 + m) % m])));
    const frames = [];
    let n = v3.cross(tangents[0], Math.abs(tangents[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    n = v3.normalize(n);
    for (let i = 0; i < m; i++) {
      const t = tangents[i];
      n = v3.normalize(v3.sub(n, v3.scale(t, v3.dot(n, t))));
      frames.push(n);
    }
    // After one turn the frame has rotated by some angle; spread that angle
    // evenly so that the last ring lines up with the first.
    const t0 = tangents[0];
    const closing = v3.normalize(v3.sub(n, v3.scale(t0, v3.dot(n, t0))));
    const b0 = v3.cross(t0, frames[0]);
    const mismatch = Math.atan2(v3.dot(closing, b0), v3.dot(closing, frames[0]));
    for (let i = 0; i < m; i++) {
      const t = tangents[i];
      const n0 = frames[i];
      const b = v3.cross(t, n0);
      const twist = (-mismatch * i) / m;
      for (let k = 0; k < sides; k++) {
        const a = twist + (2 * PI * k) / sides;
        const dir = v3.add(v3.scale(n0, cos(a)), v3.scale(b, sin(a)));
        positions.push(P[i][0] + radius * dir[0], P[i][1] + radius * dir[1], P[i][2] + radius * dir[2]);
        normals.push(dir[0], dir[1], dir[2]);
      }
    }
    for (let i = 0; i < m; i++) {
      const i2 = (i + 1) % m;
      for (let k = 0; k < sides; k++) {
        const k2 = (k + 1) % sides;
        const p00 = base + i * sides + k, p01 = base + i * sides + k2;
        const p10 = base + i2 * sides + k, p11 = base + i2 * sides + k2;
        indices.push(p00, p10, p11, p00, p11, p01);
      }
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
}
