// KnotPortal for the browser: application wiring, input, the on-screen panel
// and the WebXR sessions (virtual reality, and augmented reality on a phone).

import { KNOTS, APEX_MODES, KNOT_CENTER } from './knots.js';
import { buildScene, worldAfterMove, applyHits, MAX_WORLDS } from './scene.js';
import { Renderer } from './renderer.js';
import { ResolutionController } from './resolution.js';
import { m4, v3 } from './math.js';
import { worldCss, worldName, arcCss } from './worlds.js';
import { placeKnot, knotAt, knotRadius, levelDirection } from './ar.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const canvas = $('view');

function fatal(message) {
  const el = $('fatal');
  el.textContent = message;
  el.style.display = 'flex';
  $('hud').style.display = 'none';
  throw new Error(message);
}

const contextOptions = { antialias: false, alpha: false, powerPreference: 'high-performance' };
const gl = canvas.getContext('webgl2', { ...contextOptions, xrCompatible: true }) ||
  canvas.getContext('webgl2', contextOptions);
if (!gl) fatal('KnotPortal needs WebGL 2, which this browser or device does not provide.');

let renderer;
try {
  renderer = new Renderer(gl);
} catch (e) {
  fatal(String(e.message || e));
}
let arRenderer = null; // made when augmented reality is first entered

