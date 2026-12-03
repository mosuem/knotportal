// Screen tiles.
//
// Once per frame the picture is divided into TILES_X x TILES_Y tiles, and for
// every tile it is worked out here which parts of the scene can show in it at
// all: which chunks of the cut surface, and for every world which landmarks
// and which shadows. The shader looks up the tile of its pixel and examines
// only those, which for most pixels is nothing.
//
// This works for the landmarks of every world, whichever world the eye is in:
// all worlds lie along the same straight eye rays, so a thing at a given place
// can only show in the pixels that its outline covers.
//
// Everything is made of flat pieces (the triangles of the cut surface, the
// sides of the box around a landmark, the patches of ground a shadow can fall
// on). A piece is cut to the screen, and the tiles it touches are marked.

import { WORLD_TEXELS, NUM_LANDMARKS } from './worlds.js';

export const TILES_X = 32;
export const TILES_Y = 24;
export const NUM_TILES = TILES_X * TILES_Y;

// Bits of a tile of a world: bit i for landmark i, bit SHADOW_BIT + i for its shadow.
export const SHADOW_BIT = 8;

// A piece also marks the tiles within this many pixels of it. The shader
// works in single precision and may disagree with the numbers here by a
// small fraction of a pixel.
const MARGIN = 1.5;

// A corner this near to the plane through the eye lies in the eye itself
// (after the piece has been cut to the screen).
const AT_EYE = 1e-12;

// Corners of the piece being worked on, after the view projection: x, y, w.
const CAP = 16;
let cx = new Float64Array(CAP), cy = new Float64Array(CAP), cw = new Float64Array(CAP);
let dx = new Float64Array(CAP), dy = new Float64Array(CAP), dw = new Float64Array(CAP);
const side = new Float64Array(CAP);
const tu = new Float64Array(CAP), tv = new Float64Array(CAP); // corners in units of tiles

let m = null; // view projection matrix
let guardX = 1, guardY = 1; // the screen, a little enlarged, is |x| <= guardX * w, |y| <= guardY * w
let marginU = 0, marginV = 0; // MARGIN in units of tiles

// Must be called before the functions below, for every view.
//   viewProj: 4x4 matrix; viewport: x, y, width, height in pixels
export function setView(viewProj, viewport) {
  m = viewProj;
  guardX = 1 + (4 * MARGIN) / viewport[2];
  guardY = 1 + (4 * MARGIN) / viewport[3];
  marginU = (MARGIN * TILES_X) / viewport[2];
  marginV = (MARGIN * TILES_Y) / viewport[3];
}

// Sets corner k of the piece.
function corner(k, x, y, z) {
  cx[k] = m[0] * x + m[4] * y + m[8] * z + m[12];
  cy[k] = m[1] * x + m[5] * y + m[9] * z + m[13];
  cw[k] = m[3] * x + m[7] * y + m[11] * z + m[15];
}

// Cuts the piece with n corners to the (enlarged) screen. Returns the new
// number of corners, 0 if nothing is left. What is left lies in front of the
// eye, so no separate treatment of things behind the eye is needed.
function cutToScreen(n) {
  for (let edge = 0; edge < 4 && n > 0; edge++) {
    let outside = 0;
    for (let k = 0; k < n; k++) {
      const s = edge === 0 ? guardX * cw[k] - cx[k]
        : edge === 1 ? guardX * cw[k] + cx[k]
          : edge === 2 ? guardY * cw[k] - cy[k]
            : guardY * cw[k] + cy[k];
      side[k] = s;
      if (s < 0) outside++;
    }
    if (outside === 0) continue;
    if (outside === n) return 0;
    let o = 0;
    for (let k = 0; k < n; k++) {
      const j = k + 1 < n ? k + 1 : 0;
      const sk = side[k], sj = side[j];
      if (sk >= 0) {
        dx[o] = cx[k]; dy[o] = cy[k]; dw[o] = cw[k];
        o++;
      }
      if ((sk >= 0) !== (sj >= 0)) {
        const t = sk / (sk - sj);
        dx[o] = cx[k] + t * (cx[j] - cx[k]);
        dy[o] = cy[k] + t * (cy[j] - cy[k]);
        dw[o] = cw[k] + t * (cw[j] - cw[k]);
        o++;
      }
    }
    let swap = cx; cx = dx; dx = swap;
    swap = cy; cy = dy; dy = swap;
    swap = cw; cw = dw; dw = swap;
    n = o;
  }
  return n;
}

// Marks the tiles that the piece with n corners (set with corner()) touches:
// sets "bit" in out[offset + tile * stride]. The piece must be flat and convex.
function mark(n, out, offset, stride, bit) {
  n = cutToScreen(n);
  if (n === 0) return;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let k = 0; k < n; k++) {
    const w = cw[k];
    if (!(w > AT_EYE)) {
      // The piece passes through the eye: it may show anywhere.
      for (let t = 0; t < NUM_TILES; t++) out[offset + t * stride] |= bit;
      return;
    }
    const u = ((cx[k] / w) * 0.5 + 0.5) * TILES_X;
    const v = ((cy[k] / w) * 0.5 + 0.5) * TILES_Y;
    tu[k] = u; tv[k] = v;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  const firstRow = Math.max(0, Math.floor(vMin - marginV));
  const lastRow = Math.min(TILES_Y - 1, Math.floor(vMax + marginV));
  for (let row = firstRow; row <= lastRow; row++) {
    let lo = uMin, hi = uMax;
    if (lastRow > firstRow) {
      // The part of the piece within this row of tiles: between which
      // columns does it lie? As the piece is convex, its edges tell.
      const bottom = row - marginV, top = row + 1 + marginV;
      lo = Infinity; hi = -Infinity;
      for (let k = 0; k < n; k++) {
        const j = k + 1 < n ? k + 1 : 0;
        let ua = tu[k], ub = tu[j];
        const va = tv[k], vb = tv[j];
        if ((va < bottom && vb < bottom) || (va > top && vb > top)) continue;
        const slope = (ub - ua) / (vb - va); // only used where the edge leaves the row, so vb != va
        if (va < bottom) ua += (bottom - va) * slope;
        else if (va > top) ua += (top - va) * slope;
        if (vb < bottom) ub += (bottom - vb) * slope;
        else if (vb > top) ub += (top - vb) * slope;
        if (ua < lo) lo = ua;
        if (ua > hi) hi = ua;
        if (ub < lo) lo = ub;
        if (ub > hi) hi = ub;
      }
      if (!(lo <= hi)) continue;
    }
    const first = Math.max(0, Math.floor(lo - marginU));
    const last = Math.min(TILES_X - 1, Math.floor(hi + marginU));
    for (let i = offset + (row * TILES_X + first) * stride, end = offset + (row * TILES_X + last) * stride;
      i <= end; i += stride) out[i] |= bit;
  }
}

