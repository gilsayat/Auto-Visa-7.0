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

test('refinePortraitMatte v2 separates same-luminance colored background and dissolves helmet shell gaps', () => {
  const w = 32;
  const h = 32;
  const orig = new Uint8ClampedArray(w * h * 4);
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Warm brown hair (120, 62, 34) vs cool blue-teal wall (34, 88, 120): almost identical luminance (~76)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const isTrueHair = x >= 16 || (x >= 12 && y % 4 < 2);
      if (isTrueHair) {
        orig[idx] = 120;
        orig[idx + 1] = 62;
        orig[idx + 2] = 34;
      } else {
        orig[idx] = 34;
        orig[idx + 1] = 88;
        orig[idx + 2] = 120;
      }
      orig[idx + 3] = 255;

      rgba[idx] = orig[idx];
      rgba[idx + 1] = orig[idx + 1];
      rgba[idx + 2] = orig[idx + 2];
      // Simulate over-smoothed ISNet "helmet" shell covering x=12..15 uniformly with alpha=160
      rgba[idx + 3] = x < 12 ? 0 : x < 16 ? 160 : 255;
    }
  }

  refinePortraitMatte(rgba, w, h, orig, { edgeLevel: 50 });

  // A wall gap pixel inside the helmet zone (x=13, y=14 where y%4===2 -> pure wall color)
  // should drop dramatically below the initial helmet alpha (160)
  const gapAlpha = rgba[(14 * w + 13) * 4 + 3];
  // A true hair strand pixel at the same column (x=13, y=12 where y%4===0 -> hair color)
  // should stay substantially higher than the gap pixel
  const strandAlpha = rgba[(12 * w + 13) * 4 + 3];

  assert.ok(
    gapAlpha < 100,
    `Expected wall gap inside helmet shell to open toward transparent (<100), got ${gapAlpha}`
  );
  assert.ok(
    strandAlpha > gapAlpha + 45,
    `Expected true hair strand (${strandAlpha}) to separate clearly above wall gap (${gapAlpha})`
  );
});

test('refinePortraitMatte responds smoothly to edgeLevel slider from crisp (10) to soft (90)', () => {
  const w = 24;
  const h = 24;
  const makeFixture = () => {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x < 10) {
          buf[idx] = 235;
          buf[idx + 1] = 235;
          buf[idx + 2] = 235;
          buf[idx + 3] = 0;
        } else if (x < 13) {
          // Mixed faint outer fringe
          buf[idx] = 175;
          buf[idx + 1] = 170;
          buf[idx + 2] = 165;
          buf[idx + 3] = 90;
        } else {
          buf[idx] = 45;
          buf[idx + 1] = 35;
          buf[idx + 2] = 30;
          buf[idx + 3] = 255;
        }
      }
    }
    return buf;
  };

  const crispBuf = makeFixture();
  const softBuf = makeFixture();
  refinePortraitMatte(crispBuf, w, h, new Uint8ClampedArray(crispBuf), { edgeLevel: 10 });
  refinePortraitMatte(softBuf, w, h, new Uint8ClampedArray(softBuf), { edgeLevel: 90 });

  const crispAlpha = crispBuf[(12 * w + 11) * 4 + 3];
  const softAlpha = softBuf[(12 * w + 11) * 4 + 3];
  assert.ok(
    crispAlpha <= softAlpha,
    `Expected crisp setting (${crispAlpha}) to trim faint outer fringe tighter than soft (${softAlpha})`
  );
});

test('prepareHairMatte + applyPreparedHairMatte separates strands and scrubs smoothly in real time', async () => {
  const { prepareHairMatte, applyPreparedHairMatte } = await import('./hairMattingRefiner');
  const w = 32;
  const h = 32;
  const orig = new Uint8ClampedArray(w * h * 4);
  const rawAlpha = new Uint8ClampedArray(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      const isTrueHair = x >= 16 || (x >= 12 && y % 4 < 2);
      orig[o] = isTrueHair ? 120 : 34;
      orig[o + 1] = isTrueHair ? 62 : 88;
      orig[o + 2] = isTrueHair ? 34 : 120;
      orig[o + 3] = 255;
      rawAlpha[i] = x < 12 ? 0 : x < 16 ? 160 : 255;
    }
  }

  const prepared = prepareHairMatte(orig, rawAlpha, w, h);
  assert.ok(prepared.bandCount > 0 && prepared.bandCount < w * h, 'Expected sparse band subset');

  const out = new Uint8ClampedArray(w * h * 4);
  applyPreparedHairMatte(prepared, out, 50, true);

  const gapAlpha50 = out[(14 * w + 13) * 4 + 3];
  const strandAlpha50 = out[(12 * w + 13) * 4 + 3];
  assert.ok(gapAlpha50 < 100, `Expected gap alpha < 100, got ${gapAlpha50}`);
  assert.ok(strandAlpha50 > gapAlpha50 + 45, `Expected strand (${strandAlpha50}) > gap (${gapAlpha50})`);

  // Subsequent incremental scrub (initializeBase = false) should respond smoothly from crisp to soft
  applyPreparedHairMatte(prepared, out, 5, false);
  const gapCrisp = out[(14 * w + 13) * 4 + 3];
  applyPreparedHairMatte(prepared, out, 95, false);
  const gapSoft = out[(14 * w + 13) * 4 + 3];
  assert.ok(gapCrisp <= gapSoft, `Expected crisp (${gapCrisp}) <= soft (${gapSoft})`);

  // Far interior and exterior remain strictly locked
  assert.equal(out[(16 * w + 2) * 4 + 3], 0);
  assert.equal(out[(16 * w + 29) * 4 + 3], 255);
});