// What draws the picture. A browser without access to a graphics card falls
// back to drawing in software, which is far slower; the panel says so.
const gpuInfo = gl.getExtension('WEBGL_debug_renderer_info');
const gpuName = String(gl.getParameter(gpuInfo ? gpuInfo.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
const softwareRendering = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(gpuName);

// The resolution adapts to the frame rate, unless the address fixes it with "scale=".
const resolution = new ResolutionController({ auto: !params.has('scale') });

// Starting pose: in front of the knot, at eye height, looking at it.
const START = { pos: [0, 1.7, 3.6], yaw: 0, pitch: 0.05 };
const FOV = (70 * Math.PI) / 180;
const NEAR = 0.05;
const FAR = 500;
const WALK_SPEED = 2.2; // metres per second
const TURN_SPEED = 1.4; // radians per second
const MAP_MAX_WORLDS = 48;
const LIST_MAX_WORLDS = 60;
// In VR the floor-level origin of the tracked space is put this far in front of
// the knot, so that the knot is within a few steps, as in the original.
const XR_ORIGIN = [0, 0, 1.6];
// In augmented reality the knot floats in the room. At first it is this many
// metres across ("arsize=" in the address changes that); two fingers on the
// screen, or the buttons, make it larger or smaller. Only the phone has to
// fit through it.
const AR_MIN_SIZE = 0.2;
const AR_MAX_SIZE = 3;
const AR_SIZE_STEP = 1.25; // one press of a size button
let arSize = Math.min(AR_MAX_SIZE, Math.max(AR_MIN_SIZE, parseFloat(params.get('arsize') || '0.6') || 0.6));
const AR_NEAR = 0.02;
const AR_FAR = 100;
const DOUBLE_TAP_MS = 450;
// Upper limit for the number of canvas pixels per CSS pixel. The picture is
// computed per pixel, so very dense displays would cost a lot for little gain.
const MAX_PIXEL_RATIO = 1.5;

const state = {
  knotIndex: Math.max(0, KNOTS.findIndex((k) => k.id === (params.get('knot') || 'trefoil'))),
  index: Math.min(6, Math.max(2, parseInt(params.get('n') || '2', 10) || 2)),
  apexMode: APEX_MODES.includes(params.get('cut')) ? params.get('cut') : 'inside',
  scene: null,
  pos: START.pos.slice(),
  yaw: START.yaw,
  pitch: START.pitch,
  world: 0,
  visited: new Set([0]),
  worldChanges: true,
  showCut: false,
  resScale: Math.min(2, Math.max(0.25, parseFloat(params.get('scale') || '1') || 1)),
  paused: params.get('paused') === '1',
  keys: new Set(),
  xr: null,
};

// ---------------------------------------------------------------- scene

function setNotice(text) {
  $('notice').textContent = text || '';
}

function resetPose() {
  state.pos = START.pos.slice();
  state.yaw = START.yaw;
  state.pitch = START.pitch;
  state.world = 0;
  state.visited = new Set([0]);
}

// Loads a knot. Returns false (and keeps the current scene) if the knot has
// too many worlds for the chosen number of turns.
function loadScene(knotIndex, index, apexMode = state.apexMode) {
  const maxWorlds = Math.min(MAX_WORLDS, renderer.maxTextureSize);
  const scene = buildScene(KNOTS[knotIndex], index, maxWorlds, apexMode);
  if (!scene.ok) {
    setNotice(scene.reason);
    $('knot').value = String(state.knotIndex);
    $('index').value = String(state.index);
    $('apex').value = state.apexMode;
    return false;
  }
  state.scene = scene;
  state.knotIndex = knotIndex;
  state.index = index;
  state.apexMode = apexMode;
  renderer.setScene(scene);
  if (arRenderer) arRenderer.setScene(scene);
  if (state.xr && state.xr.ar) state.xr.place = true; // put the new knot in front of the phone
  resetPose();
  setNotice('');
  resolution.settle();
  $('knot').value = String(knotIndex);
  $('index').value = String(index);
  $('apex').value = apexMode;
  buildWorldList();
  updateHud();
  return true;
}

// Loads a knot with the current number of turns; if that gives too many
// worlds, falls back to the original rule (twice around) and says so.
function loadKnotOrFallBack(knotIndex, index) {
  if (loadScene(knotIndex, index)) return;
  if (loadScene(knotIndex, 2)) {
    setNotice(`"${KNOTS[knotIndex].name}" has too many worlds with ${index} times around; showing 2.`);
  }
}

function setWorld(world) {
  if (world === state.world) return;
  state.world = world;
  state.visited.add(world);
  updateHud();
}

// Moves the head to a new position. Walking through the cut surface changes
// the world; nothing is visible at that moment, because the picture is
// computed from the same crossings.
function moveTo(pos) {
  if (state.worldChanges) {
    setWorld(worldAfterMove(state.scene, state.world, state.pos, pos));
  }
  state.pos = pos;
}

// ---------------------------------------------------------------- panel

function buildWorldList() {
  const list = $('worldList');
  list.textContent = '';
  const n = state.scene.numWorlds;
  if (n > LIST_MAX_WORLDS) return;
  for (let w = 0; w < n; w++) {
    const b = document.createElement('button');
    b.style.background = worldCss(w);
    b.title = `World ${w + 1} (${worldName(w)})`;
    if (w < 9) b.textContent = String(w + 1);
    b.addEventListener('click', () => setWorld(w));
    list.appendChild(b);
  }
}

function drawMap() {
  const map = $('map');
  const scene = state.scene;
  const n = scene.numWorlds;
  if (n > MAP_MAX_WORLDS || n < 2) {
    map.style.display = 'none';
    return;
  }
  map.style.display = 'block';
  const ctx = map.getContext('2d');
  const size = map.width;
  ctx.clearRect(0, 0, size, size);
  const R = size / 2 - 16;
  const at = (w) => {
    const a = (2 * Math.PI * w) / n - Math.PI / 2;
    return [size / 2 + R * Math.cos(a), size / 2 + R * Math.sin(a)];
  };
  // One line per face of the cut surface and world: where that face leads.
  ctx.lineWidth = 1.2;
  for (let arc = 0; arc < scene.cone.numArcs; arc++) {
    ctx.strokeStyle = arcCss(arc);
    ctx.globalAlpha = 0.75;
    for (let w = 0; w < n; w++) {
      const t = scene.table[w * scene.ncols + 2 * arc];
      if (t === w || (state.index === 2 && t < w)) continue;
      const [x0, y0] = at(w);
      const [x1, y1] = at(t);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  const r = Math.max(3, Math.min(9, (Math.PI * R) / n - 1.5));
  for (let w = 0; w < n; w++) {
    const [x, y] = at(w);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = worldCss(w);
    ctx.globalAlpha = state.visited.has(w) ? 1 : 0.4;
    ctx.fill();
    ctx.globalAlpha = 1;
    if (w === state.world) {
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x, y, r + 3, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }
}

function updateHud() {
  const scene = state.scene;
  $('worldSwatch').style.background = worldCss(state.world);
  $('worldLabel').textContent =
    `World ${state.world + 1} of ${scene.numWorlds} (${worldName(state.world)})`;
  $('arSwatch').style.background = worldCss(state.world);
  $('arLabel').textContent = state.world === 0
    ? `World 1 of ${scene.numWorlds}: the room as it is`
    : `World ${state.world + 1} of ${scene.numWorlds}: ${worldName(state.world)}`;
  const cone = scene.cone;
  $('stats').textContent =
    `${scene.numWorlds} worlds, ${state.visited.size} visited. ` +
    `Cut surface: ${cone.numArcs} ${cone.numArcs === 1 ? 'face' : 'faces'}, ` +
    `${cone.crossings.length} ${cone.crossings.length === 1 ? 'crossing' : 'crossings'} seen from its tip.`;
  const buttons = $('worldList').children;
  for (let w = 0; w < buttons.length; w++) {
    buttons[w].classList.toggle('current', w === state.world);
    buttons[w].classList.toggle('unvisited', !state.visited.has(w));
  }
  drawMap();
}

function initPanel() {
  const knotSelect = $('knot');
  KNOTS.forEach((k, i) => knotSelect.add(new Option(k.name, String(i))));
  const indexSelect = $('index');
  for (let n = 2; n <= 6; n++) indexSelect.add(new Option(n === 2 ? '2 (original)' : String(n), String(n)));
  knotSelect.addEventListener('change', () => {
    const knotIndex = parseInt(knotSelect.value, 10);
    loadKnotOrFallBack(knotIndex, state.index);
    knotSelect.blur();
  });
  indexSelect.addEventListener('change', () => {
    loadScene(state.knotIndex, parseInt(indexSelect.value, 10));
    indexSelect.blur();
  });
  const apexSelect = $('apex');
  apexSelect.add(new Option('inside the knot', 'inside'));
  apexSelect.add(new Option('behind it (original)', 'behind'));
  apexSelect.addEventListener('change', () => {
    loadScene(state.knotIndex, state.index, apexSelect.value);
    apexSelect.blur();
  });
  $('cut').addEventListener('change', (e) => { state.showCut = e.target.checked; });
  $('changes').addEventListener('change', (e) => { state.worldChanges = e.target.checked; });
}

// ---------------------------------------------------------------- input

function initInput() {
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey || e.altKey) return;
    state.keys.add(e.code);
    const n = KNOTS.length;
    switch (e.code) {
      case 'KeyT': loadKnotOrFallBack((state.knotIndex + 1) % n, state.index); break;
      case 'KeyR': loadKnotOrFallBack((state.knotIndex + n - 1) % n, state.index); break;
      case 'KeyN': loadKnotOrFallBack(state.knotIndex, state.index >= 6 ? 2 : state.index + 1); break;
      case 'KeyB': resetPose(); updateHud(); break;
      case 'KeyC': state.showCut = !state.showCut; $('cut').checked = state.showCut; break;
      case 'KeyP': state.worldChanges = !state.worldChanges; $('changes').checked = state.worldChanges; break;
      case 'KeyH': $('hud').style.display = $('hud').style.display === 'none' ? '' : 'none'; break;
      default:
        if (/^Digit[1-9]$/.test(e.code)) {
          const w = parseInt(e.code.slice(5), 10) - 1;
          if (w < state.scene.numWorlds) setWorld(w);
        }
    }
    if (e.code === 'Space') e.preventDefault();
  });
  window.addEventListener('keyup', (e) => state.keys.delete(e.code));
  window.addEventListener('blur', () => state.keys.clear());

  const look = (dx, dy) => {
    state.yaw -= dx * 0.0024;
    state.pitch = Math.max(-1.5, Math.min(1.5, state.pitch - dy * 0.0024));
  };
  canvas.addEventListener('click', () => {
    if (document.pointerLockElement !== canvas && canvas.requestPointerLock) {
      const p = canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    }
  });
  let dragging = false;
  canvas.addEventListener('mousedown', () => { dragging = true; });
  window.addEventListener('mouseup', () => { dragging = false; });
  window.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas || dragging) look(e.movementX, e.movementY);
  });
}

