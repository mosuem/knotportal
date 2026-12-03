// Measures where the time of a frame goes.
//
// Nearly all the work of a frame is done by the fragment shader on the
// graphics card, so a profile of the JavaScript says little. Instead this
// page measures the shader in two ways:
//
//   1. Timing with parts switched off, one after another: shadows, landmarks,
//      the ground pattern, the cut surface. The differences say what each
//      part costs; what is left is the sky, the fog, the knot itself and the
//      cost of filling the screen at all.
//   2. Counting the steps the shader takes per pixel (chunks tested, vertices
//      read, landmarks examined ...). These numbers do not depend on the
//      machine.
//
// Open bench.html. Options: ?knot=trefoil|figure8|... &w=1280&h=720

import { KNOTS } from './knots.js';
import { buildScene } from './scene.js';
import { Renderer } from './renderer.js';
import { m4 } from './math.js';

const params = new URLSearchParams(location.search);
const WIDTH = parseInt(params.get('w') || '1280', 10);
const HEIGHT = parseInt(params.get('h') || '720', 10);
const FOV = (70 * Math.PI) / 180;

const VIEWS = [
  { name: 'in front of the knot', pos: [0, 1.7, 3.6], yaw: 0, pitch: 0.05 },
  { name: 'close to the knot', pos: [0.3, 1.9, 1.2], yaw: 0.1, pitch: 0 },
  { name: 'inside the knot', pos: [0.1, 1.6, -0.3], yaw: 2.2, pitch: 0.2 },
  { name: 'looking away from the knot', pos: [0, 1.7, 3.6], yaw: Math.PI, pitch: 0.05 },
];

// Parts are switched off cumulatively, in this order.
const PARTS = [
  { name: 'shadows', define: 'SKIP_SHADOWS' },
  { name: 'landmarks', define: 'SKIP_LANDMARKS' },
  { name: 'ground pattern', define: 'PLAIN_GROUND' },
  { name: 'cut surface', define: 'SKIP_CUT' },
];
const REST = 'sky, fog, knot, filling the screen';

const COUNTERS = [
  'chunks of the cut surface tested',
  'curve vertices read',
  'landmarks tested against their sphere',
  'landmarks intersected exactly',
  'shadow casters tested against their sphere',
  'shadow casters intersected exactly',
  'pieces of the ray followed through a world',
  'screen tiles looked up',
];

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

