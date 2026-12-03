// Picks the resolution of the picture from measured frame times.
//
// The picture is computed pixel by pixel, so the cost of a frame is roughly
// proportional to the number of pixels. When frames come clearly slower than
// the display could show them, the resolution goes down a step. After a while
// of smooth running it tries one step up again; each time that fails, it
// waits longer before the next try.
//
// Frame times only show that a frame was too slow, not how much time was to
// spare, which is why going up again has to be tried out.

const STEP = 0.8; // each level has 0.8 times the width and height of the one before
const MAX_LEVEL = 4; // 0.8^4 = 41% of the full width: about a sixth of the pixels
const WINDOW_MS = 500; // frame times are averaged over this long
const PAUSE_MS = 1000; // a longer gap is a pause (a hidden tab), not a slow frame
const SLOW_MS = 20; // "slow" is below 50 frames per second ...
const SLOW_RATIO = 1.3; // ... and clearly below what the display shows
const FIRST_RETRY_MS = 5000;
const LONGEST_RETRY_MS = 30000;

export class ResolutionController {
  // auto: false only measures and never changes the level.
  constructor({ auto = true } = {}) {
    this.auto = auto;
    this.level = 0;
    this.averageMs = 0; // latest average frame time, 0 before the first measurement
    this.displayMs = 1000 / 60; // frame time the display seems to allow
    this.sum = 0;
    this.frames = 0;
    this.skip = 1; // measurements to ignore after a change
    this.sinceChange = 0;
    this.retryMs = FIRST_RETRY_MS;
    this.trying = false; // the last change was a step up, on trial
    this.down = null; // bookkeeping for a run of steps down
  }

  // Width and height relative to full resolution.
  get scale() {
    return STEP ** this.level;
  }

  // Call after something that makes the next frames unrepresentative, such
  // as loading another knot.
  settle() {
    this.skip = 1;
    this.sum = 0;
    this.frames = 0;
  }

  // Call once per frame with the time since the previous frame in
  // milliseconds. Returns true when a new average is available, about twice
  // a second.
  update(frameMs) {
    if (!(frameMs > 0) || frameMs > PAUSE_MS) {
      this.sum = 0;
      this.frames = 0;
      return false;
    }
    this.sum += frameMs;
    this.frames++;
    this.sinceChange += frameMs;
    if (this.sum < WINDOW_MS || this.frames < 2) return false;
    const average = this.sum / this.frames;
    this.sum = 0;
    this.frames = 0;
    this.averageMs = average;
    if (this.skip > 0) {
      this.skip--;
    } else if (this.auto) {
      this.adjust(average);
    }
    return true;
  }

  setLevel(level) {
    this.level = level;
    this.sinceChange = 0;
    this.settle();
  }

  adjust(average) {
    if (average < 0.9 * this.displayMs) this.displayMs = average; // a faster display than assumed
    const slow = average > SLOW_MS && average > SLOW_RATIO * this.displayMs;
    if (!slow) {
      this.down = null;
      if (this.trying) {
        this.trying = false;
        this.retryMs = FIRST_RETRY_MS;
      }
      if (this.level > 0 && this.sinceChange >= this.retryMs) {
        this.trying = true;
        this.setLevel(this.level - 1);
      }
      return;
    }
    if (this.trying) {
      // The step up was too much. Go back, and wait longer before the next try.
      this.trying = false;
      this.retryMs = Math.min(2 * this.retryMs, LONGEST_RETRY_MS);
      this.setLevel(this.level + 1);
      return;
    }
    if (!this.down) {
      this.down = { firstMs: average, level: this.level, steps: 0, checked: false };
    } else if (this.down.steps === 2 && !this.down.checked) {
      this.down.checked = true;
      if (average > 0.9 * this.down.firstMs) {
        // Two steps down, to 41% of the pixels, changed nothing. So it is
        // not the number of pixels that limits the frame rate (the display
        // or the browser may cap it). Accept this rate and go back.
        this.displayMs = average;
        const level = this.down.level;
        this.down = null;
        this.setLevel(level);
        return;
      }
    }
    if (this.level < MAX_LEVEL) {
      this.down.steps++;
      this.setLevel(this.level + 1);
    }
  }
}