function stepDesktop(dt) {
  const k = state.keys;
  const { forward, right } = m4.basisFromYawPitch(state.yaw, state.pitch);
  let move = [0, 0, 0];
  const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
  const s = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
  const u = (k.has('Space') ? 1 : 0) - (k.has('ShiftLeft') || k.has('ShiftRight') ? 1 : 0);
  move = v3.add(move, v3.scale(forward, f));
  move = v3.add(move, v3.scale(right, s));
  move = v3.add(move, [0, u, 0]);
  const turn = (k.has('KeyQ') || k.has('ArrowLeft') ? 1 : 0) - (k.has('KeyE') || k.has('ArrowRight') ? 1 : 0);
  state.yaw += turn * TURN_SPEED * dt;
  if (move[0] || move[1] || move[2]) {
    const step = v3.scale(v3.normalize(move), WALK_SPEED * dt);
    const pos = v3.add(state.pos, step);
    pos[1] = Math.max(0.15, pos[1]); // stay above the ground
    moveTo(pos);
  }
}

// ---------------------------------------------------------------- drawing

function resizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO) * state.resScale;
  const w = Math.max(2, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(2, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

function desktopCamera() {
  const w = canvas.width;
  const h = canvas.height;
  return {
    viewport: [0, 0, w, h],
    view: m4.viewFromYawPitch(state.pos, state.yaw, state.pitch),
    proj: m4.perspective(FOV, w / h, NEAR, FAR),
    eye: state.pos,
    eyeWorld: state.world,
  };
}

function drawDesktop(debug = false) {
  resizeCanvas();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.depthMask(true);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const camera = desktopCamera();
  renderer.draw({ ...camera, showCut: state.showCut, debug });
  return camera;
}

function showSpeed() {
  if (!resolution.averageMs) return;
  let text = `${Math.round(1000 / resolution.averageMs)} frames per second at ` +
    `${Math.round(state.resScale * 100)}% resolution.`;
  if (softwareRendering) text += ' This browser is drawing without a graphics card, which is slow.';
  $('speed').textContent = text;
}

let lastTime = 0;
function frame(now) {
  const elapsed = now - lastTime;
  lastTime = now;
  if (!state.xr) {
    if (resolution.update(elapsed)) {
      if (resolution.auto) state.resScale = resolution.scale;
      showSpeed();
    }
    stepDesktop(Math.min(0.1, elapsed / 1000));
    drawDesktop();
    requestAnimationFrame(frame);
  }
}

// ---------------------------------------------------------------- WebXR
//
// Room-scale VR: the head position comes from the headset, so walking around
// the room walks through the knot. Each eye gets its own world, found from
// the head's world and the short path from the head to that eye.

async function xrSupported(mode) {
  if (!navigator.xr || !navigator.xr.isSessionSupported) return false;
  try {
    return await navigator.xr.isSessionSupported(mode);
  } catch (e) {
    return false;
  }
}

// Back to the picture on the page when a session ends.
function xrEnded() {
  state.xr = null;
  $('vr').textContent = 'Enter VR';
  $('ar').textContent = 'Enter AR';
  $('arOverlay').style.display = 'none';
  resetPose();
  updateHud();
  lastTime = performance.now();
  requestAnimationFrame(frame);
}

async function toggleVR() {
  if (state.xr) {
    state.xr.session.end();
    return;
  }
  try {
    const session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'] });
    await gl.makeXRCompatible();
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl), depthNear: NEAR, depthFar: FAR });
    const refSpace = await session.requestReferenceSpace('local-floor');
    state.xr = { session, refSpace, started: false };
    $('vr').textContent = 'Leave VR';
    session.addEventListener('end', xrEnded);
    session.requestAnimationFrame(xrFrame);
  } catch (e) {
    setNotice(`Could not start VR: ${e.message || e}`);
  }
}

