// WebGL2 renderer: one full-screen pass for the worlds, then the knot itself
// as an ordinary mesh, depth-tested against what the first pass found.

import { m4 } from './math.js';
import { FULLSCREEN_VS, sceneFragmentShader, TUBE_VS, TUBE_FS } from './shaders.js';
import { buildTube, KNOT_CENTER } from './knots.js';
import { worldTexture, WORLD_TEXELS } from './worlds.js';
import { TILES_X, TILES_Y, NUM_TILES, setView, chunkTiles, landmarkTiles } from './tiles.js';

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed:\n${log}`);
  }
  return shader;
}

function link(gl, vsSource, fsSource, uniformNames) {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vsSource));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fsSource));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Program link failed:\n${gl.getProgramInfoLog(program)}`);
  }
  const uniforms = {};
  for (const name of uniformNames) uniforms[name] = gl.getUniformLocation(program, name);
  return { program, uniforms };
}

function dataTexture(gl, internalFormat, width, height, format, type, data) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

// Up to this many worlds, it is worked out in every frame for every world in
// which screen tiles its landmarks can show; beyond it, only for the eye's world.
const MAX_TILED_WORLDS = 64;

export class Renderer {
  // defines: shader variants used only for measuring, see shaders.js.
  constructor(gl, defines = []) {
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.counting = defines.includes('COUNT_WORK');
    this.tinting = defines.includes('AR_TINT'); // augmented reality: no scenery
    this.sceneProgram = link(gl, FULLSCREEN_VS, sceneFragmentShader(defines), [
      'uVerts', 'uTrans', 'uWorld', 'uTiles', 'uWorldTiles', 'uTilesForAll', 'uChunkSphere', 'uChunkSize',
      'uCutClear', 'uApex', 'uEye', 'uEyeWorld', 'uInvViewProj', 'uViewProj', 'uViewport',
      'uCenter', 'uPixelAngle', 'uShowCut', 'uDebug', 'uCounter', 'uTint',
    ]);
    this.tubeProgram = link(gl, TUBE_VS, TUBE_FS, ['uViewProj', 'uEye']);
    this.emptyVao = gl.createVertexArray();
    this.tubeVao = gl.createVertexArray();
    this.tubeBuffers = { pos: gl.createBuffer(), normal: gl.createBuffer(), index: gl.createBuffer() };
    this.tubeIndexCount = 0;
    this.textures = { verts: null, trans: null, world: null, tiles: null, worldTiles: null };
    // Per screen tile, four words: two of bits for the chunks of the cut
    // surface, one for the landmarks and shadows of the eye's world, one unused.
    this.tileData = new Uint32Array(NUM_TILES * 4);
    this.scene = null;
  }