export async function runBench(canvas, report = () => {}) {
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 is not available.');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const knot = KNOTS.find((k) => k.id === (params.get('knot') || 'trefoil')) || KNOTS[2];
  const scene = buildScene(knot, 2);
  if (!scene.ok) throw new Error(scene.reason);

  // One renderer per variant: the full picture, then with more and more parts off.
  const variants = [{ name: 'everything', defines: [] }];
  for (let i = 0; i < PARTS.length; i++) {
    variants.push({ name: `without ${PARTS[i].name}`, defines: PARTS.slice(0, i + 1).map((p) => p.define) });
  }
  for (const v of variants) {
    v.renderer = new Renderer(gl, v.defines);
    v.renderer.setScene(scene);
  }
  const counting = new Renderer(gl, ['COUNT_WORK']);
  counting.setScene(scene);

  const proj = m4.perspective(FOV, WIDTH / HEIGHT, 0.05, 500);
  const camera = (view) => ({
    viewport: [0, 0, WIDTH, HEIGHT],
    view: m4.viewFromYawPitch(view.pos, view.yaw, view.pitch),
    proj,
    eye: view.pos,
    eyeWorld: 0,
  });
  const drawWith = (renderer, view, extra = {}) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    renderer.draw({ ...camera(view), ...extra });
  };

  const one = new Uint8Array(4);
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); // waits for the drawing to finish

  // Time of one frame in ms, measured from outside: draw, then wait for the result.
  const wallTime = (draw) => {
    draw();
    sync();
    let t0 = performance.now();
    draw();
    sync();
    const pilot = Math.max(0.05, performance.now() - t0);
    const repeats = Math.max(1, Math.min(40, Math.round(40 / pilot)));
    let best = Infinity;
    for (let k = 0; k < 4; k++) {
      t0 = performance.now();
      for (let i = 0; i < repeats; i++) draw();
      sync();
      best = Math.min(best, (performance.now() - t0) / repeats);
    }
    return best;
  };

  // Time of one frame in ms as reported by the graphics card, if the browser offers that.
  const gpuTime = async (draw) => {
    if (!timer) return null;
    const repeats = 4;
    const query = gl.createQuery();
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    for (let i = 0; i < repeats; i++) draw();
    gl.endQuery(timer.TIME_ELAPSED_EXT);
    gl.flush();
    for (let tries = 0; tries < 120; tries++) {
      await nextFrame();
      if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
        const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
        const ns = gl.getQueryParameter(query, gl.QUERY_RESULT);
        gl.deleteQuery(query);
        return disjoint ? null : ns / 1e6 / repeats;
      }
    }
    gl.deleteQuery(query);
    return null;
  };

  const results = {
    gpu,
    size: [WIDTH, HEIGHT],
    knot: knot.id,
    segments: scene.cone.numSeg,
    timing: timer ? 'graphics card timer' : 'draw and wait',
    parts: [...PARTS.map((p) => p.name), REST],
    views: [],
  };

  for (const view of VIEWS) {
    report(`Measuring: ${view.name} ...`);
    await nextFrame();
    const row = { view: view.name, ms: [], parts: {}, counts: {} };
    for (const v of variants) {
      const draw = () => drawWith(v.renderer, view);
      const wall = wallTime(draw);
      const card = await gpuTime(draw);
      row.ms.push(card === null ? wall : card);
    }
    row.total = row.ms[0];
    PARTS.forEach((p, i) => { row.parts[p.name] = row.ms[i] - row.ms[i + 1]; });
    row.parts[REST] = row.ms[PARTS.length];

    // Steps per pixel.
    const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
    let nearCut = 0;
    let through = 0;
    COUNTERS.forEach((name, k) => {
      drawWith(counting, view, { counter: k });
      gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let sum = 0;
      nearCut = 0;
      through = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        sum += pixels[i];
        if (pixels[i + 2] > 127) nearCut++;
        if (pixels[i + 1] > 0) through++;
      }
      row.counts[name] = sum / (WIDTH * HEIGHT);
    });
    row.shareNearCut = nearCut / (WIDTH * HEIGHT);
    row.shareThroughCut = through / (WIDTH * HEIGHT);

    // What the JavaScript side of a frame costs: issuing the drawing commands.
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) drawWith(variants[0].renderer, view);
    row.javascriptMs = (performance.now() - t0) / 200;
    sync();
    results.views.push(row);
  }
  drawWith(variants[0].renderer, VIEWS[0]);
  report('Done.');
  return results;
}

export function resultsAsText(r) {
  const lines = [];
  lines.push(`Drawn by: ${r.gpu}`);
  lines.push(`Picture: ${r.size[0]} x ${r.size[1]}, ${r.knot} (${r.segments} segments), timed by: ${r.timing}`);
  lines.push('');
  lines.push('Milliseconds per frame, and what each part costs:');
  for (const v of r.views) {
    lines.push(`  ${v.view}: ${v.total.toFixed(2)} ms`);
    for (const name of r.parts) {
      const ms = v.parts[name];
      lines.push(`      ${name.padEnd(36)} ${ms.toFixed(2).padStart(8)} ms  ${Math.round((100 * ms) / v.total).toString().padStart(3)}%`);
    }
    lines.push(`      (JavaScript per frame: ${v.javascriptMs.toFixed(3)} ms)`);
  }
  lines.push('');
  lines.push('Steps per pixel, averaged over the picture:');
  for (const v of r.views) {
    lines.push(`  ${v.view}: ${Math.round(100 * v.shareNearCut)}% of pixels near the cut surface, ` +
      `${Math.round(100 * v.shareThroughCut)}% looking through it`);
    for (const [name, value] of Object.entries(v.counts)) {
      lines.push(`      ${name.padEnd(44)} ${value.toFixed(2).padStart(7)}`);
    }
  }
  return lines.join('\n');
}
