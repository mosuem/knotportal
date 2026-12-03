// Builds everything that does not need a graphics context: the sampled
// curve, the cone, the group and its world table.

import { sampleKnot, apexFor } from './knots.js';
import { buildCone } from './cone.js';
import { enumerateCosets } from './group.js';

export const MAX_WORLDS = 4096;

// index: how many times one has to go around a strand to get back to the
// world one started in (2 in the original software).
// apexMode: where the tip of the cut surface is, see knots.js.
//
// Returns { ok: true, ... } or { ok: false, reason }.
export function buildScene(knot, index = 2, maxWorlds = MAX_WORLDS, apexMode = 'inside') {
  const { coarse, fine } = sampleKnot(knot);
  let cone = null;
  let apex = null;
  for (let nudge = 0; nudge < 20 && !cone; nudge++) {
    apex = apexFor(knot, apexMode, coarse, nudge);
    cone = buildCone(coarse, apex);
  }
  if (!cone) return { ok: false, reason: 'No apex in general position was found for this curve.' };

  const relators = cone.relators.slice();
  for (let a = 1; a <= cone.numArcs; a++) relators.push(new Array(index).fill(a));
  // The enumeration may need more cosets on the way than the group has
  // elements, so it gets some headroom above the world limit.
  const result = enumerateCosets(cone.numArcs, relators, maxWorlds * 8);
  if (!result || result.numWorlds > maxWorlds) {
    return {
      ok: false,
      reason: `More than ${maxWorlds} worlds (possibly infinitely many) for "${knot.name}" ` +
        `with ${index} times around.`,
    };
  }
  return {
    ok: true,
    knot,
    index,
    apexMode,
    apex,
    cone,
    fine,
    numWorlds: result.numWorlds,
    ncols: result.ncols,
    table: result.table,
  };
}

// World reached from "world" after the given cone hits, in order.
export function applyHits(scene, world, hits) {
  for (const h of hits) world = scene.table[world * scene.ncols + h.code];
  return world;
}

// World reached by walking straight from a to b, starting in "world".
export function worldAfterMove(scene, world, a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  if (d[0] === 0 && d[1] === 0 && d[2] === 0) return world;
  return applyHits(scene, world, scene.cone.cross(a, d, 1));
}
