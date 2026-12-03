// Augmented reality on a phone: where the knot stands in the room.
//
// The knot keeps its own coordinates (the "model"), in which it is more than
// 2 m across. For the room it is turned about the vertical, made smaller and
// moved. Everything else (which world the phone is in, what each pixel sees)
// is still worked out in model coordinates, from the phone's position taken
// back into the model.
//
// Matrices are 4x4 in column-major order, as in math.js.

// Half the size of the knot in the model: the largest distance of the curve
// from "center". components: the sampled curve, one list of points for each
// component.
export function knotRadius(components, center) {
  let radius = 0;
  for (const points of components) {
    for (const p of points) {
      radius = Math.max(radius, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
    }
  }
  return radius;
}

// The level direction in which a phone looks, from the matrix of its pose
// (the phone looks along its own -z; its own +y is the top edge of the
// screen). A phone held flat looks at the floor or the ceiling; then the
// direction in which its top edge points is used (looking down) or the
// opposite one (looking up).
export function levelDirection(pose) {
  let x = -pose[8], z = -pose[10];
  if (Math.hypot(x, z) < 0.35) {
    const sign = -pose[9] < 0 ? 1 : -1;
    x = sign * pose[4];
    z = sign * pose[6];
  }
  const length = Math.hypot(x, z);
  return length < 1e-6 ? [0, 0, -1] : [x / length, 0, z / length];
}

// Puts the knot at a place in the room: upright, its centre at "middle", the
// side that faces the starting place in the model (+z) towards where "ahead"
// comes from.
//   middle: where the knot's centre is to be in the room
//   ahead: a level direction of length 1; the knot faces against it
//   center, radius: the knot in the model (see knotRadius)
//   size: how large the knot is to be in the room, across, in metres
// Returns { toRoom, toModel, scale }: the matrices from model to room
// coordinates and back, and the factor by which the knot is made smaller.
//
// Calling this again with another size makes the knot grow or shrink about
// its centre. Seen from the model, the phone then moves straight towards the
// centre or away from it.
export function knotAt(middle, ahead, center, radius, size) {
  const scale = size / (2 * radius);
  // A turn about the vertical that takes +z to the direction from the knot
  // to the phone: (x, y, z) -> (x cos + z sin, y, -x sin + z cos).
  const sin = -ahead[0], cos = -ahead[2];
  const tx = middle[0] - scale * (center[0] * cos + center[2] * sin);
  const ty = middle[1] - scale * center[1];
  const tz = middle[2] - scale * (-center[0] * sin + center[2] * cos);
  const toRoom = new Float32Array([
    scale * cos, 0, -scale * sin, 0,
    0, scale, 0, 0,
    scale * sin, 0, scale * cos, 0,
    tx, ty, tz, 1,
  ]);
  // Back: undo the shift, turn the other way, make larger.
  const k = 1 / scale;
  const toModel = new Float32Array([
    k * cos, 0, k * sin, 0,
    0, k, 0, 0,
    -k * sin, 0, k * cos, 0,
    -k * (tx * cos - tz * sin), -k * ty, -k * (tx * sin + tz * cos), 1,
  ]);
  return { toRoom, toModel, scale };
}

// Puts the knot in front of the phone, at the phone's height, facing it.
//   head: where the phone is in the room
//   ahead: the level direction in which it looks (see levelDirection)
//   distance: from the phone to the knot's centre, in metres
// Returns what knotAt returns, and "middle": where the knot's centre is now.
export function placeKnot(head, ahead, center, radius, size, distance) {
  const middle = [head[0] + ahead[0] * distance, head[1], head[2] + ahead[2] * distance];
  return { ...knotAt(middle, ahead, center, radius, size), middle };
}