// Sets how large the knot is in the room, across, in metres.
function setArSize(size) {
  arSize = Math.min(AR_MAX_SIZE, Math.max(AR_MIN_SIZE, size));
  $('arSizeLabel').textContent = arSize < 0.995 ? `${Math.round(arSize * 100)} cm` : `${arSize.toFixed(1)} m`;
  if (state.xr && state.xr.ar) state.xr.resize = true;
}

// Augmented reality on a phone: the camera picture shows the room, the knot
// floats in it, and a world is the room seen through a colour. The phone is
// the head: moving it through the knot changes the world.
async function toggleAR() {
  if (state.xr) {
    state.xr.session.end();
    return;
  }
  const overlay = $('arOverlay');
  try {
    if (!arRenderer) arRenderer = new Renderer(gl, ['AR_TINT']);
    arRenderer.setScene(state.scene);
    // The overlay (the name of the world and a few buttons) is shown on top
    // of the camera picture where the browser allows that.
    overlay.style.display = 'block';
    const session = await navigator.xr.requestSession('immersive-ar', {
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: overlay },
    });
    await gl.makeXRCompatible();
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl), depthNear: AR_NEAR, depthFar: AR_FAR });
    // "local": level, with its origin near where the phone is now.
    const refSpace = await session.requestReferenceSpace('local');
    state.xr = {
      session, refSpace, ar: true,
      place: true, // put the knot in front of the phone in the next frame
      resize: false, // its size has changed
      middle: null, ahead: null, toRoom: null, toModel: null, // where the knot is, see ar.js
      lastTap: -Infinity,
    };
    $('ar').textContent = 'Leave AR';
    $('arHint').style.display = '';
    setArSize(arSize);
    session.addEventListener('end', xrEnded);
    // Tapping the screen twice puts the knot in front of the phone again.
    // The two fingers of a pinch are not a double tap.
    session.addEventListener('select', () => {
      const xr = state.xr;
      if (!xr) return;
      const now = performance.now();
      if (pinch.active || now - pinch.ended < PINCH_QUIET_MS) {
        xr.lastTap = -Infinity;
      } else if (now - xr.lastTap < DOUBLE_TAP_MS) {
        xr.place = true;
        xr.lastTap = -Infinity;
      } else {
        xr.lastTap = now;
      }
    });
    session.requestAnimationFrame(arFrame);
  } catch (e) {
    overlay.style.display = 'none';
    setNotice(`Could not start AR: ${e.message || e}`);
  }
}