// Which chunks of the cut surface can show in which tile.
//   cut: what Cone.packForShader() returned; apex: the tip of the cut surface
//   out: an array with "stride" 32-bit words per tile. Bit c of the first two
//        words of a tile is set if chunk c can show in the tile.
export function chunkTiles(cut, apex, out, stride) {
  const verts = cut.verts;
  for (let c = 0; c < cut.numChunks; c++) {
    const offset = c >> 5;
    const bit = 1 << (c & 31);
    for (let t = c * cut.chunkSize; t < (c + 1) * cut.chunkSize; t++) {
      if (verts[4 * t + 3] < 0) continue; // no segment starts at a repeated vertex
      corner(0, apex[0], apex[1], apex[2]);
      corner(1, apex[0] + verts[4 * t], apex[1] + verts[4 * t + 1], apex[2] + verts[4 * t + 2]);
      corner(2, apex[0] + verts[4 * t + 4], apex[1] + verts[4 * t + 5], apex[2] + verts[4 * t + 6]);
      mark(3, out, offset, stride, bit);
    }
  }
}

// The sides of the box x0..x1, y0..y1, z0..z1 that face the point (px, py,
// pz), each handed to "piece" as four corners. Returns how many there were:
// 0 means the point is inside the box.
function facingSides(x0, y0, z0, x1, y1, z1, px, py, pz, piece) {
  let count = 0;
  if (px < x0 || px > x1) {
    const x = px < x0 ? x0 : x1;
    piece(x, y0, z0, x, y1, z0, x, y1, z1, x, y0, z1);
    count++;
  }
  if (py < y0 || py > y1) {
    const y = py < y0 ? y0 : y1;
    piece(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1);
    count++;
  }
  if (pz < z0 || pz > z1) {
    const z = pz < z0 ? z0 : z1;
    piece(x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z);
    count++;
  }
  return count;
}

// Which landmarks and which shadows of one world can show in which tile.
//   data: what worldTexture() returned; eye: position of the eye
//   out: bit i of out[offset + tile * stride] is set if landmark i can show
//        in the tile, bit SHADOW_BIT + i if its shadow can.
export function landmarkTiles(data, world, eye, out, offset, stride) {
  const row = world * WORLD_TEXELS * 4;
  // Towards the sun; a point (x, y, z) throws its shadow on the ground at
  // (x - y * slopeX, 0, z - y * slopeZ).
  const slopeX = data[row + 4] / data[row + 5];
  const slopeZ = data[row + 6] / data[row + 5];
  let bit = 0;
  const body = (ax, ay, az, bx, by, bz, ex, ey, ez, fx, fy, fz) => {
    corner(0, ax, ay, az); corner(1, bx, by, bz); corner(2, ex, ey, ez); corner(3, fx, fy, fz);
    mark(4, out, offset, stride, bit);
  };
  const shadow = (ax, ay, az, bx, by, bz, ex, ey, ez, fx, fy, fz) => {
    corner(0, ax - ay * slopeX, 0, az - ay * slopeZ);
    corner(1, bx - by * slopeX, 0, bz - by * slopeZ);
    corner(2, ex - ey * slopeX, 0, ez - ey * slopeZ);
    corner(3, fx - fy * slopeX, 0, fz - fy * slopeZ);
    mark(4, out, offset, stride, bit);
  };
  for (let i = 0; i < NUM_LANDMARKS; i++) {
    const a = row + (2 + 2 * i) * 4; // centre
    const b = a + 4; // half size of the box around it
    const x0 = data[a] - data[b], x1 = data[a] + data[b];
    const y0 = data[a + 1] - data[b + 1], y1 = data[a + 1] + data[b + 1];
    const z0 = data[a + 2] - data[b + 2], z1 = data[a + 2] + data[b + 2];

    // The landmark shows where the sides of its box that face the eye show.
    bit = 1 << i;
    if (facingSides(x0, y0, z0, x1, y1, z1, eye[0], eye[1], eye[2], body) === 0) {
      for (let t = 0; t < NUM_TILES; t++) out[offset + t * stride] |= bit; // the eye is inside
    }

    // Its shadow falls where the shadows of the sides that face the sun
    // fall. The shader asks for the shadow a millimetre above the ground;
    // a slightly wider box makes up for that.
    bit = 1 << (SHADOW_BIT + i);
    const e = 0.02;
    facingSides(x0 - e, y0, z0 - e, x1 + e, y1, z1 + e,
      slopeX > 0 ? Infinity : -Infinity, Infinity, slopeZ > 0 ? Infinity : -Infinity, shadow);
  }
}