test('v3 deep hair-gap matting punches out enclosed background pockets while shielding inner face', async () => {
  const { prepareHairMatte, applyPreparedHairMatte } = await import('./hairMattingRefiner');
  const w = 96;
  const h = 96;
  const orig = new Uint8ClampedArray(w * h * 4);
  const rawAlpha = new Uint8ClampedArray(w * h);

  // Exterior studio wall: bright neutral gray-white (236, 238, 240)
  // Dark curly hair crown around upper half (y=12..46, x=24..72): dark brown (32, 24, 20)
  // Trapped enclosed wall pocket deep inside hair at x=34..40, y=22..28 where ISNet bridged at alpha=250!
  // Protected inner face ellipse centered around eye=(48, 56), chin=78 with bright teeth/glasses highlight (236, 238, 240)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      const inHead = x >= 24 && x <= 72 && y >= 14 && y <= 84;
      const inTrappedPocket = x >= 34 && x <= 40 && y >= 22 && y <= 28;
      const inFaceHighlight = x >= 44 && x <= 52 && y >= 54 && y <= 60;

      if (!inHead) {
        orig[o] = 236;
        orig[o + 1] = 238;
        orig[o + 2] = 240;
        rawAlpha[i] = 0;
      } else if (inTrappedPocket) {
        // Trapped wall pixel bridged solidly by ISNet (alpha=250)
        orig[o] = 232;
        orig[o + 1] = 234;
        orig[o + 2] = 236;
        rawAlpha[i] = 250;
      } else if (inFaceHighlight) {
        // Bright glare on glasses/teeth inside protected face ellipse
        orig[o] = 236;
        orig[o + 1] = 238;
        orig[o + 2] = 240;
        rawAlpha[i] = 255;
      } else if (y < 46) {
        // Solid dark hair crown
        orig[o] = 32;
        orig[o + 1] = 24;
        orig[o + 2] = 20;
        rawAlpha[i] = 255;
      } else {
        // Skin tone
        orig[o] = 205;
        orig[o + 1] = 158;
        orig[o + 2] = 132;
        rawAlpha[i] = 255;
      }
      orig[o + 3] = 255;
    }
  }

  const prepared = prepareHairMatte(orig, rawAlpha, w, h, {
    faceProtection: {
      eyeX: 48,
      eyeY: 56,
      chinY: 78,
      foreheadTopY: 42,
      faceCenterX: 48,
      faceWidth: 32,
      faceFound: true,
    },
  });

  const out = new Uint8ClampedArray(w * h * 4);
  applyPreparedHairMatte(prepared, out, 50, true);

  // Enclosed pocket center (37, 25) should be punched clean (< 55 alpha) despite ISNet alpha=250
  const pocketAlpha = out[(25 * w + 37) * 4 + 3];
  assert.ok(pocketAlpha < 55, `Expected trapped hair pocket to clear (<55), got ${pocketAlpha}`);

  // Surrounding dark hair strand (31, 25) must stay solid opaque (>= 220)
  const hairAlpha = out[(25 * w + 31) * 4 + 3];
  assert.ok(hairAlpha >= 220, `Expected surrounding hair to stay opaque (>=220), got ${hairAlpha}`);

  // Protected inner face highlight (48, 57) must remain strictly 255
  const faceHighlightAlpha = out[(57 * w + 48) * 4 + 3];
  assert.equal(faceHighlightAlpha, 255, 'Protected inner face highlight must stay strictly 255');
});