  setScene(scene) {
    const gl = this.gl;
    for (const key of Object.keys(this.textures)) {
      if (this.textures[key]) gl.deleteTexture(this.textures[key]);
    }
    const cut = scene.cone.packForShader();
    const worlds = worldTexture(scene.numWorlds, KNOT_CENTER);
    this.textures.verts = dataTexture(gl, gl.RGBA32F, cut.numTexels, 1, gl.RGBA, gl.FLOAT, cut.verts);
    this.textures.trans = dataTexture(gl, gl.R32F, scene.ncols, scene.numWorlds, gl.RED, gl.FLOAT,
      new Float32Array(scene.table));
    this.textures.world = dataTexture(gl, gl.RGBA32F, WORLD_TEXELS, scene.numWorlds, gl.RGBA, gl.FLOAT,
      worlds.data);
    this.cut = cut;
    this.worldData = worlds.data;
    this.tilesForAll = scene.numWorlds <= MAX_TILED_WORLDS;
    this.worldTileRows = this.tilesForAll ? scene.numWorlds : 1;
    this.worldTileData = new Uint16Array(this.worldTileRows * NUM_TILES);
    this.textures.tiles = dataTexture(gl, gl.RGBA32UI, TILES_X, TILES_Y, gl.RGBA_INTEGER, gl.UNSIGNED_INT,
      this.tileData);
    this.textures.worldTiles = dataTexture(gl, gl.R16UI, NUM_TILES, this.worldTileRows, gl.RED_INTEGER,
      gl.UNSIGNED_SHORT, this.worldTileData);

    // Values that stay the same until the next knot is loaded.
    const sp = this.sceneProgram;
    gl.useProgram(sp.program);
    gl.uniform4fv(sp.uniforms.uChunkSphere, cut.chunkSpheres);
    gl.uniform1i(sp.uniforms.uChunkSize, cut.chunkSize);
    // Landmarks stand around the vertical axis through the knot's centre. If
    // the sphere around the cut surface stays nearer to that axis than any
    // landmark, a ray cannot meet a landmark while it is between two passes
    // through the cut surface.
    const reach = Math.hypot(cut.bound[0] - KNOT_CENTER[0], cut.bound[2] - KNOT_CENTER[2]) + cut.bound[3];
    gl.uniform1i(sp.uniforms.uCutClear, reach < worlds.clearance ? 1 : 0);
    gl.uniform3fv(sp.uniforms.uApex, scene.apex);
    gl.uniform3fv(sp.uniforms.uCenter, KNOT_CENTER);

    const tube = buildTube(scene.fine);
    gl.bindVertexArray(this.tubeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tubeBuffers.pos);
    gl.bufferData(gl.ARRAY_BUFFER, tube.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tubeBuffers.normal);
    gl.bufferData(gl.ARRAY_BUFFER, tube.normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.tubeBuffers.index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tube.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.tubeIndexCount = tube.indices.length;
    this.scene = scene;
  }

  // Works out what can show in which screen tile of this view (see tiles.js).
  fillTiles(viewProj, viewport, eye, eyeWorld) {
    const tiles = this.tileData;
    const worldTiles = this.worldTileData;
    setView(viewProj, viewport);
    tiles.fill(0);
    chunkTiles(this.cut, this.scene.apex, tiles, 4);
    if (this.tinting) return; // no landmarks to look for
    worldTiles.fill(0);
    let eyeRow = 0;
    if (this.tilesForAll) {
      for (let w = 0; w < this.worldTileRows; w++) landmarkTiles(this.worldData, w, eye, worldTiles, w * NUM_TILES, 1);
      eyeRow = eyeWorld * NUM_TILES;
    } else {
      landmarkTiles(this.worldData, eyeWorld, eye, worldTiles, 0, 1);
    }
    for (let t = 0; t < NUM_TILES; t++) tiles[4 * t + 2] = worldTiles[eyeRow + t];
  }

  // Draws one view into the currently bound framebuffer.
  //   viewport: [x, y, width, height] in pixels
  //   view, proj: 4x4 matrices; eye: position of the eye; eyeWorld: its world
  //   counter: with the COUNT_WORK variant, which count to draw
  //   tint: with the AR_TINT variant, how strongly a world colours the camera picture
  draw({ viewport, view, proj, eye, eyeWorld, showCut = false, debug = false, counter = 0, tint = 0.45 }) {
    const gl = this.gl;
    const scene = this.scene;
    if (!scene) return;
    const viewProj = m4.multiply(proj, view);
    const invViewProj = m4.invert(viewProj);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);

    // Worlds.
    const sp = this.sceneProgram;
    gl.useProgram(sp.program);
    gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.verts);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.trans);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.world);
    this.fillTiles(viewProj, viewport, eye, eyeWorld);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.tiles);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILES_X, TILES_Y, gl.RGBA_INTEGER, gl.UNSIGNED_INT, this.tileData);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.worldTiles);
    if (this.tilesForAll && !this.tinting) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NUM_TILES, this.worldTileRows, gl.RED_INTEGER, gl.UNSIGNED_SHORT,
        this.worldTileData);
    }
    gl.uniform1i(sp.uniforms.uVerts, 0);
    gl.uniform1i(sp.uniforms.uTrans, 1);
    gl.uniform1i(sp.uniforms.uWorld, 2);
    gl.uniform1i(sp.uniforms.uTiles, 3);
    gl.uniform1i(sp.uniforms.uWorldTiles, 4);
    gl.uniform1i(sp.uniforms.uTilesForAll, this.tilesForAll ? 1 : 0);
    gl.uniform3fv(sp.uniforms.uEye, eye);
    gl.uniform1i(sp.uniforms.uEyeWorld, eyeWorld);
    gl.uniformMatrix4fv(sp.uniforms.uInvViewProj, false, invViewProj);
    gl.uniformMatrix4fv(sp.uniforms.uViewProj, false, viewProj);
    gl.uniform4f(sp.uniforms.uViewport, viewport[0], viewport[1], viewport[2], viewport[3]);
    // proj[5] = 1 / tan(fovy / 2): one pixel spans about 2 / (proj[5] * height) radians.
    gl.uniform1f(sp.uniforms.uPixelAngle, 2 / (proj[5] * viewport[3]));
    gl.uniform1i(sp.uniforms.uShowCut, showCut ? 1 : 0);
    gl.uniform1i(sp.uniforms.uDebug, debug ? 1 : 0);
    if (this.counting) gl.uniform1i(sp.uniforms.uCounter, counter);
    if (this.tinting) gl.uniform1f(sp.uniforms.uTint, tint);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.ALWAYS);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (debug || this.counting) return;

    // The knot. It is the same curve in every world, so it is never hidden
    // by a change of world, only by scenery in front of it.
    const tp = this.tubeProgram;
    gl.useProgram(tp.program);
    gl.bindVertexArray(this.tubeVao);
    gl.uniformMatrix4fv(tp.uniforms.uViewProj, false, viewProj);
    gl.uniform3fv(tp.uniforms.uEye, eye);
    gl.depthFunc(gl.LESS);
    gl.drawElements(gl.TRIANGLES, this.tubeIndexCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }
}
