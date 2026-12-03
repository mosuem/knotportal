# KnotPortal for the browser

Try it: <https://mosuem.github.io/knotportal/>

A re-implementation of [KnotPortal](https://imaginary.org/program/knotportal)
(Moritz L. Sümmermann, *Knotted Portals in Virtual Reality*,
[arXiv:2001.02927](https://arxiv.org/abs/2001.02927)). The original Unity
project is still in the history of this repository, see
[3b511ac](https://github.com/mosuem/knotportal/tree/3b511ac41459d50952c2c945f9fa946b94990a77).

The site is served from the `gh-pages` branch, which holds the same files as
`master`.

A knot hangs in the room. It is a portal: through each of its openings you see
another world, and you can walk through. Going around a strand of the knot
twice brings you back to the world you started in.

This version runs in a web browser (WebGL 2). It has no dependencies and no
build step.

## Run it

```
python3 serve.py 8000
```

Then open <http://localhost:8000/>. Any static web server works; the files
only have to be served over HTTP because the code uses JavaScript modules.

The logic tests are at <http://localhost:8000/test.html>.

Address options: `?knot=unknot|twisted|trefoil|figure8|solomon|hopf|t34`,
`&n=2..6` (times around), `&cut=inside|behind`, `&scale=0.5` (fix the
resolution at half; without it the resolution adapts to the frame rate).

The panel shows the frame rate and the resolution in use. If it says that the
browser is drawing without a graphics card, switch on hardware acceleration in
the browser's settings; software drawing is many times slower.

## Controls

| Input | Action |
|---|---|
| Click, then move the mouse | Look around |
| `W` `A` `S` `D` | Move |
| `Space` / `Shift` | Up / down |
| `Q` / `E` | Turn |
| `T` / `R` | Next / previous knot |
| `N` | Times around: 2, 3, … |
| `1` to `9` | Jump to that world |
| `B` | Back to the start |
| `C` | Show the cut surface |
| `P` | Switch world changes off or on |
| `H` | Hide the panel |

The panel shows the current world, a button per world, and a map: one dot per
world, one line for every face of the cut surface, joining the two worlds that
face connects.

With a VR headset and a browser that supports WebXR, an "Enter VR" button
appears. See "Not done" below.

## On a phone, in the room

On an Android phone with Chrome, an "Enter AR" button appears. The camera
picture shows the room, and the knot floats in it, about 60 cm across. A world
is the room seen through a colour, and the first world is the room as it is.
The phone is the head: move it through the knot to change the world, then look
back through the knot.

- Two fingers on the screen change the size of the knot: apart makes it
  larger, together smaller. The `-` and `+` buttons do the same in steps. It
  can be 20 cm to 3 m across. `&arsize=1` in the address starts at 1 m.
- "Place here", or tapping the screen twice, puts the knot in front of the
  phone again and starts over in the first world.
- "Next knot" switches to the next knot. Times around and the tip of the cut
  surface are taken from the panel, so set them before entering.

This needs WebXR with AR, which Safari on the iPhone does not offer. So far it
only ran against a simulated phone, see "Not done" below.

## What is the same as the original

- The knots, their sizes and their position: unknot, twisted unknot, trefoil
  and figure-eight knot use the curves from `Knot.cs`.
- The idea of the cut surface: the cone over the knot from a point, with one
  group element per face.
- Worlds are colour-coded; the first is an ice world, the second a forest world.
- Walking and looking with keyboard and mouse; `T`/`R`, `P` and the number keys.
- The original's "Unknot3" (three worlds around an unknot) is the unknot with
  "times around" set to 3.

## What is different

- **Platform.** Browser instead of Unity and Windows Mixed Reality.
- **The world is decided per pixel and per depth.** The original renders one
  full picture per world and then chooses one world for each region of the
  screen. Here each eye ray is followed through the cut surface, so objects
  between the viewer and the knot, or near the cut surface, are drawn in the
  right world. The cost does not depend on the number of worlds.
- **Nothing is entered by hand.** The original needs a multiplication table
  and a hand-made list assigning group elements to the faces of the cone. Here
  the crossings, the faces, the relations and the table of worlds are computed
  from the curve.
- **More knots and rules.** Solomon's seal and the Hopf link from the paper
  (the original software does not include them), the (3,4) torus knot, and
  "times around" from 2 to 6 wherever the number of worlds is finite.
- **The tip of the cut surface** can be in the middle of the knot (default) or
  behind it (as in the original). Both give the same worlds, joined in the
  same way. What changes is where the world number in the panel changes; see
  below. For the figure-eight knot the two choices also number the worlds
  differently, so their colours differ.
- **Worlds are drawn by formula**, not from modelled scenes: a patterned ground,
  a sky, and a few pillars or boulders that differ from world to world. The
  original's terrain, water and forest scenes are not reproduced.
- Changing world is not a teleport. All worlds share the same coordinates, and
  only a world number changes.

## How it works

**Cut surface.** Take a point (the tip) and join it to every point of the knot.
This gives a cone. Space minus the cone is simply connected, so a path through
space is described, for our purpose, by the faces of the cone it passes through.

**Faces.** Seen from the tip, the knot has crossings. At a crossing the sheet
over the farther strand passes through the nearer strand, so the sheet over the
nearer strand is cut there. The pieces between cuts are the faces (`cone.js`).

**Relations.** Each face gets a generator. Passing through a face in the
direction of its normal multiplies by the generator, the other way by its
inverse. At each crossing, let `a` and `b` be the faces of the nearer strand
before and after the cut and `c` the face of the farther strand. A small loop
around the line from the tip to the crossing passes through `b`, `c`, `a`, `c`
and must not change the world. Depending on how the two strands are turned this
gives `b c a⁻¹ c⁻¹ = 1` or `b c⁻¹ a⁻¹ c = 1`. Adding `xⁿ = 1` for every
generator says that going `n` times around a strand leads back.

**Worlds.** The worlds are the elements of the group with these generators and
relations. Coset enumeration (`group.js`) either finds all of them and the
table "world × face → world", or gives up when there are more than 4096. Then
the group is too large or infinite and the knot cannot be shown with that rule.

**Drawing.** For each pixel the shader finds where the eye ray passes through
the cone, sorts these points, and so cuts the ray into pieces, each in one
world. It tests each piece against the scenery of its world; the first hit
gives the colour (`shaders.js`). The knot itself is drawn as a tube afterwards.

**Keeping it fast.** All of this runs in one fragment shader, once per pixel,
so the work per pixel has to be small:

- The picture is divided into 32 x 24 tiles. Once per frame, JavaScript works
  out for every tile which parts of the scene can show in it at all: which
  pieces of the cut surface, and for every world which landmarks and which
  shadows (`tiles.js`). A pixel looks up its tile and examines only those. For
  most pixels that is nothing. This also works for the landmarks of worlds
  seen through the knot, as all worlds lie along the same straight eye rays.
- The curve is stored in chunks of 2 to 4 segments, each with a sphere around
  it. A chunk is skipped when its sphere shows that the ray cannot meet the
  surface over it. Of up to 62 chunks, 3 to 5 are in the tile of a pixel that
  looks at the knot, and 2 to 4 of those are examined.
- The sun and landmarks of every world are worked out once in JavaScript
  (`worlds.js`) and read from a texture.
- If frames still come slowly, the resolution goes down in steps, to 41% at
  the lowest, and comes back up when there is time to spare (`resolution.js`).

**Measuring.** `bench.html` measures where the time of a frame goes. A profile
of the JavaScript says little here, as it takes well under 1 ms per frame and
the rest is the shader. So the page times the shader with parts switched off one
after another (shadows, landmarks, ground pattern, cut surface), and counts the
steps the shader takes per pixel. The counts do not depend on the machine. The
result is shown as text, to copy and compare.

**Watertight test.** One number per vertex of the curve says on which side of
the line from the tip to that vertex the ray passes. Neighbouring triangles of
the cone share this number, so a ray near their common edge hits exactly one of
them. The shader and the JavaScript code use the same test.

**Walking.** Each frame, the straight step from the old head position to the
new one is tested against the cone in the same way, and the world number is
updated. The picture does not change at that moment.

**Which world am I in?** The worlds and the way they are joined do not depend
on the cut surface, but the world *number* does: it changes when the head
passes through the cut. With
the tip inside the knot the cut stays within the knot (for the unknot it is the
flat disc), so the number changes while you step through. With the tip behind
the knot, as in the original, the cut forms a pocket behind the knot and the
number changes only when you leave the pocket. Numbers and colours of worlds
are relative to the cut and to the starting position.

## Tests

`test.html` runs 275 checks in the browser:

- coset enumeration on groups of known order;
- the number of worlds for every knot and rule against known values
  (trefoil 6, 24, 96, 600; figure-eight 10; Solomon's seal 10 and 360;
  Hopf link 4, 9, 16; (3,4) torus knot 48), for both positions of the tip;
- the intersection routine against a plain per-triangle reference;
- large random loops that the knot does not pass through never change the world;
- loops around the lines where two sheets of the cone meet never change it;
- a loop around a strand has order exactly `n`;
- cases that must be reported as having too many worlds;
- the data handed to the shader is complete;
- looking only at what the tile of a pixel allows, and skipping chunks, loses
  nothing: no place where a ray meets the cut surface, no landmark, no shadow
  (the shader's steps, repeated in JavaScript for made-up views);
- the resolution control on made-up machines: fast, medium, very slow, a
  display capped at 30 frames per second, a 120 Hz display;
- in AR, the knot is put in front of the phone, upright, facing it, at the
  size asked for, and it grows and shrinks about its centre.

In the page itself, `kp.compareGpuCpu()` (browser console) renders the world
number of every pixel on the GPU and compares a grid of pixels with the same
computation in JavaScript.

## Not done

- VR is untested. The WebXR code path is written (room-scale, one world per
  eye) but has not been run on a headset.
- AR is untested on a real phone. It ran against a simulated phone, where the
  colour of every sampled pixel and every change of world matched the
  JavaScript reference.
- In AR, things in the room do not hide the knot, as the phone does not tell
  how far away they are. For the same reason a thing between the phone and the
  knot gets the colour of what lies behind the knot.
- In AR, a world can only lay its colour over the camera picture. A true colour
  filter would need the camera picture itself.
- Speed on real graphics hardware is unmeasured. Development used a software
  renderer only. There, at 1280 x 720, a frame of the trefoil takes about 32 ms
  seen from in front and about 61 ms from inside the knot. `bench.html` gives
  the numbers for any other machine.
- No modelled worlds, no sound, no in-VR panel, no controller movement.
- Edges between worlds are not anti-aliased. `&scale=2` helps at a cost.
- A ray can pass through the cut surface at most 16 times. The largest count
  seen in the tests was 6.
- Knots whose group is infinite cannot be shown.

## Files

| File | Contents |
|---|---|
| `index.html`, `src/main.js` | Page, input, panel, WebXR sessions (VR and AR) |
| `src/knots.js` | Curves, sampling, tube mesh, tip of the cut surface |
| `src/cone.js` | Crossings, faces, relations, intersection with the cut surface |
| `src/group.js` | Coset enumeration |
| `src/scene.js` | Puts curve, cone and group together |
| `src/shaders.js`, `src/renderer.js` | Drawing |
| `src/tiles.js` | What can show in which part of the screen |
| `src/ar.js` | Where the knot stands in the room in AR |
| `src/worlds.js` | World colours and names; sun and landmarks of each world |
| `src/resolution.js` | Adapts the resolution to the frame rate |
| `src/math.js` | Vectors and matrices |
| `test.html`, `src/tests.js` | Tests |
| `bench.html`, `src/bench.js` | Measures where the time of a frame goes |
| `serve.py` | Local web server |