test('v3 clears outer translucent gray flyaway webs while keeping fine dark strands crisp', async () => {
  const { prepareHairMatte, applyPreparedHairMatte } = await import('./hairMattingRefiner');
  const w = 48;
  const h = 48;
  const orig = new Uint8ClampedArray(w * h * 4);
  const rawAlpha = new Uint8ClampedArray(w * h);

  // Wall (240, 240, 240), dark hair (28, 22, 18)
  // x < 16: pure wall (alpha=0)
  // x=16..21: outer flyaway halo zone where ISNet left translucent gray web (alpha=105)
  //           with 1px fine dark flyaway strands at y=16 and y=32, and wall-colored web between them
  // x >= 22: solid dark hair (alpha=255)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      const isFlyawayStrand = x >= 17 && x <= 21 && (y === 16 || y === 32);
      if (x >= 22) {
        orig[o] = 28;
        orig[o + 1] = 22;
        orig[o + 2] = 18;
        rawAlpha[i] = 255;
      } else if (isFlyawayStrand) {
        // Fine dark strand blended ~70% over wall
        orig[o] = 92;
        orig[o + 1] = 87;
        orig[o + 2] = 85;
        rawAlpha[i] = 150;
      } else if (x >= 16) {
        // Translucent gray web (almost pure wall color with ISNet residual alpha=105)
        orig[o] = 232;
        orig[o + 1] = 232;
        orig[o + 2] = 232;
        rawAlpha[i] = 105;
      } else {
        orig[o] = 240;
        orig[o + 1] = 240;
        orig[o + 2] = 240;
        rawAlpha[i] = 0;
      }
      orig[o + 3] = 255;
    }
  }

  const prepared = prepareHairMatte(orig, rawAlpha, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  applyPreparedHairMatte(prepared, out, 50, true);

  // Gray web pixel (18, 24) should dissolve near 0 (< 20)
  const webAlpha = out[(24 * w + 18) * 4 + 3];
  // Fine dark flyaway strand pixel (19, 16) should stay clearly visible (> 120)
  const strandAlpha = out[(16 * w + 19) * 4 + 3];

  assert.ok(webAlpha < 20, `Expected outer flyaway gray web to clear (<20), got ${webAlpha}`);
  assert.ok(
    strandAlpha > 120,
    `Expected fine dark flyaway strand to stay crisp (>120), got ${strandAlpha}`
  );
});

test('Photoshop Refine Edge brush clears shadowed pockets while preserving multi-toned dark + highlighted hair strands', async () => {
  const {
    prepareHairMatte,
    applyPreparedHairMatte,
    createHairBrushState,
    createHairBrushStrokeSession,
    paintHairBrushDab,
    finalizeHairBrushHistoryEntry,
    applyHairBrushHistoryEntry,
  } = await import('./hairMattingRefiner');

  const w = 56;
  const h = 56;
  const orig = new Uint8ClampedArray(w * h * 4);
  const rawAlpha = new Uint8ClampedArray(w * h);

  // Exterior wall = (232, 234, 238)
  // Hair has TWO distinct tones: deep dark brown (30, 22, 18) AND warm honey highlight strands (135, 92, 54)
  // Shadowed trapped wall pocket deep inside hair at x=30..36, y=24..30: (192, 195, 200) bridged by AI at alpha=255
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      if (x < 12) {
        orig[o] = 232;
        orig[o + 1] = 234;
        orig[o + 2] = 238;
        rawAlpha[i] = 0;
      } else if (x >= 30 && x <= 36 && y >= 24 && y <= 30) {
        orig[o] = 192;
        orig[o + 1] = 195;
        orig[o + 2] = 200;
        rawAlpha[i] = 255;
      } else if (y >= 16 && y <= 38 && (x === 24 || x === 25 || x === 26)) {
        // Warm chestnut/honey hair highlight streak right next to the pocket
        orig[o] = 135;
        orig[o + 1] = 92;
        orig[o + 2] = 54;
        rawAlpha[i] = 255;
      } else {
        orig[o] = 30;
        orig[o + 1] = 22;
        orig[o + 2] = 18;
        rawAlpha[i] = 255;
      }
      orig[o + 3] = 255;
    }
  }

  const prepared = prepareHairMatte(orig, rawAlpha, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  const brushState = createHairBrushState(w, h);
  applyPreparedHairMatte(prepared, out, 50, true, brushState);

  const pocketIdx = 27 * w + 33;
  const darkHairIdx = 27 * w + 21;
  const highlightHairIdx = 27 * w + 25;
  const beforePocketAlpha = out[pocketIdx * 4 + 3];

  // Swipe Refine brush covering pocket, highlight streak, and dark hair simultaneously
  const session = createHairBrushStrokeSession();
  paintHairBrushDab(
    prepared,
    out,
    brushState,
    28,
    27,
    12,
    { mode: 'refine', feather: 40, strength: 100 },
    50,
    session
  );
  paintHairBrushDab(
    prepared,
    out,
    brushState,
    33,
    27,
    12,
    { mode: 'refine', feather: 40, strength: 100 },
    50,
    session
  );

  const cleanedPocketAlpha = out[pocketIdx * 4 + 3];
  const darkHairAlpha = out[darkHairIdx * 4 + 3];
  const highlightHairAlpha = out[highlightHairIdx * 4 + 3];

  assert.ok(
    cleanedPocketAlpha < 50,
    `Expected Refine brush to clear shadowed pocket (<50), got ${cleanedPocketAlpha}`
  );
  assert.ok(
    darkHairAlpha >= 200,
    `Expected Refine brush to keep dark hair solid (>=200), got ${darkHairAlpha}`
  );
  assert.ok(
    highlightHairAlpha >= 180,
    `Expected dual-cluster Refine brush to preserve warm hair highlights (>=180), got ${highlightHairAlpha}`
  );

  // Moving Hair Edge slider preserves Refine brush edits non-destructively
  applyPreparedHairMatte(prepared, out, 80, false, brushState);
  assert.ok(
    out[pocketIdx * 4 + 3] < 65,
    `Expected Hair Edge scrub to preserve Refine brush edit, got ${out[pocketIdx * 4 + 3]}`
  );

  // Bi-directional Undo and Redo restore exact pixel alpha
  const entry = finalizeHairBrushHistoryEntry(brushState, session, w, h);
  assert.ok(entry !== null, 'Expected non-null brush history entry');

  applyHairBrushHistoryEntry(prepared, out, brushState, entry, 'undo', 50);
  assert.equal(out[pocketIdx * 4 + 3], beforePocketAlpha, 'Undo must restore exact pre-brush alpha');

  applyHairBrushHistoryEntry(prepared, out, brushState, entry, 'redo', 50);
  assert.equal(out[pocketIdx * 4 + 3], cleanedPocketAlpha, 'Redo must restore exact post-brush alpha');
});