// Two fingers on the screen in augmented reality: moving them apart makes the
// knot larger, moving them together makes it smaller.
const PINCH_QUIET_MS = 600;
const pinch = { active: false, ended: -Infinity, startDistance: 1, startSize: 1 };

function initPinch() {
  const overlay = $('arOverlay');
  const spread = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX,
    e.touches[0].clientY - e.touches[1].clientY);
  overlay.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pinch.active = true;
      pinch.startDistance = Math.max(10, spread(e));
      pinch.startSize = arSize;
    }
  }, { passive: true });
  overlay.addEventListener('touchmove', (e) => {
    if (!pinch.active || e.touches.length !== 2) return;
    e.preventDefault();
    setArSize((pinch.startSize * spread(e)) / pinch.startDistance);
  }, { passive: false });
  const end = (e) => {
    if (pinch.active && e.touches.length < 2) {
      pinch.active = false;
      pinch.ended = performance.now();
    }
  };
  overlay.addEventListener('touchend', end);
  overlay.addEventListener('touchcancel', end);
}

function initXR() {
  initPinch();
  $('arSmaller').addEventListener('click', () => setArSize(arSize / AR_SIZE_STEP));
  $('arLarger').addEventListener('click', () => setArSize(arSize * AR_SIZE_STEP));
  setArSize(arSize);
  $('vr').addEventListener('click', toggleVR);
  $('ar').addEventListener('click', toggleAR);
  xrSupported('immersive-vr').then((ok) => { $('vr').hidden = !ok; });
  xrSupported('immersive-ar').then((ok) => { $('ar').hidden = !ok; });

  // Buttons on top of the camera picture. A tap on them is not a tap on the scene.
  $('arBar').addEventListener('beforexrselect', (e) => e.preventDefault());
  $('arPlace').addEventListener('click', () => {
    if (state.xr && state.xr.ar) state.xr.place = true;
  });
  $('arNext').addEventListener('click', () => {
    loadKnotOrFallBack((state.knotIndex + 1) % KNOTS.length, state.index);
  });
  $('arLeave').addEventListener('click', () => {
    if (state.xr) state.xr.session.end();
  });
}

