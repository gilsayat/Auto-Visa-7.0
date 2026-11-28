import test from 'node:test';
import assert from 'node:assert/strict';
import { refinePortraitMatte } from './hairMattingRefiner';

test('refinePortraitMatte removes faint background haze and locks solid foreground', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (x < 8) {
        // Background with stray alpha=6 haze
        rgba[idx] = 180;
        rgba[idx + 1] = 200;
        rgba[idx + 2] = 220;
        rgba[idx + 3] = 6;
      } else {
        // Solid dark hair with alpha=250
        rgba[idx] = 40;
        rgba[idx + 1] = 30;
        rgba[idx + 2] = 25;
        rgba[idx + 3] = 250;
      }
    }
  }

  refinePortraitMatte(rgba, w, h);

  // Far background pixel should be strictly 0 alpha (no haze)
  assert.equal(rgba[(8 * w + 1) * 4 + 3], 0);
  // Deep foreground hair pixel should be strictly 255 alpha (solid)
  assert.equal(rgba[(8 * w + 14) * 4 + 3], 255);
});

test('refinePortraitMatte removes blue wall color spill from semi-transparent hair boundary', () => {
  const w = 24;
  const h = 24;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Pure brown hair = (50, 35, 25), Blue studio wall = (30, 120, 240)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (x < 10) {
        // Pure blue background
        rgba[idx] = 30;
        rgba[idx + 1] = 120;
        rgba[idx + 2] = 240;
        rgba[idx + 3] = 0;
      } else if (x === 10 || x === 11) {
        // Semi-transparent hair edge pixel mixed 50/50 with blue wall -> heavy blue halo
        rgba[idx] = 40;
        rgba[idx + 1] = 78;
        rgba[idx + 2] = 133;
        rgba[idx + 3] = 128;
      } else {
        // Pure confident brown hair interior
        rgba[idx] = 50;
        rgba[idx + 1] = 35;
        rgba[idx + 2] = 25;
        rgba[idx + 3] = 255;
      }
    }
  }

  const origCopy = new Uint8ClampedArray(rgba);
  refinePortraitMatte(rgba, w, h, origCopy);

  // Check boundary hair pixel at (11, 12): blue channel should drop significantly toward true hair (25)
  const edgeIdx = (12 * w + 11) * 4;
  const edgeBlue = rgba[edgeIdx + 2];
  const edgeAlpha = rgba[edgeIdx + 3];

  assert.ok(edgeAlpha > 30 && edgeAlpha < 245, `Expected soft edge alpha, got ${edgeAlpha}`);
  assert.ok(
    edgeBlue < 90,
    `Expected blue background halo (133) to be suppressed toward hair (25), got ${edgeBlue}`
  );
});

test('refinePortraitMatte safely handles tiny buffers without throwing', () => {
  const tiny = new Uint8ClampedArray(2 * 2 * 4);
  const out = refinePortraitMatte(tiny, 2, 2);
  assert.equal(out.length, 16);
});