test('Brush per-stroke max-envelope prevents lumpy over-accumulation and supports Erase, Restore, and Alt un-refine', async () => {
  const {
    prepareHairMatte,
    applyPreparedHairMatte,
    createHairBrushState,
    createHairBrushStrokeSession,
    paintHairBrushDab,
  } = await import('./hairMattingRefiner');

  const w = 40;
  const h = 40;
  const orig = new Uint8ClampedArray(w * h * 4);
  const rawAlpha = new Uint8ClampedArray(w * h);

  // Half transparent background (x < 20), half solid purple foreground object (x >= 20)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      orig[o] = x < 20 ? 240 : 120;
      orig[o + 1] = x < 20 ? 240 : 40;
      orig[o + 2] = x < 20 ? 240 : 160;
      orig[o + 3] = 255;
      rawAlpha[i] = x < 20 ? 0 : 255;
    }
  }

  const prepared = prepareHairMatte(orig, rawAlpha, w, h);
  const out = new Uint8ClampedArray(w * h * 4);
  const brushState = createHairBrushState(w, h);
  applyPreparedHairMatte(prepared, out, 50, true, brushState);

  // Stamp 5 overlapping Erase dabs at 50% strength within ONE stroke session at (30, 20)
  const eraseSession = createHairBrushStrokeSession();
  for (let k = 0; k < 5; k++) {
    paintHairBrushDab(
      prepared,
      out,
      brushState,
      30,
      20,
      6,
      { mode: 'erase', feather: 0, strength: 50 },
      50,
      eraseSession
    );
  }
  const centerIdx = 20 * w + 30;
  const halfErasedAlpha = out[centerIdx * 4 + 3];
  assert.ok(
    halfErasedAlpha >= 110 && halfErasedAlpha <= 145,
    `Expected single 50% stroke envelope to stay near ~50% alpha (110..145), got ${halfErasedAlpha}`
  );

  // Full 100% Erase removes arbitrary colored artifact cleanly to 0
  paintHairBrushDab(
    prepared,
    out,
    brushState,
    30,
    20,
    6,
    { mode: 'erase', feather: 0, strength: 100 },
    50,
    createHairBrushStrokeSession()
  );
  assert.equal(out[centerIdx * 4 + 3], 0, '100% Erase must remove arbitrary non-wall artifacts');

  // Alt-inverted Erase acts as Restore and paints foreground back to 255
  paintHairBrushDab(
    prepared,
    out,
    brushState,
    30,
    20,
    6,
    { mode: 'erase', feather: 0, strength: 100, altInvert: true },
    50,
    createHairBrushStrokeSession()
  );
  assert.equal(out[centerIdx * 4 + 3], 255, 'Alt-inverted Erase must restore foreground to 255');

  // Refine + Alt un-refines refineMask cleanly back to 0
  brushState.refineMask[centerIdx] = 255;
  paintHairBrushDab(
    prepared,
    out,
    brushState,
    30,
    20,
    6,
    { mode: 'refine', feather: 0, strength: 100, altInvert: true },
    50,
    createHairBrushStrokeSession()
  );
  assert.equal(brushState.refineMask[centerIdx], 0, 'Alt-inverted Refine must clear refineMask to 0');
});