function arFrame(time, xrFrameData) {
  const xr = state.xr;
  if (!xr) return;
  xr.session.requestAnimationFrame(arFrame);
  const pose = xrFrameData.getViewerPose(xr.refSpace);
  if (!pose) return; // the phone does not know yet where it is
  const layer = xr.session.renderState.baseLayer;
  const hp = pose.transform.position;
  const inRoom = [hp.x, hp.y, hp.z];
  if (xr.place) {
    // Put the knot in front of the phone. The visit starts here, in the first world.
    xr.ahead = levelDirection(pose.transform.matrix);
    const placed = placeKnot(inRoom, xr.ahead, KNOT_CENTER, knotRadius(state.scene.fine, KNOT_CENTER),
      arSize, Math.max(0.6, 1.5 * arSize));
    xr.middle = placed.middle;
    xr.toRoom = placed.toRoom;
    xr.toModel = placed.toModel;
    xr.place = false;
    xr.resize = false;
    state.pos = m4.transformPoint(xr.toModel, inRoom);
    state.world = 0;
    state.visited = new Set([0]);
    updateHud();
  } else {
    if (xr.resize) {
      // The knot grows or shrinks about its centre. Seen from the knot, the
      // phone moves straight towards the centre or away from it, and may
      // pass through the cut surface on the way; moveTo below sees to that.
      const placed = knotAt(xr.middle, xr.ahead, KNOT_CENTER, knotRadius(state.scene.fine, KNOT_CENTER), arSize);
      xr.toRoom = placed.toRoom;
      xr.toModel = placed.toModel;
      xr.resize = false;
    }
    const before = state.world;
    moveTo(m4.transformPoint(xr.toModel, inRoom));
    if (state.world !== before) $('arHint').style.display = 'none';
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  gl.depthMask(true);
  gl.clearColor(0, 0, 0, 0); // nothing drawn: the camera picture shows
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  for (const view of pose.views) {
    const vp = layer.getViewport(view);
    const ep = view.transform.position;
    const eye = m4.transformPoint(xr.toModel, [ep.x, ep.y, ep.z]);
    arRenderer.draw({
      viewport: [vp.x, vp.y, vp.width, vp.height],
      view: m4.multiply(view.transform.inverse.matrix, xr.toRoom),
      proj: view.projectionMatrix,
      eye,
      eyeWorld: worldAfterMove(state.scene, state.world, state.pos, eye),
      showCut: state.showCut,
    });
  }
}

function xrFrame(time, xrFrameData) {
  const xr = state.xr;
  if (!xr) return;
  xr.session.requestAnimationFrame(xrFrame);
  const pose = xrFrameData.getViewerPose(xr.refSpace);
  if (!pose) return;
  const layer = xr.session.renderState.baseLayer;
  const hp = pose.transform.position;
  const head = [hp.x + XR_ORIGIN[0], hp.y + XR_ORIGIN[1], hp.z + XR_ORIGIN[2]];
  if (!xr.started) {
    // First frame: this is where the visit starts, in the first world.
    state.pos = head;
    state.world = 0;
    state.visited = new Set([0]);
    xr.started = true;
    updateHud();
  } else {
    moveTo(head);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  gl.depthMask(true);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const shift = m4.translation([-XR_ORIGIN[0], -XR_ORIGIN[1], -XR_ORIGIN[2]]);
  for (const view of pose.views) {
    const vp = layer.getViewport(view);
    const ep = view.transform.position;
    const eye = [ep.x + XR_ORIGIN[0], ep.y + XR_ORIGIN[1], ep.z + XR_ORIGIN[2]];
    renderer.draw({
      viewport: [vp.x, vp.y, vp.width, vp.height],
      view: m4.multiply(view.transform.inverse.matrix, shift),
      proj: view.projectionMatrix,
      eye,
      eyeWorld: worldAfterMove(state.scene, state.world, head, eye),
      showCut: state.showCut,
    });
  }
}

// ---------------------------------------------------------------- start

initPanel();
initInput();
loadKnotOrFallBack(state.knotIndex, state.index);
initXR();
if (state.paused) {
  drawDesktop();
} else {
  requestAnimationFrame((now) => {
    lastTime = now;
    frame(now);
  });
}

// Hooks for testing from the browser console or an automated browser.
window.kp = {
  state,
  KNOTS,
  gpuName,
  resolution,
  load(id, index = 2, apexMode = state.apexMode) {
    return loadScene(KNOTS.findIndex((k) => k.id === id), index, apexMode);
  },
  setPose(pos, yaw = 0, pitch = 0, world = state.world) {
    state.pos = pos.slice();
    state.yaw = yaw;
    state.pitch = pitch;
    setWorld(world);
  },
  // Walks in a straight line in small steps, like a person would.
  walkTo(pos, steps = 20) {
    const from = state.pos.slice();
    const worlds = [state.world];
    for (let i = 1; i <= steps; i++) {
      moveTo(v3.lerp(from, pos, i / steps));
      if (worlds[worlds.length - 1] !== state.world) worlds.push(state.world);
    }
    return worlds;
  },
  // debug: draw the world number of every pixel instead of the picture.
  render(debug = false) {
    drawDesktop(debug);
    return { width: canvas.width, height: canvas.height, world: state.world };
  },
  // Renders the world index of every pixel on the GPU and compares a grid of
  // pixels with the same computation done in JavaScript.
  compareGpuCpu(grid = 48) {
    const camera = drawDesktop(true);
    const [, , w, h] = camera.viewport;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const inv = m4.invert(m4.multiply(camera.proj, camera.view));
    const scene = state.scene;
    let samples = 0, worldMismatch = 0, hitMismatch = 0, maxHits = 0;
    const seen = new Set();
    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const px = Math.floor(((gx + 0.5) * w) / grid);
        const py = Math.floor(((gy + 0.5) * h) / grid);
        const ndc = [((px + 0.5) / w) * 2 - 1, ((py + 0.5) / h) * 2 - 1, 1];
        const d = v3.normalize(v3.sub(m4.transformPoint(inv, ndc), camera.eye));
        const hits = scene.cone.cross(camera.eye, d);
        const cpuWorld = applyHits(scene, camera.eyeWorld, hits);
        const o = (py * w + px) * 4;
        const gpuWorld = pixels[o] + 256 * pixels[o + 1];
        samples++;
        seen.add(gpuWorld);
        maxHits = Math.max(maxHits, pixels[o + 2]);
        if (gpuWorld !== cpuWorld) worldMismatch++;
        if (pixels[o + 2] !== hits.length) hitMismatch++;
      }
    }
    drawDesktop();
    return { width: w, height: h, samples, worldMismatch, hitMismatch, maxHits, worldsSeen: seen.size };
  },
};
