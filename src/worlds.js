// Colours of the worlds.
//
// The first worlds follow the original: an ice world first, then a forest
// world, a desert world and so on (the original's colour-coded "simple"
// worlds are white, green, yellow, pink, dark blue, grey, light blue, black,
// orange and purple). Further worlds get evenly spread hues, so any number of
// worlds can be told apart.

const NAMED = [
  { name: 'ice', rgb: [0.80, 0.90, 0.98] },
  { name: 'forest', rgb: [0.56, 0.78, 0.47] },
  { name: 'desert', rgb: [0.98, 0.84, 0.42] },
  { name: 'rose', rgb: [0.86, 0.55, 0.74] },
  { name: 'ember', rgb: [0.95, 0.52, 0.26] },
  { name: 'dusk', rgb: [0.26, 0.28, 0.52] },
  { name: 'stone', rgb: [0.58, 0.58, 0.60] },
  { name: 'sea', rgb: [0.30, 0.58, 0.92] },
  { name: 'night', rgb: [0.09, 0.09, 0.13] },
  { name: 'lagoon', rgb: [0.30, 0.86, 0.84] },
  { name: 'violet', rgb: [0.56, 0.36, 0.80] },
];

function hsv(h, s, v) {
  const f = (n) => {
    const k = (n + h * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
}

export function worldColor(w) {
  if (w < NAMED.length) return NAMED[w].rgb;
  const k = w - NAMED.length;
  const hue = (0.11 + k * 0.6180339887) % 1;
  const sat = 0.45 + 0.35 * ((k * 0.37) % 1);
  const val = 0.55 + 0.4 * ((k * 0.73) % 1);
  return hsv(hue, sat, val);
}

export function worldName(w) {
  return w < NAMED.length ? NAMED[w].name : `world ${w + 1}`;
}

export function worldCss(w) {
  const [r, g, b] = worldColor(w);
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

// Colour of a face of the cut surface (used by the cut-surface overlay and
// by the world map). Must match arcColor() in the fragment shader.
export function arcCss(arc) {
  const c = [0, 0.33, 0.67].map((o) => 0.5 + 0.5 * Math.cos(6.2831853 * (arc * 0.381966 + o)));
  return `rgb(${c.map((x) => Math.round(x * 255)).join(', ')})`;
}

// ---------------------------------------------------------------- scenery
//
// Every world has a sun and seven landmarks (pillars or boulders) standing in
// a ring around the knot, well outside it. Their places differ from world to
// world. They are worked out here once and handed to the shader as a texture,
// one row per world.

export const NUM_LANDMARKS = 7;
export const WORLD_TEXELS = 2 + 2 * NUM_LANDMARKS;

function hashu(x) {
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

// A fixed pseudo-random number in [0, 1) for world w and purpose k.
function h01(w, k) {
  const x = (Math.imul(w, 0x9e3779b9) + Math.imul(k, 0x85ebca6b) + 0x27d4eb2f) >>> 0;
  return (hashu(x) >>> 8) / 16777216;
}

// RGBA32F texture data, WORLD_TEXELS texels per world:
//   0        base colour
//   1        direction to the sun
//   2 + 2i   landmark i: centre, radius of a sphere around it
//   3 + 2i   landmark i: half size (pillar) or radius (boulder); w is the share
//            of light stone in its colour, plus 2 for a boulder
// center: the point the landmarks stand around.
// Also returns "clearance": how far from the vertical axis through "center"
// one can go without touching a landmark, in any world.
export function worldTexture(numWorlds, center) {
  const data = new Float32Array(numWorlds * WORLD_TEXELS * 4);
  let clearance = Infinity;
  for (let w = 0; w < numWorlds; w++) {
    const row = w * WORLD_TEXELS * 4;
    data.set(worldColor(w).map((c) => Math.round(c * 255) / 255), row);
    const az = 2 * Math.PI * h01(w, 101);
    const el = ((38 + 26 * h01(w, 102)) * Math.PI) / 180;
    data.set([Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)], row + 4);
    const style = Math.floor(w / 3) % 3; // pillars, boulders, or both in turn
    for (let i = 0; i < NUM_LANDMARKS; i++) {
      const angle = (2 * Math.PI * (i + 0.15 + 0.7 * h01(w, 4 * i + 1))) / NUM_LANDMARKS;
      const distance = 5.5 + 5 * h01(w, 4 * i + 2);
      const size = h01(w, 4 * i + 3);
      const boulder = style === 1 || (style === 2 && i % 2 === 1);
      const x = center[0] + distance * Math.cos(angle);
      const z = center[2] + distance * Math.sin(angle);
      const stone = 0.35 + 0.3 * h01(w, 200 + i);
      let centre, half, around, reach;
      if (boulder) {
        const r = 0.5 + 0.9 * size;
        centre = [x, 0.85 * r, z];
        half = [r, r, r];
        around = r;
        reach = r;
      } else {
        const hy = 0.75 + 1.75 * size;
        const hx = 0.3 + 0.25 * h01(w, 4 * i + 4);
        const hz = 0.3 + 0.25 * h01(w, 4 * i + 5);
        centre = [x, hy, z];
        half = [hx, hy, hz];
        around = Math.hypot(hx, hy, hz);
        reach = Math.hypot(hx, hz);
      }
      clearance = Math.min(clearance, distance - reach);
      data.set([...centre, around * 1.0001 + 1e-4], row + (2 + 2 * i) * 4);
      data.set([...half, stone + (boulder ? 2 : 0)], row + (3 + 2 * i) * 4);
    }
  }
  return { data, clearance };
}
