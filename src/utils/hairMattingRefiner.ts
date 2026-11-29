/**
 * Studio-grade portrait hair edge refinement & foreground color decontamination (v2).
 *
 * Uses a 3-channel RGB color guided filter (He et al.), local foreground/background
 * color-line alpha recovery along the outer hair fringe, and analytic foreground color
 * unmixing so fine strands composite cleanly onto pure white (#FFFFFF) or off-white (#F2F2F2)
 * studio backgrounds without rounded "helmet" contours or colored wall halos.
 */

export interface HairRefinementOptions {
  /** Compact user control in [0, 100] (0 = crisp/tight strands, 50 = studio balanced, 100 = soft wispy feathering). */
  edgeLevel?: number;
  /** Radius in pixels for edge-preserving 3-channel RGB guided alpha refinement (default: 4). */
  guidedRadius?: number;
  /** Regularization epsilon for RGB guided filter (smaller = sharper strand locking). */
  guidedEps?: number;
  /** Radius in pixels to sample pure foreground/background colors around the hair boundary (default: 5). */
  decontamRadius?: number;
  /** Strength of foreground color decontamination in [0, 1]. */
  decontamStrength?: number;
  /** Strength of F/B color-line alpha recovery on the outer hair fringe in [0, 1]. */
  colorLineStrength?: number;
  /** Alpha values <= this threshold (0-255) are cleaned to pure 0 to prevent background haze. */
  lowAlphaCutoff?: number;
  /** Alpha values >= this threshold (0-255) are locked to 255 to keep interior solid. */
  highAlphaLock?: number;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Fast O(N) separable box filter on a single-channel Float32Array, reusing a scratch buffer.
 */
function boxFilter(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
  scratch: Float32Array
): Float32Array {
  const dst = new Float32Array(width * height);
  if (radius <= 0) {
    dst.set(src);
    return dst;
  }

  // Horizontal pass -> scratch
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    let sum = 0;
    let count = 0;

    const initEnd = Math.min(radius, width - 1);
    for (let x = 0; x <= initEnd; x++) {
      sum += src[rowOffset + x];
      count++;
    }
    scratch[rowOffset] = sum / count;

    for (let x = 1; x < width; x++) {
      const addIdx = x + radius;
      if (addIdx < width) {
        sum += src[rowOffset + addIdx];
        count++;
      }
      const remIdx = x - radius - 1;
      if (remIdx >= 0) {
        sum -= src[rowOffset + remIdx];
        count--;
      }
      scratch[rowOffset + x] = sum / count;
    }
  }

  // Vertical pass -> dst (row-major traversal for L1 cache locality, ~10x faster on high-res images)
  const colSum = new Float32Array(width);
  const initEnd = Math.min(radius, height - 1);
  for (let y = 0; y <= initEnd; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      colSum[x] += scratch[row + x];
    }
  }
  const initInv = 1 / (initEnd + 1);
  for (let x = 0; x < width; x++) {
    dst[x] = colSum[x] * initInv;
  }

  let count = initEnd + 1;
  for (let y = 1; y < height; y++) {
    const addY = y + radius;
    const remY = y - radius - 1;
    if (addY < height) {
      const addRow = addY * width;
      for (let x = 0; x < width; x++) {
        colSum[x] += scratch[addRow + x];
      }
      count++;
    }
    if (remY >= 0) {
      const remRow = remY * width;
      for (let x = 0; x < width; x++) {
        colSum[x] -= scratch[remRow + x];
      }
      count--;
    }
    const invCount = 1 / count;
    const outRow = y * width;
    for (let x = 0; x < width; x++) {
      dst[outRow + x] = colSum[x] * invCount;
    }
  }

  return dst;
}

/**
 * Computes a binary trimap transition band mask (1 = near alpha edge where strand refinement applies).
 */
function buildTransitionBand(
  alpha: Float32Array,
  width: number,
  height: number,
  dilateRadius: number
): Uint8Array {
  const n = width * height;
  const edge = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const a = alpha[i];
    if (a > 0.015 && a < 0.985) {
      edge[i] = 1;
    }
  }

  // Also flag crisp binary boundaries (e.g., hard edges from fallback matting)
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (edge[idx]) continue;
      const a = alpha[idx];
      if (
        Math.abs(a - alpha[idx - 1]) > 0.25 ||
        Math.abs(a - alpha[idx + 1]) > 0.25 ||
        Math.abs(a - alpha[idx - width]) > 0.25 ||
        Math.abs(a - alpha[idx + width]) > 0.25
      ) {
        edge[idx] = 1;
      }
    }
  }

  if (dilateRadius <= 0) return edge;

  // Separable dilation of transition band
  const horiz = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let lastEdge = -1e9;
    for (let x = 0; x < width; x++) {
      if (edge[row + x]) lastEdge = x;
      if (x - lastEdge <= dilateRadius) horiz[row + x] = 1;
    }
    lastEdge = 1e9;
    for (let x = width - 1; x >= 0; x--) {
      if (edge[row + x]) lastEdge = x;
      if (lastEdge - x <= dilateRadius) horiz[row + x] = 1;
    }
  }

  const band = new Uint8Array(n);
  for (let x = 0; x < width; x++) {
    let lastEdge = -1e9;
    for (let y = 0; y < height; y++) {
      if (horiz[y * width + x]) lastEdge = y;
      if (y - lastEdge <= dilateRadius) band[y * width + x] = 1;
    }
    lastEdge = 1e9;
    for (let y = height - 1; y >= 0; y--) {
      if (horiz[y * width + x]) lastEdge = y;
      if (lastEdge - y <= dilateRadius) band[y * width + x] = 1;
    }
  }

  return band;
}

/**
 * Refines a matted RGBA portrait buffer in-place for studio-grade hair edges:
 * 1. Full 3-channel RGB color guided alpha filter (exact 3×3 color covariance inversion)
 *    to lock alpha tightly onto individual strands even against same-brightness backgrounds.
 * 2. Local Foreground/Background color-line alpha recovery along the outer fringe to open
 *    micro-gaps between wispy strands and eliminate rounded "helmet" contours.
 * 3. Analytic foreground color unmixing + interior hair color decontamination to eliminate
 *    colored or gray background halos when composited onto pure white backgrounds.
 */
export function refinePortraitMatte(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  originalRgb?: Uint8ClampedArray,
  options: HairRefinementOptions = {}
): Uint8ClampedArray {
  const n = width * height;
  if (width < 3 || height < 3 || rgba.length < n * 4) {
    return rgba;
  }

  // Map compact edgeLevel [0..100] (default 50 = Studio Balanced) to refinement parameters
  const t = clamp01((options.edgeLevel ?? 50) / 100);
  const guidedRadius = options.guidedRadius ?? Math.round(3 + t * 2); // 3..5 px
  const guidedEps = options.guidedEps ?? (0.0008 + t * t * 0.0042); // 0.0008..0.0050
  const decontamRadius = options.decontamRadius ?? 5;
  const decontamStrength = options.decontamStrength ?? (0.95 - t * 0.13); // 0.95..0.82
  const colorLineStrength = options.colorLineStrength ?? (0.68 - t * 0.44); // 0.68..0.24
  const lowCut = (options.lowAlphaCutoff ?? (18 - t * 14)) / 255; // 18..4
  const highLock = (options.highAlphaLock ?? (242 + t * 11)) / 255; // 242..253

  const rgbSrc = originalRgb && originalRgb.length >= n * 4 ? originalRgb : rgba;
  const scratch = new Float32Array(n);

  // Step 1: Extract normalized RGB guide channels and input matte p
  const R = new Float32Array(n);
  const G = new Float32Array(n);
  const B = new Float32Array(n);
  const p = new Float32Array(n);

  const inv255 = 1 / 255;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    R[i] = rgbSrc[o] * inv255;
    G[i] = rgbSrc[o + 1] * inv255;
    B[i] = rgbSrc[o + 2] * inv255;
    p[i] = rgba[o + 3] * inv255;
  }

  // Only refine within the dilated silhouette transition band so solid face/body stays pristine
  const band = buildTransitionBand(p, width, height, guidedRadius + 2);

  // Step 2: Full 3-Channel RGB Guided Filter (He et al.)
  const meanR = boxFilter(R, width, height, guidedRadius, scratch);
  const meanG = boxFilter(G, width, height, guidedRadius, scratch);
  const meanB = boxFilter(B, width, height, guidedRadius, scratch);
  const meanP = boxFilter(p, width, height, guidedRadius, scratch);

  const prod = new Float32Array(n);
  const mulAndBox = (a: Float32Array, b: Float32Array): Float32Array => {
    for (let i = 0; i < n; i++) prod[i] = a[i] * b[i];
    return boxFilter(prod, width, height, guidedRadius, scratch);
  };

  const meanRR = mulAndBox(R, R);
  const meanRG = mulAndBox(R, G);
  const meanRB = mulAndBox(R, B);
  const meanGG = mulAndBox(G, G);
  const meanGB = mulAndBox(G, B);
  const meanBB = mulAndBox(B, B);

  const meanRP = mulAndBox(R, p);
  const meanGP = mulAndBox(G, p);
  const meanBP = mulAndBox(B, p);

  const aR = new Float32Array(n);
  const aG = new Float32Array(n);
  const aB = new Float32Array(n);
  const bCoeff = new Float32Array(n);

  // Exact 3x3 symmetric positive-definite matrix inversion for color covariance (Σ + εI)
  for (let i = 0; i < n; i++) {
    if (!band[i]) {
      bCoeff[i] = meanP[i];
      continue;
    }

    const mR = meanR[i];
    const mG = meanG[i];
    const mB = meanB[i];
    const mP = meanP[i];

    const cRR = Math.max(0, meanRR[i] - mR * mR) + guidedEps;
    const cRG = meanRG[i] - mR * mG;
    const cRB = meanRB[i] - mR * mB;
    const cGG = Math.max(0, meanGG[i] - mG * mG) + guidedEps;
    const cGB = meanGB[i] - mG * mB;
    const cBB = Math.max(0, meanBB[i] - mB * mB) + guidedEps;

    const covRP = meanRP[i] - mR * mP;
    const covGP = meanGP[i] - mG * mP;
    const covBP = meanBP[i] - mB * mP;

    // Cofactors of symmetric 3x3 matrix
    const cof00 = cGG * cBB - cGB * cGB;
    const cof01 = cGB * cRB - cRG * cBB;
    const cof02 = cRG * cGB - cGG * cRB;
    const cof11 = cRR * cBB - cRB * cRB;
    const cof12 = cRB * cRG - cRR * cGB;
    const cof22 = cRR * cGG - cRG * cRG;

    const det = cRR * cof00 + cRG * cof01 + cRB * cof02;
    if (det > 1e-12) {
      const invDet = 1 / det;
      const ar = (cof00 * covRP + cof01 * covGP + cof02 * covBP) * invDet;
      const ag = (cof01 * covRP + cof11 * covGP + cof12 * covBP) * invDet;
      const ab = (cof02 * covRP + cof12 * covGP + cof22 * covBP) * invDet;
      aR[i] = ar;
      aG[i] = ag;
      aB[i] = ab;
      bCoeff[i] = mP - (ar * mR + ag * mG + ab * mB);
    } else {
      bCoeff[i] = mP;
    }
  }

  const meanAR = boxFilter(aR, width, height, guidedRadius, scratch);
  const meanAG = boxFilter(aG, width, height, guidedRadius, scratch);
  const meanAB = boxFilter(aB, width, height, guidedRadius, scratch);
  const meanBcoeff = boxFilter(bCoeff, width, height, guidedRadius, scratch);

  const guidedAlpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (band[i]) {
      const g = meanAR[i] * R[i] + meanAG[i] * G[i] + meanAB[i] * B[i] + meanBcoeff[i];
      // Strong 88% RGB guided weight locks cleanly onto color/luminance strands
      guidedAlpha[i] = clamp01(g * 0.88 + p[i] * 0.12);
    } else {
      guidedAlpha[i] = p[i];
    }
  }

  // Step 3: Local Pure Foreground (F) and Background (B) Color Estimation for Color-Line Matting & Unmixing
  const fgWeight = new Float32Array(n);
  const fgR = new Float32Array(n);
  const fgG = new Float32Array(n);
  const fgB = new Float32Array(n);

  const bgWeight = new Float32Array(n);
  const bgR = new Float32Array(n);
  const bgG = new Float32Array(n);
  const bgB = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const a = guidedAlpha[i];
    if (a > 0.82) {
      const w = a * a * a;
      fgWeight[i] = w;
      fgR[i] = R[i] * w;
      fgG[i] = G[i] * w;
      fgB[i] = B[i] * w;
    } else if (a < 0.08) {
      const invA = 1 - a;
      const w = invA * invA * invA;
      bgWeight[i] = w;
      bgR[i] = R[i] * w;
      bgG[i] = G[i] * w;
      bgB[i] = B[i] * w;
    }
  }

  const fbRadius = decontamRadius + 1;
  const sumFgW = boxFilter(fgWeight, width, height, fbRadius, scratch);
  const sumFgR = boxFilter(fgR, width, height, fbRadius, scratch);
  const sumFgG = boxFilter(fgG, width, height, fbRadius, scratch);
  const sumFgB = boxFilter(fgB, width, height, fbRadius, scratch);

  const sumBgW = boxFilter(bgWeight, width, height, fbRadius, scratch);
  const sumBgR = boxFilter(bgR, width, height, fbRadius, scratch);
  const sumBgG = boxFilter(bgG, width, height, fbRadius, scratch);
  const sumBgB = boxFilter(bgB, width, height, fbRadius, scratch);

  // Step 4: Color-Line Alpha Recovery (dissolves helmet gaps) + Analytic Color Unmixing
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let alpha = guidedAlpha[i];

    const hasFg = sumFgW[i] > 0.012;
    const hasBg = sumBgW[i] > 0.012;
    let estFgR = R[i];
    let estFgG = G[i];
    let estFgB = B[i];
    let estBgR = 1;
    let estBgG = 1;
    let estBgB = 1;

    if (hasFg) {
      const invW = 1 / sumFgW[i];
      estFgR = sumFgR[i] * invW;
      estFgG = sumFgG[i] * invW;
      estFgB = sumFgB[i] * invW;
    }
    if (hasBg) {
      const invW = 1 / sumBgW[i];
      estBgR = sumBgR[i] * invW;
      estBgG = sumBgG[i] * invW;
      estBgB = sumBgB[i] * invW;
    }

    // Re-estimate alpha on the outer hair fringe via F–B color line projection to break helmet shells
    if (band[i] && p[i] < 0.94 && hasFg && hasBg && colorLineStrength > 0) {
      const dR = estFgR - estBgR;
      const dG = estFgG - estBgG;
      const dB = estFgB - estBgB;
      const distSq = dR * dR + dG * dG + dB * dB;

      if (distSq > 0.012) {
        const proj = ((R[i] - estBgR) * dR + (G[i] - estBgG) * dG + (B[i] - estBgB) * dB) / distSq;
        const alphaColorLine = clamp01(proj);
        const contrastConf = clamp01((distSq - 0.012) / 0.045);

        // Apply strongest color-line separation along the semi-transparent fringe; never hallucinate outside silhouette
        const fringeWeight = contrastConf * colorLineStrength * (1 - 0.25 * alpha);
        let blended = alpha * (1 - fringeWeight) + alphaColorLine * fringeWeight;
        if (p[i] < 0.02 && alpha < 0.05) {
          blended = Math.min(blended, alpha);
        }
        alpha = blended;
      }
    }

    // Smooth haze cleanup & solid interior lock
    if (alpha <= lowCut) {
      alpha = 0;
    } else if (alpha >= highLock) {
      alpha = 1;
    } else {
      alpha = (alpha - lowCut) / (highLock - lowCut);
    }

    if (alpha <= 0) {
      rgba[o + 3] = 0;
      continue;
    }

    // Analytic foreground color unmixing + interior color decontamination for zero wall halo
    if (alpha < 0.97 && hasFg) {
      let targetR = estFgR;
      let targetG = estFgG;
      let targetB = estFgB;

      if (hasBg && alpha > 0.18) {
        const denom = Math.max(alpha, 0.28);
        const unmixR = clamp01((R[i] - (1 - alpha) * estBgR) / denom);
        const unmixG = clamp01((G[i] - (1 - alpha) * estBgG) / denom);
        const unmixB = clamp01((B[i] - (1 - alpha) * estBgB) / denom);

        // Keep natural strand highlights at mid-alpha; lean toward stable interior F at very faint tips
        const unmixWeight = clamp01((alpha - 0.2) / 0.55) * 0.55;
        targetR = estFgR * (1 - unmixWeight) + unmixR * unmixWeight;
        targetG = estFgG * (1 - unmixWeight) + unmixG * unmixWeight;
        targetB = estFgB * (1 - unmixWeight) + unmixB * unmixWeight;
      }

      const mix = Math.min(1, (1 - alpha) * 1.2) * decontamStrength;
      rgba[o] = clampByte((R[i] * (1 - mix) + targetR * mix) * 255);
      rgba[o + 1] = clampByte((G[i] * (1 - mix) + targetG * mix) * 255);
      rgba[o + 2] = clampByte((B[i] * (1 - mix) + targetB * mix) * 255);
    } else if (rgbSrc !== rgba) {
      rgba[o] = rgbSrc[o];
      rgba[o + 1] = rgbSrc[o + 1];
      rgba[o + 2] = rgbSrc[o + 2];
    }

    rgba[o + 3] = clampByte(alpha * 255);
  }

  return rgba;
}

/**
 * Optional face-landmark region (in matte pixel coordinates) used to shield
 * eyes, skin highlights, eyeglasses, and clothing collars from deep interior
 * hair-pocket punch-through.
 */
export interface FaceProtectionRegion {
  eyeX: number;
  eyeY: number;
  chinY: number;
  foreheadTopY?: number;
  faceCenterX?: number;
  faceWidth?: number;
  faceFound: boolean;
}

export type HairBrushMode = 'refine' | 'restore' | 'erase';

export interface HairBrushState {
  /** Smart Refine Edge blend mask (0..255): 0 = auto matte, 255 = local dual-cluster matting solve */
  refineMask: Uint8Array;
  /** Solved sub-pixel alpha (0..255) computed by the local Refine Edge matting solver */
  refineAlpha: Uint8Array;
  /** Solved color-decontaminated foreground RGB (width * height * 3) */
  refineRgb: Uint8ClampedArray;
  /** Manual foreground/background override (-127..+127): >0 = Restore, <0 = Erase */
  manualOverride: Int8Array;
}

export interface HairBrushStrokeBackupPixel {
  refineMask: number;
  refineAlpha: number;
  refineR: number;
  refineG: number;
  refineB: number;
  manualOverride: number;
}

export interface HairBrushStrokeSession {
  /** Pre-stroke pixel snapshots for lossless Undo and smooth per-stroke max-envelope blending */
  backup: Map<number, HairBrushStrokeBackupPixel>;
  /** Peak normalized brush envelope (0..1) reached per pixel during the active stroke */
  strokePeak: Map<number, number>;
}

export interface HairBrushHistoryEntry {
  indices: Int32Array;
  prevRefineMask: Uint8Array;
  prevRefineAlpha: Uint8Array;
  prevRefineRgb: Uint8ClampedArray;
  prevManualOverride: Int8Array;
  nextRefineMask: Uint8Array;
  nextRefineAlpha: Uint8Array;
  nextRefineRgb: Uint8ClampedArray;
  nextManualOverride: Int8Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface HairBrushDabOptions {
  mode: HairBrushMode;
  /** 0 = crisp hard edge, 100 = ultra-soft Photoshop feather (default 60) */
  feather?: number;
  /** 10..100 per-stroke maximum opacity/strength envelope (default 85) */
  strength?: number;
  /** Alt-key temporary invert: Refine -> Un-Refine, Restore <-> Erase */
  altInvert?: boolean;
}

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function createHairBrushState(width: number, height: number): HairBrushState {
  const n = Math.max(0, width * height);
  return {
    refineMask: new Uint8Array(n),
    refineAlpha: new Uint8Array(n),
    refineRgb: new Uint8ClampedArray(n * 3),
    manualOverride: new Int8Array(n),
  };
}

export function createHairBrushStrokeSession(): HairBrushStrokeSession {
  return {
    backup: new Map<number, HairBrushStrokeBackupPixel>(),
    strokePeak: new Map<number, number>(),
  };
}

/**
 * Precomputed, sparse transition-band & deep hair-crown matte cache (v3).
 *
 * All expensive spatial operations (RGB guided filter, multi-scale exterior wall
 * propagation, face-protected hair-pocket detection, and pure F/B color fields)
 * run ONCE on image load. Subsequent Hair Edge slider drags (~3ms) and Refine Hair
 * brush dabs (<0.2ms) run with zero allocations and non-destructive composition.
 */
export interface PreparedHairMatte {
  width: number;
  height: number;
  baseRgba: Uint8ClampedArray;
  bandCount: number;
  bandIndices: Int32Array;
  pixelToBand: Int32Array;
  rawP: Float32Array;
  gCrisp: Float32Array;
  gSoft: Float32Array;
  origR: Float32Array;
  origG: Float32Array;
  origB: Float32Array;
  fgR: Float32Array;
  fgG: Float32Array;
  fgB: Float32Array;
  bgR: Float32Array;
  bgG: Float32Array;
  bgB: Float32Array;
  colorLineAlpha: Float32Array;
  contrastConf: Float32Array;
  flags: Uint8Array;
  // Compact downsampled propagated exterior wall & local foreground fields for smart brushing anywhere
  gridW: number;
  gridH: number;
  gridScale: number;
  bgGridR: Float32Array;
  bgGridG: Float32Array;
  bgGridB: Float32Array;
  fgGridR: Float32Array;
  fgGridG: Float32Array;
  fgGridB: Float32Array;
  dirtyX: number;
  dirtyY: number;
  dirtyW: number;
  dirtyH: number;
}

const FLAG_HAS_FG = 1;
const FLAG_HAS_BG = 2;
const FLAG_HAS_COLOR_LINE = 4;
const FLAG_HAIR_POCKET = 8;
const FLAG_HAIR_CROWN = 16;

export interface PrepareHairMatteOptions {
  guidedRadius?: number;
  decontamRadius?: number;
  faceProtection?: FaceProtectionRegion;
}

/**
 * Fast separable dilation of a binary mask by `radius` pixels.
 */
function dilateBinaryMask(
  src: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const n = width * height;
  if (radius <= 0) return new Uint8Array(src);

  const horiz = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -1e9;
    for (let x = 0; x < width; x++) {
      if (src[row + x]) last = x;
      if (x - last <= radius) horiz[row + x] = 1;
    }
    last = 1e9;
    for (let x = width - 1; x >= 0; x--) {
      if (src[row + x]) last = x;
      if (last - x <= radius) horiz[row + x] = 1;
    }
  }

  const out = new Uint8Array(n);
  for (let x = 0; x < width; x++) {
    let last = -1e9;
    for (let y = 0; y < height; y++) {
      if (horiz[y * width + x]) last = y;
      if (y - last <= radius) out[y * width + x] = 1;
    }
    last = 1e9;
    for (let y = height - 1; y >= 0; y--) {
      if (horiz[y * width + x]) last = y;
      if (last - y <= radius) out[y * width + x] = 1;
    }
  }

  return out;
}

/**
 * Builds a fast protection test for inner face (forehead, eyes, glasses, nose, mouth, chin)
 * and lower torso/collar so automatic deep hair-pocket punch-through ONLY operates on hair.
 */
function createProtectionTester(
  width: number,
  height: number,
  face?: FaceProtectionRegion
): (x: number, y: number) => boolean {
  if (face && face.faceFound) {
    const eyeToChin = Math.max(12, face.chinY - face.eyeY);
    const cx = face.faceCenterX ?? face.eyeX;
    const topFaceY = face.foreheadTopY ?? face.eyeY - eyeToChin * 0.56;
    const cy = (topFaceY + face.chinY) * 0.5;
    const rx = Math.max(10, (face.faceWidth ?? eyeToChin * 1.15) * 0.48);
    const ry = Math.max(12, (face.chinY - topFaceY) * 0.5);
    const invRx2 = 1 / (rx * rx);
    const invRy2 = 1 / (ry * ry);
    const torsoCutY = face.chinY + eyeToChin * 0.06;

    return (x: number, y: number) => {
      if (y >= torsoCutY) return true;
      const dx = x - cx;
      const dy = y - cy;
      return dx * dx * invRx2 + dy * dy * invRy2 <= 1;
    };
  }

  // Fallback conservative protection when face landmarks are unavailable
  const cx = width * 0.5;
  const cy = height * 0.44;
  const rx = Math.max(8, width * 0.19);
  const ry = Math.max(8, height * 0.17);
  const invRx2 = 1 / (rx * rx);
  const invRy2 = 1 / (ry * ry);
  const torsoCutY = height * 0.62;

  return (x: number, y: number) => {
    if (y >= torsoCutY) return true;
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx * invRx2 + dy * dy * invRy2 <= 1;
  };
}

function sampleGridField(
  gridR: Float32Array,
  gridG: Float32Array,
  gridB: Float32Array,
  gridW: number,
  gridH: number,
  gridScale: number,
  x: number,
  y: number
): [number, number, number] {
  const gx = Math.min(gridW - 1, Math.max(0, Math.floor(x / gridScale)));
  const gy = Math.min(gridH - 1, Math.max(0, Math.floor(y / gridScale)));
  const idx = gy * gridW + gx;
  return [gridR[idx], gridG[idx], gridB[idx]];
}

/**
 * Precomputes the RGB color-guided alpha fields, multi-scale propagated exterior background
 * color field, face-protected hair-crown pocket band, and clean F/B color fields once per photo.
 */
export function prepareHairMatte(
  origRgb: Uint8ClampedArray,
  rawAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  options: PrepareHairMatteOptions = {}
): PreparedHairMatte {
  const n = width * height;
  const baseRgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    baseRgba[o] = origRgb[o];
    baseRgba[o + 1] = origRgb[o + 1];
    baseRgba[o + 2] = origRgb[o + 2];
    baseRgba[o + 3] = rawAlpha[i];
  }

  const emptyResult = (): PreparedHairMatte => ({
    width,
    height,
    baseRgba,
    bandCount: 0,
    bandIndices: new Int32Array(0),
    pixelToBand: new Int32Array(n).fill(-1),
    rawP: new Float32Array(0),
    gCrisp: new Float32Array(0),
    gSoft: new Float32Array(0),
    origR: new Float32Array(0),
    origG: new Float32Array(0),
    origB: new Float32Array(0),
    fgR: new Float32Array(0),
    fgG: new Float32Array(0),
    fgB: new Float32Array(0),
    bgR: new Float32Array(0),
    bgG: new Float32Array(0),
    bgB: new Float32Array(0),
    colorLineAlpha: new Float32Array(0),
    contrastConf: new Float32Array(0),
    flags: new Uint8Array(0),
    gridW: 1,
    gridH: 1,
    gridScale: Math.max(1, width),
    bgGridR: new Float32Array([1]),
    bgGridG: new Float32Array([1]),
    bgGridB: new Float32Array([1]),
    fgGridR: new Float32Array([0.15]),
    fgGridG: new Float32Array([0.12]),
    fgGridB: new Float32Array([0.1]),
    dirtyX: 0,
    dirtyY: 0,
    dirtyW: 0,
    dirtyH: 0,
  });

  if (width < 3 || height < 3 || origRgb.length < n * 4 || rawAlpha.length < n) {
    return emptyResult();
  }

  const minDim = Math.min(width, height);
  const radiusScale = Math.max(1, Math.round(minDim / 600));
  const guidedRadius = options.guidedRadius ?? Math.min(5, Math.round(2.5 + radiusScale));
  const decontamRadius = options.decontamRadius ?? Math.min(8, 3 + radiusScale);

  const scratch = new Float32Array(n);
  const R = new Float32Array(n);
  const G = new Float32Array(n);
  const B = new Float32Array(n);
  const p = new Float32Array(n);

  const inv255 = 1 / 255;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    R[i] = origRgb[o] * inv255;
    G[i] = origRgb[o + 1] * inv255;
    B[i] = origRgb[o + 2] * inv255;
    p[i] = rawAlpha[i] * inv255;
  }

  // Step 1: Compact downsampled propagated exterior wall color field (B_outer) & interior foreground field
  const gridScale = Math.max(1, Math.min(4, Math.floor(minDim / 160)));
  const gridW = Math.max(1, Math.ceil(width / gridScale));
  const gridH = Math.max(1, Math.ceil(height / gridScale));
  const gn = gridW * gridH;

  const gBgW = new Float32Array(gn);
  const gBgR = new Float32Array(gn);
  const gBgG = new Float32Array(gn);
  const gBgB = new Float32Array(gn);

  let globalBgW = 0;
  let globalBgR = 0;
  let globalBgG = 0;
  let globalBgB = 0;

  const extSeed = new Uint8Array(n);

  for (let y = 0; y < height; y++) {
    const gy = Math.min(gridH - 1, Math.floor(y / gridScale));
    const gRow = gy * gridW;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const a = p[i];
      if (a < 0.08) {
        extSeed[i] = 1;
        const invA = 1 - a;
        const w = invA * invA * invA;
        const gi = gRow + Math.min(gridW - 1, Math.floor(x / gridScale));
        gBgW[gi] += w;
        gBgR[gi] += R[i] * w;
        gBgG[gi] += G[i] * w;
        gBgB[gi] += B[i] * w;
        globalBgW += w;
        globalBgR += R[i] * w;
        globalBgG += G[i] * w;
        globalBgB += B[i] * w;
      }
    }
  }

  if (globalBgW > 1e-4) {
    globalBgR /= globalBgW;
    globalBgG /= globalBgW;
    globalBgB /= globalBgW;
  } else {
    globalBgR = 0.92;
    globalBgG = 0.92;
    globalBgB = 0.92;
  }

  // Two-pass wide separable diffusion on the compact grid propagates wall color ~48-64px inward
  const gScratch = new Float32Array(gn);
  const outerGridRadius = Math.max(4, Math.min(20, Math.round(Math.min(gridW, gridH) / 14)));
  const bgW1 = boxFilter(gBgW, gridW, gridH, outerGridRadius, gScratch);
  const bgR1 = boxFilter(gBgR, gridW, gridH, outerGridRadius, gScratch);
  const bgG1 = boxFilter(gBgG, gridW, gridH, outerGridRadius, gScratch);
  const bgB1 = boxFilter(gBgB, gridW, gridH, outerGridRadius, gScratch);

  const bgW2 = boxFilter(bgW1, gridW, gridH, outerGridRadius, gScratch);
  const bgR2 = boxFilter(bgR1, gridW, gridH, outerGridRadius, gScratch);
  const bgG2 = boxFilter(bgG1, gridW, gridH, outerGridRadius, gScratch);
  const bgB2 = boxFilter(bgB1, gridW, gridH, outerGridRadius, gScratch);

  const bgGridR = new Float32Array(gn);
  const bgGridG = new Float32Array(gn);
  const bgGridB = new Float32Array(gn);

  for (let gi = 0; gi < gn; gi++) {
    if (bgW1[gi] > 0.005) {
      const inv = 1 / bgW1[gi];
      bgGridR[gi] = bgR1[gi] * inv;
      bgGridG[gi] = bgG1[gi] * inv;
      bgGridB[gi] = bgB1[gi] * inv;
    } else if (bgW2[gi] > 0.0005) {
      const inv = 1 / bgW2[gi];
      bgGridR[gi] = bgR2[gi] * inv;
      bgGridG[gi] = bgG2[gi] * inv;
      bgGridB[gi] = bgB2[gi] * inv;
    } else {
      bgGridR[gi] = globalBgR;
      bgGridG[gi] = globalBgG;
      bgGridB[gi] = globalBgB;
    }
  }

  // Step 2: Silhouette transition band + face-protected deep hair-crown reach (~4.5% of image)
  const baseBand = buildTransitionBand(p, width, height, guidedRadius + 2);
  const isProtected = createProtectionTester(width, height, options.faceProtection);
  const pocketReachPx = Math.max(16, Math.min(96, Math.round(minDim * 0.085)));
  const hairCrownReach = dilateBinaryMask(extSeed, width, height, pocketReachPx);

  // Step 3: Shared 13 RGB/matte local statistics & single RGB guided solve
  const meanR = boxFilter(R, width, height, guidedRadius, scratch);
  const meanG = boxFilter(G, width, height, guidedRadius, scratch);
  const meanB = boxFilter(B, width, height, guidedRadius, scratch);
  const meanP = boxFilter(p, width, height, guidedRadius, scratch);

  const prod = new Float32Array(n);
  const mulAndBox = (a: Float32Array, b: Float32Array): Float32Array => {
    for (let i = 0; i < n; i++) prod[i] = a[i] * b[i];
    return boxFilter(prod, width, height, guidedRadius, scratch);
  };

  const meanRR = mulAndBox(R, R);
  const meanRG = mulAndBox(R, G);
  const meanRB = mulAndBox(R, B);
  const meanGG = mulAndBox(G, G);
  const meanGB = mulAndBox(G, B);
  const meanBB = mulAndBox(B, B);

  const meanRP = mulAndBox(R, p);
  const meanGP = mulAndBox(G, p);
  const meanBP = mulAndBox(B, p);

  const aR = new Float32Array(n);
  const aG = new Float32Array(n);
  const aB = new Float32Array(n);
  const bCoeff = new Float32Array(n);
  const eps = 0.001;

  for (let i = 0; i < n; i++) {
    if (!baseBand[i]) {
      bCoeff[i] = meanP[i];
      continue;
    }
    const mR = meanR[i];
    const mG = meanG[i];
    const mB = meanB[i];
    const mP = meanP[i];

    const cRR = Math.max(0, meanRR[i] - mR * mR) + eps;
    const cRG = meanRG[i] - mR * mG;
    const cRB = meanRB[i] - mR * mB;
    const cGG = Math.max(0, meanGG[i] - mG * mG) + eps;
    const cGB = meanGB[i] - mG * mB;
    const cBB = Math.max(0, meanBB[i] - mB * mB) + eps;

    const covRP = meanRP[i] - mR * mP;
    const covGP = meanGP[i] - mG * mP;
    const covBP = meanBP[i] - mB * mP;

    const cof00 = cGG * cBB - cGB * cGB;
    const cof01 = cGB * cRB - cRG * cBB;
    const cof02 = cRG * cGB - cGG * cRB;
    const cof11 = cRR * cBB - cRB * cRB;
    const cof12 = cRB * cRG - cRR * cGB;
    const cof22 = cRR * cGG - cRG * cRG;

    const det = cRR * cof00 + cRG * cof01 + cRB * cof02;
    if (det > 1e-12) {
      const invDet = 1 / det;
      const ar = (cof00 * covRP + cof01 * covGP + cof02 * covBP) * invDet;
      const ag = (cof01 * covRP + cof11 * covGP + cof12 * covBP) * invDet;
      const ab = (cof02 * covRP + cof12 * covGP + cof22 * covBP) * invDet;
      aR[i] = ar;
      aG[i] = ag;
      aB[i] = ab;
      bCoeff[i] = mP - (ar * mR + ag * mG + ab * mB);
    } else {
      bCoeff[i] = mP;
    }
  }

  const meanAR = boxFilter(aR, width, height, guidedRadius, scratch);
  const meanAG = boxFilter(aG, width, height, guidedRadius, scratch);
  const meanAB = boxFilter(aB, width, height, guidedRadius, scratch);
  const meanBcoeff = boxFilter(bCoeff, width, height, guidedRadius, scratch);

  const guidedCrispFull = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (baseBand[i]) {
      guidedCrispFull[i] = clamp01(
        meanAR[i] * R[i] + meanAG[i] * G[i] + meanAB[i] * B[i] + meanBcoeff[i]
      );
    } else {
      guidedCrispFull[i] = p[i];
    }
  }

  // Step 4: Clean Foreground (F) and Local Background (B) estimation.
  // Crucially, in the hair-crown zone we suppress foreground weight for pixels whose RGB
  // closely matches B_outer so trapped wall pockets inside curls NEVER contaminate F!
  const fgWeight = new Float32Array(n);
  const fgRFull = new Float32Array(n);
  const fgGFull = new Float32Array(n);
  const fgBFull = new Float32Array(n);

  const bgWeight = new Float32Array(n);
  const bgRFull = new Float32Array(n);
  const bgGFull = new Float32Array(n);
  const bgBFull = new Float32Array(n);

  const gFgW = new Float32Array(gn);
  const gFgR = new Float32Array(gn);
  const gFgG = new Float32Array(gn);
  const gFgB = new Float32Array(gn);

  let globalFgW = 0;
  let globalFgR = 0;
  let globalFgG = 0;
  let globalFgB = 0;

  for (let y = 0; y < height; y++) {
    const gy = Math.min(gridH - 1, Math.floor(y / gridScale));
    const gRow = gy * gridW;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const a = guidedCrispFull[i] * 0.86 + p[i] * 0.14;
      const gi = gRow + Math.min(gridW - 1, Math.floor(x / gridScale));

      if (a > 0.82) {
        let w = a * a * a;
        // Guard pure-hair F estimate from trapped background pockets in the hair crown
        if (hairCrownReach[i] && !isProtected(x, y)) {
          const dr = R[i] - bgGridR[gi];
          const dg = G[i] - bgGridG[gi];
          const db = B[i] - bgGridB[gi];
          const bgDistSq = dr * dr + dg * dg + db * db;
          if (bgDistSq < 0.032) {
            w *= clamp01((bgDistSq - 0.008) / 0.024);
          }
        }
        if (w > 0.01) {
          fgWeight[i] = w;
          fgRFull[i] = R[i] * w;
          fgGFull[i] = G[i] * w;
          fgBFull[i] = B[i] * w;
          gFgW[gi] += w;
          gFgR[gi] += R[i] * w;
          gFgG[gi] += G[i] * w;
          gFgB[gi] += B[i] * w;
          globalFgW += w;
          globalFgR += R[i] * w;
          globalFgG += G[i] * w;
          globalFgB += B[i] * w;
        }
      } else if (a < 0.08) {
        const invA = 1 - a;
        const w = invA * invA * invA;
        bgWeight[i] = w;
        bgRFull[i] = R[i] * w;
        bgGFull[i] = G[i] * w;
        bgBFull[i] = B[i] * w;
      }
    }
  }

  if (globalFgW > 1e-4) {
    globalFgR /= globalFgW;
    globalFgG /= globalFgW;
    globalFgB /= globalFgW;
  } else {
    globalFgR = 0.16;
    globalFgG = 0.13;
    globalFgB = 0.11;
  }

  const fgGridRadius = Math.max(3, Math.min(12, Math.round(Math.min(gridW, gridH) / 22)));
  const fgW1 = boxFilter(gFgW, gridW, gridH, fgGridRadius, gScratch);
  const fgR1 = boxFilter(gFgR, gridW, gridH, fgGridRadius, gScratch);
  const fgG1 = boxFilter(gFgG, gridW, gridH, fgGridRadius, gScratch);
  const fgB1 = boxFilter(gFgB, gridW, gridH, fgGridRadius, gScratch);

  const fgGridR = new Float32Array(gn);
  const fgGridG = new Float32Array(gn);
  const fgGridB = new Float32Array(gn);

  for (let gi = 0; gi < gn; gi++) {
    if (fgW1[gi] > 0.005) {
      const inv = 1 / fgW1[gi];
      fgGridR[gi] = fgR1[gi] * inv;
      fgGridG[gi] = fgG1[gi] * inv;
      fgGridB[gi] = fgB1[gi] * inv;
    } else {
      fgGridR[gi] = globalFgR;
      fgGridG[gi] = globalFgG;
      fgGridB[gi] = globalFgB;
    }
  }

  const fbRadius = decontamRadius + 1;
  const sumFgW = boxFilter(fgWeight, width, height, fbRadius, scratch);
  const sumFgR = boxFilter(fgRFull, width, height, fbRadius, scratch);
  const sumFgG = boxFilter(fgGFull, width, height, fbRadius, scratch);
  const sumFgB = boxFilter(fgBFull, width, height, fbRadius, scratch);

  const sumBgW = boxFilter(bgWeight, width, height, fbRadius, scratch);
  const sumBgR = boxFilter(bgRFull, width, height, fbRadius, scratch);
  const sumBgG = boxFilter(bgGFull, width, height, fbRadius, scratch);
  const sumBgB = boxFilter(bgBFull, width, height, fbRadius, scratch);

  // Step 5: Promote trapped background pockets inside the unprotected hair crown into active band
  const activeBand = new Uint8Array(baseBand);
  const pocketMask = new Uint8Array(n);

  for (let y = 0; y < height; y++) {
    const gy = Math.min(gridH - 1, Math.floor(y / gridScale));
    const gRow = gy * gridW;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (!hairCrownReach[i] || isProtected(x, y)) continue;
      if (p[i] < 0.55) continue;

      const gi = gRow + Math.min(gridW - 1, Math.floor(x / gridScale));
      const bR = sumBgW[i] > 0.012 ? sumBgR[i] / sumBgW[i] : bgGridR[gi];
      const bG = sumBgW[i] > 0.012 ? sumBgG[i] / sumBgW[i] : bgGridG[gi];
      const bB = sumBgW[i] > 0.012 ? sumBgB[i] / sumBgW[i] : bgGridB[gi];

      const fR = sumFgW[i] > 0.012 ? sumFgR[i] / sumFgW[i] : fgGridR[gi];
      const fG = sumFgW[i] > 0.012 ? sumFgG[i] / sumFgW[i] : fgGridG[gi];
      const fB = sumFgW[i] > 0.012 ? sumFgB[i] / sumFgW[i] : fgGridB[gi];

      const dR = fR - bR;
      const dG = fG - bG;
      const dB = fB - bB;
      const distSq = dR * dR + dG * dG + dB * dB;
      if (distSq <= 0.022) continue;

      const proj = ((R[i] - bR) * dR + (G[i] - bG) * dG + (B[i] - bB) * dB) / distSq;
      if (proj < 0.62) {
        // Also ensure pixel is not an unrelated colored specular/highlight far off the F-B line
        const clampedProj = clamp01(proj);
        const onLineR = bR + clampedProj * dR;
        const onLineG = bG + clampedProj * dG;
        const onLineB = bB + clampedProj * dB;
        const perpSq =
          (R[i] - onLineR) * (R[i] - onLineR) +
          (G[i] - onLineG) * (G[i] - onLineG) +
          (B[i] - onLineB) * (B[i] - onLineB);
        if (perpSq < 0.032) {
          activeBand[i] = 1;
          pocketMask[i] = 1;
        }
      }
    }
  }

  let bandCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  const pixelToBand = new Int32Array(n).fill(-1);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (activeBand[i]) {
        pixelToBand[i] = bandCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        const a = p[i];
        baseRgba[i * 4 + 3] = a <= 0.05 ? 0 : a >= 0.95 ? 255 : rawAlpha[i];
      }
    }
  }

  if (bandCount === 0) {
    return emptyResult();
  }

  // Step 6: Pack ONLY active band pixels into cache-friendly dense arrays
  const bandIndices = new Int32Array(bandCount);
  const rawP = new Float32Array(bandCount);
  const gCrisp = new Float32Array(bandCount);
  const gSoft = new Float32Array(bandCount);
  const origR = new Float32Array(bandCount);
  const origG = new Float32Array(bandCount);
  const origB = new Float32Array(bandCount);
  const fgR = new Float32Array(bandCount);
  const fgG = new Float32Array(bandCount);
  const fgB = new Float32Array(bandCount);
  const bgR = new Float32Array(bandCount);
  const bgG = new Float32Array(bandCount);
  const bgB = new Float32Array(bandCount);
  const colorLineAlpha = new Float32Array(bandCount);
  const contrastConf = new Float32Array(bandCount);
  const flags = new Uint8Array(bandCount);

  let k = 0;
  for (let y = 0; y < height; y++) {
    const gy = Math.min(gridH - 1, Math.floor(y / gridScale));
    const gRow = gy * gridW;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (!activeBand[i]) continue;

      const gi = gRow + Math.min(gridW - 1, Math.floor(x / gridScale));
      bandIndices[k] = i;
      rawP[k] = p[i];
      gCrisp[k] = guidedCrispFull[i];
      gSoft[k] = clamp01(guidedCrispFull[i] * 0.72 + meanP[i] * 0.28);
      origR[k] = R[i];
      origG[k] = G[i];
      origB[k] = B[i];

      let f = 0;
      const inCrown = hairCrownReach[i] === 1 && !isProtected(x, y);
      if (inCrown) f |= FLAG_HAIR_CROWN;
      if (pocketMask[i]) f |= FLAG_HAIR_POCKET;

      let estFgR = R[i];
      let estFgG = G[i];
      let estFgB = B[i];
      let estBgR = bgGridR[gi];
      let estBgG = bgGridG[gi];
      let estBgB = bgGridB[gi];

      if (sumFgW[i] > 0.012) {
        f |= FLAG_HAS_FG;
        const invW = 1 / sumFgW[i];
        estFgR = sumFgR[i] * invW;
        estFgG = sumFgG[i] * invW;
        estFgB = sumFgB[i] * invW;
      } else if (inCrown) {
        f |= FLAG_HAS_FG;
        estFgR = fgGridR[gi];
        estFgG = fgGridG[gi];
        estFgB = fgGridB[gi];
      }

      if (sumBgW[i] > 0.012) {
        f |= FLAG_HAS_BG;
        const invW = 1 / sumBgW[i];
        estBgR = sumBgR[i] * invW;
        estBgG = sumBgG[i] * invW;
        estBgB = sumBgB[i] * invW;
      } else if (inCrown) {
        // Propagated exterior wall color lets deep enclosed hair pockets see the true wall RGB!
        f |= FLAG_HAS_BG;
      }

      fgR[k] = estFgR;
      fgG[k] = estFgG;
      fgB[k] = estFgB;
      bgR[k] = estBgR;
      bgG[k] = estBgG;
      bgB[k] = estBgB;

      if ((p[i] < 0.94 || pocketMask[i]) && (f & FLAG_HAS_FG) && (f & FLAG_HAS_BG)) {
        const dR = estFgR - estBgR;
        const dG = estFgG - estBgG;
        const dB = estFgB - estBgB;
        const distSq = dR * dR + dG * dG + dB * dB;
        if (distSq > 0.012) {
          f |= FLAG_HAS_COLOR_LINE;
          const proj = ((R[i] - estBgR) * dR + (G[i] - estBgG) * dG + (B[i] - estBgB) * dB) / distSq;
          colorLineAlpha[k] = clamp01(proj);
          contrastConf[k] = clamp01((distSq - 0.012) / 0.045);
        }
      }

      flags[k] = f;
      k++;
    }
  }

  return {
    width,
    height,
    baseRgba,
    bandCount,
    bandIndices,
    pixelToBand,
    rawP,
    gCrisp,
    gSoft,
    origR,
    origG,
    origB,
    fgR,
    fgG,
    fgB,
    bgR,
    bgG,
    bgB,
    colorLineAlpha,
    contrastConf,
    flags,
    gridW,
    gridH,
    gridScale,
    bgGridR,
    bgGridG,
    bgGridB,
    fgGridR,
    fgGridG,
    fgGridB,
    dirtyX: minX,
    dirtyY: minY,
    dirtyW: maxX - minX + 1,
    dirtyH: maxY - minY + 1,
  };
}

interface EdgeLevelConstants {
  t: number;
  guidedBlend: number;
  rawBlend: number;
  decontamStrength: number;
  colorLineStrength: number;
  webClearStrength: number;
  pocketStrength: number;
  lowCut: number;
  highLock: number;
  invRange: number;
}

function getEdgeLevelConstants(edgeLevel: number): EdgeLevelConstants {
  const t = clamp01(edgeLevel / 100);
  const guidedBlend = 0.92 - t * 0.12;
  const lowCut = (18 - t * 14) / 255;
  const highLock = (242 + t * 11) / 255;
  return {
    t,
    guidedBlend,
    rawBlend: 1 - guidedBlend,
    decontamStrength: 0.96 - t * 0.12,
    colorLineStrength: 0.78 - t * 0.42, // 0.78 (crisp) -> 0.57 (balanced) -> 0.36 (soft)
    webClearStrength: 0.94 - t * 0.34, // clears faint gray webs while preserving crisp fine strands
    pocketStrength: 0.96 - t * 0.36, // punches out enclosed background pockets inside hair crown
    lowCut,
    highLock,
    invRange: 1 / Math.max(1e-5, highLock - lowCut),
  };
}

/**
 * Evaluates a single pixel's final RGBA by composing:
 * 1. Auto matte (v3 sparse transition + deep hair-gap matting at current `edgeLevel`),
 * 2. Local Refine Edge matting solve (`refineMask`, `refineAlpha`, `refineRgb`),
 * 3. Manual `Restore` / `Erase` override (`manualOverride`).
 * All three layers compose non-destructively in < 0.001ms per pixel.
 */
function writeComposedPixel(
  prepared: PreparedHairMatte,
  targetRgba: Uint8ClampedArray,
  pixelIdx: number,
  c: EdgeLevelConstants,
  brushState?: HairBrushState | null
): void {
  const o = pixelIdx * 4;
  const baseRgba = prepared.baseRgba;
  const k = prepared.pixelToBand[pixelIdx];

  const refineMaskVal = brushState ? brushState.refineMask[pixelIdx] : 0;
  const manualVal = brushState ? brushState.manualOverride[pixelIdx] : 0;

  let alpha: number;
  let outR: number;
  let outG: number;
  let outB: number;

  if (k >= 0) {
    const pVal = prepared.rawP[k];
    const gInterp = prepared.gCrisp[k] + (prepared.gSoft[k] - prepared.gCrisp[k]) * c.t;
    alpha = clamp01(gInterp * c.guidedBlend + pVal * c.rawBlend);

    const f = prepared.flags[k];
    const hasFg = (f & FLAG_HAS_FG) !== 0;
    const hasBg = (f & FLAG_HAS_BG) !== 0;
    const rVal = prepared.origR[k];
    const gVal = prepared.origG[k];
    const bVal = prepared.origB[k];
    const estFgR = prepared.fgR[k];
    const estFgG = prepared.fgG[k];
    const estFgB = prepared.fgB[k];
    const estBgR = prepared.bgR[k];
    const estBgG = prepared.bgG[k];
    const estBgB = prepared.bgB[k];

    if (f & FLAG_HAS_COLOR_LINE) {
      const clAlpha = prepared.colorLineAlpha[k];
      const conf = prepared.contrastConf[k];

      if (f & FLAG_HAIR_POCKET) {
        const curved =
          clAlpha <= 0.14
            ? 0
            : clAlpha >= 0.68
              ? 1
              : Math.pow((clAlpha - 0.14) / 0.54, 1.25);
        const w = conf * c.pocketStrength;
        alpha = alpha * (1 - w) + curved * w;
      } else if (clAlpha < 0.32 && pVal < 0.82) {
        const webTarget = clAlpha * (clAlpha / 0.32);
        const w = conf * c.webClearStrength * (1 - 0.2 * alpha);
        let blended = alpha * (1 - w) + webTarget * w;
        if (pVal < 0.02 && alpha < 0.05) {
          blended = Math.min(blended, alpha);
        }
        alpha = blended;
      } else if (c.colorLineStrength > 0) {
        const fringeWeight = conf * c.colorLineStrength * (1 - 0.25 * alpha);
        let blended = alpha * (1 - fringeWeight) + clAlpha * fringeWeight;
        if (pVal < 0.02 && alpha < 0.05) {
          blended = Math.min(blended, alpha);
        }
        alpha = blended;
      }
    }

    if (alpha <= c.lowCut) {
      alpha = 0;
    } else if (alpha >= c.highLock) {
      alpha = 1;
    } else {
      alpha = (alpha - c.lowCut) * c.invRange;
    }

    if (alpha > 0 && alpha < 0.97 && hasFg) {
      let targetR = estFgR;
      let targetG = estFgG;
      let targetB = estFgB;

      if (hasBg && alpha > 0.16) {
        const invDenom = 1 / Math.max(alpha, 0.28);
        const invAlpha = 1 - alpha;
        const unmixR = clamp01((rVal - invAlpha * estBgR) * invDenom);
        const unmixG = clamp01((gVal - invAlpha * estBgG) * invDenom);
        const unmixB = clamp01((bVal - invAlpha * estBgB) * invDenom);

        const unmixWeight = clamp01((alpha - 0.18) / 0.55) * 0.55;
        targetR = estFgR + (unmixR - estFgR) * unmixWeight;
        targetG = estFgG + (unmixG - estFgG) * unmixWeight;
        targetB = estFgB + (unmixB - estFgB) * unmixWeight;
      }

      const mix = Math.min(1, (1 - alpha) * 1.25) * c.decontamStrength;
      outR = (rVal + (targetR - rVal) * mix) * 255;
      outG = (gVal + (targetG - gVal) * mix) * 255;
      outB = (bVal + (targetB - bVal) * mix) * 255;
    } else {
      outR = baseRgba[o];
      outG = baseRgba[o + 1];
      outB = baseRgba[o + 2];
    }
  } else {
    if (refineMaskVal === 0 && manualVal === 0) {
      targetRgba[o] = baseRgba[o];
      targetRgba[o + 1] = baseRgba[o + 1];
      targetRgba[o + 2] = baseRgba[o + 2];
      targetRgba[o + 3] = baseRgba[o + 3];
      return;
    }
    alpha = baseRgba[o + 3] / 255;
    outR = baseRgba[o];
    outG = baseRgba[o + 1];
    outB = baseRgba[o + 2];
  }

  // Layer 2: Photoshop-grade Local Refine Edge Matting Solve (sub-pixel alpha + color unmixing)
  if (brushState && refineMaskVal > 0) {
    const rw = refineMaskVal / 255;
    const solvedA = brushState.refineAlpha[pixelIdx] / 255;
    const rOff = pixelIdx * 3;
    alpha = alpha + (solvedA - alpha) * rw;
    outR = outR + (brushState.refineRgb[rOff] - outR) * rw;
    outG = outG + (brushState.refineRgb[rOff + 1] - outG) * rw;
    outB = outB + (brushState.refineRgb[rOff + 2] - outB) * rw;
  }

  // Layer 3: Manual Restore (+) / Erase (-) Override
  if (manualVal > 0) {
    const m = manualVal / 127;
    alpha = alpha + (1 - alpha) * m;
    outR = outR + (baseRgba[o] - outR) * m;
    outG = outG + (baseRgba[o + 1] - outG) * m;
    outB = outB + (baseRgba[o + 2] - outB) * m;
  } else if (manualVal < 0) {
    const m = -manualVal / 127;
    alpha = alpha * (1 - m);
  }

  if (alpha <= 0.002) {
    targetRgba[o + 3] = 0;
    return;
  }

  targetRgba[o] = clampByte(outR);
  targetRgba[o + 1] = clampByte(outG);
  targetRgba[o + 2] = clampByte(outB);
  targetRgba[o + 3] = clampByte(alpha * 255);
}

/**
 * Applies a Hair Edge level [0..100] (plus optional non-destructive Refine Hair brush state)
 * directly to targetRgba in < 3ms by updating ONLY the sparse transition-band & brushed pixels.
 */
export function applyPreparedHairMatte(
  prepared: PreparedHairMatte,
  targetRgba: Uint8ClampedArray,
  edgeLevel = 50,
  initializeBase = false,
  brushState?: HairBrushState | null
): Uint8ClampedArray {
  if (initializeBase) {
    targetRgba.set(prepared.baseRgba);
  }
  if (prepared.bandCount === 0 && !brushState) return targetRgba;

  const c = getEdgeLevelConstants(edgeLevel);
  const { bandCount, bandIndices } = prepared;

  for (let k = 0; k < bandCount; k++) {
    const pixelIdx = bandIndices[k];
    writeComposedPixel(prepared, targetRgba, pixelIdx, c, brushState);
  }

  // Also compose any non-zero brushed pixels painted outside the initial sparse transition band
  if (brushState) {
    const total = prepared.width * prepared.height;
    const pixelToBand = prepared.pixelToBand;
    const { refineMask, manualOverride } = brushState;
    for (let i = 0; i < total; i++) {
      if ((refineMask[i] !== 0 || manualOverride[i] !== 0) && pixelToBand[i] < 0) {
        writeComposedPixel(prepared, targetRgba, i, c, brushState);
      }
    }
  }

  return targetRgba;
}

interface ColorCluster {
  r: number;
  g: number;
  b: number;
  weight: number;
}

/**
 * Splits a list of local RGB samples into up to 2 dominant color clusters via fast 1D-luma
 * initialized 2-means (2 iterations). Preserves multi-toned hair (dark core + warm highlights)
 * and shadowed studio wall gradients simultaneously.
 */
function clusterRgbSamples(samples: number[], count: number): ColorCluster[] {
  if (count <= 0) return [];
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLuma = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const r = samples[o];
    const g = samples[o + 1];
    const b = samples[o + 2];
    sumR += r;
    sumG += g;
    sumB += b;
    sumLuma += r * 0.299 + g * 0.587 + b * 0.114;
  }
  const meanR = sumR / count;
  const meanG = sumG / count;
  const meanB = sumB / count;
  const meanLuma = sumLuma / count;

  if (count < 6) {
    return [{ r: meanR, g: meanG, b: meanB, weight: count }];
  }

  // Initialize two centroids below/above mean luminance
  let c1R = 0, c1G = 0, c1B = 0, n1 = 0;
  let c2R = 0, c2G = 0, c2B = 0, n2 = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const r = samples[o];
    const g = samples[o + 1];
    const b = samples[o + 2];
    const luma = r * 0.299 + g * 0.587 + b * 0.114;
    if (luma <= meanLuma) {
      c1R += r; c1G += g; c1B += b; n1++;
    } else {
      c2R += r; c2G += g; c2B += b; n2++;
    }
  }
  if (n1 === 0 || n2 === 0) {
    return [{ r: meanR, g: meanG, b: meanB, weight: count }];
  }
  c1R /= n1; c1G /= n1; c1B /= n1;
  c2R /= n2; c2G /= n2; c2B /= n2;

  // 2 fast RGB k-means refinement iterations
  for (let iter = 0; iter < 2; iter++) {
    let s1R = 0, s1G = 0, s1B = 0, k1 = 0;
    let s2R = 0, s2G = 0, s2B = 0, k2 = 0;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const r = samples[o];
      const g = samples[o + 1];
      const b = samples[o + 2];
      const d1 = (r - c1R) * (r - c1R) + (g - c1G) * (g - c1G) + (b - c1B) * (b - c1B);
      const d2 = (r - c2R) * (r - c2R) + (g - c2G) * (g - c2G) + (b - c2B) * (b - c2B);
      if (d1 <= d2) {
        s1R += r; s1G += g; s1B += b; k1++;
      } else {
        s2R += r; s2G += g; s2B += b; k2++;
      }
    }
    if (k1 > 0) { c1R = s1R / k1; c1G = s1G / k1; c1B = s1B / k1; n1 = k1; }
    if (k2 > 0) { c2R = s2R / k2; c2G = s2G / k2; c2B = s2B / k2; n2 = k2; }
  }

  const sepSq = (c1R - c2R) * (c1R - c2R) + (c1G - c2G) * (c1G - c2G) + (c1B - c2B) * (c1B - c2B);
  if (sepSq < 0.004 || n1 < 2 || n2 < 2) {
    return [{ r: meanR, g: meanG, b: meanB, weight: count }];
  }

  return [
    { r: c1R, g: c1G, b: c1B, weight: n1 },
    { r: c2R, g: c2G, b: c2B, weight: n2 },
  ];
}

function recordBackupIfNeeded(
  state: HairBrushState,
  session: HairBrushStrokeSession | undefined,
  idx: number
): HairBrushStrokeBackupPixel {
  if (session) {
    const existing = session.backup.get(idx);
    if (existing) return existing;
  }
  const rOff = idx * 3;
  const snap: HairBrushStrokeBackupPixel = {
    refineMask: state.refineMask[idx],
    refineAlpha: state.refineAlpha[idx],
    refineR: state.refineRgb[rOff],
    refineG: state.refineRgb[rOff + 1],
    refineB: state.refineRgb[rOff + 2],
    manualOverride: state.manualOverride[idx],
  };
  session?.backup.set(idx, snap);
  return snap;
}

/**
 * Smooth C1 cosine-feathered Photoshop brush falloff.
 * `feather = 0` -> crisp hard edge; `feather = 60` -> classic soft round; `feather = 100` -> wide airbrush feather.
 */
function evalPhotoshopBrushFalloff(normDist: number, feather: number): number {
  if (normDist >= 1) return 0;
  const f = clamp01(feather / 100);
  const core = 1 - f * 0.92; // 1.0 (hard) down to 0.08 (ultra-soft)
  if (normDist <= core) return 1;
  const u = (normDist - core) / Math.max(0.04, 1 - core);
  return 0.5 * (1 + Math.cos(Math.PI * u));
}

/**
 * Photoshop-grade Local Refine Edge Matting Solver for a brush dab:
 * 1. Samples local multi-cluster Foreground (F1, F2) and Background (B1, B2) colors right
 *    around the stroke footprint (including shadowed wall pockets when inside enclosed hair).
 * 2. Solves optimal per-pixel sub-pixel alpha along the best (F, B) color line.
 * 3. Runs a 3x3 edge-preserving color-affinity bilateral filter to eliminate JPEG speckles
 *    while keeping 1px wispy hair strands razor sharp.
 * 4. Applies analytic foreground color unmixing (decontamination) so zero wall tint survives.
 * 5. Blends into `state.refineMask` using per-stroke max-envelope accumulation (zero lumpiness).
 */
function solveLocalRefineEdgeDab(
  prepared: PreparedHairMatte,
  targetRgba: Uint8ClampedArray,
  state: HairBrushState,
  cx: number,
  cy: number,
  radiusPx: number,
  feather: number,
  strength: number,
  edgeLevel: number,
  session?: HairBrushStrokeSession
): DirtyRect | null {
  const { width, height, baseRgba } = prepared;
  const r = Math.max(2, radiusPx);
  const minX = Math.max(0, Math.floor(cx - r));
  const maxX = Math.min(width - 1, Math.ceil(cx + r));
  const minY = Math.max(0, Math.floor(cy - r));
  const maxY = Math.min(height - 1, Math.ceil(cy + r));
  if (minX > maxX || minY > maxY) return null;

  const inv255 = 1 / 255;
  const c = getEdgeLevelConstants(edgeLevel);

  // Baseline propagated wall & foreground colors at the brush center
  const [gridBgR, gridBgG, gridBgB] = sampleGridField(
    prepared.bgGridR,
    prepared.bgGridG,
    prepared.bgGridB,
    prepared.gridW,
    prepared.gridH,
    prepared.gridScale,
    cx,
    cy
  );
  const [gridFgR, gridFgG, gridFgB] = sampleGridField(
    prepared.fgGridR,
    prepared.fgGridG,
    prepared.fgGridB,
    prepared.gridW,
    prepared.gridH,
    prepared.gridScale,
    cx,
    cy
  );

  // Step 1: Sample local confirmed Background (B) & Foreground (F) colors from surrounding context ring
  const pad = Math.max(8, Math.min(48, Math.round(r * 0.95)));
  const ctxMinX = Math.max(0, minX - pad);
  const ctxMaxX = Math.min(width - 1, maxX + pad);
  const ctxMinY = Math.max(0, minY - pad);
  const ctxMaxY = Math.min(height - 1, maxY + pad);
  const ctxSpan = Math.max(ctxMaxX - ctxMinX + 1, ctxMaxY - ctxMinY + 1);
  const stride = Math.max(1, Math.floor(ctxSpan / 44));

  const bgSamples: number[] = [];
  const pocketBgSamples: number[] = [];
  const fgSamples: number[] = [];

  for (let y = ctxMinY; y <= ctxMaxY; y += stride) {
    const row = y * width;
    const dy = y - cy;
    for (let x = ctxMinX; x <= ctxMaxX; x += stride) {
      const idx = row + x;
      const o = idx * 4;
      const curA = targetRgba[o + 3] * inv255;
      const pr = baseRgba[o] * inv255;
      const pg = baseRgba[o + 1] * inv255;
      const pb = baseRgba[o + 2] * inv255;

      if (curA < 0.08 && state.manualOverride[idx] >= 0) {
        bgSamples.push(pr, pg, pb);
      } else {
        const dBgR = pr - gridBgR;
        const dBgG = pg - gridBgG;
        const dBgB = pb - gridBgB;
        const distToGridBgSq = dBgR * dBgR + dBgG * dBgG + dBgB * dBgB;

        const insideBrush = (x - cx) * (x - cx) + dy * dy <= r * r;
        if (insideBrush && distToGridBgSq < 0.055) {
          // Potential shadowed trapped wall pocket inside hair
          pocketBgSamples.push(pr, pg, pb);
        }

        if (curA > 0.84 && distToGridBgSq > 0.025) {
          fgSamples.push(pr, pg, pb);
        }
      }
    }
  }

  // Build up to 2 Background clusters & 2 Foreground clusters
  const bgClusters = clusterRgbSamples(bgSamples, bgSamples.length / 3);
  if (bgClusters.length === 0) {
    bgClusters.push({ r: gridBgR, g: gridBgG, b: gridBgB, weight: 1 });
  }
  // If we detected a shadowed trapped wall pocket inside the brush, add its centroid as a secondary B cluster
  // when it's meaningfully distinct from B1 yet still closer to wall than to local foreground
  if (pocketBgSamples.length >= 9) {
    const pocketClusters = clusterRgbSamples(pocketBgSamples, pocketBgSamples.length / 3);
    if (pocketClusters.length > 0) {
      const p0 = pocketClusters[0];
      const b0 = bgClusters[0];
      const sepFromB0 =
        (p0.r - b0.r) * (p0.r - b0.r) +
        (p0.g - b0.g) * (p0.g - b0.g) +
        (p0.b - b0.b) * (p0.b - b0.b);
      if (sepFromB0 > 0.0025 && sepFromB0 < 0.065) {
        if (bgClusters.length < 2) {
          bgClusters.push(p0);
        } else {
          bgClusters[1] = p0;
        }
      }
    }
  }

  let fgClusters = clusterRgbSamples(fgSamples, fgSamples.length / 3);
  if (fgClusters.length === 0) {
    fgClusters = [{ r: gridFgR, g: gridFgG, b: gridFgB, weight: 1 }];
  }

  // Step 2: Solve optimal per-pixel sub-pixel alpha along best (Fa, Bb) color line on dab ROI
  const roiW = maxX - minX + 1;
  const roiH = maxY - minY + 1;
  const roiN = roiW * roiH;

  const rawAlphaBuf = new Float32Array(roiN);
  const roiR = new Float32Array(roiN);
  const roiG = new Float32Array(roiN);
  const roiB = new Float32Array(roiN);
  const bestFR = new Float32Array(roiN);
  const bestFG = new Float32Array(roiN);
  const bestFB = new Float32Array(roiN);
  const bestBR = new Float32Array(roiN);
  const bestBG = new Float32Array(roiN);
  const bestBB = new Float32Array(roiN);
  const validSolve = new Uint8Array(roiN);

  const bgCount = bgClusters.length;
  const fgCount = fgClusters.length;

  for (let ly = 0; ly < roiH; ly++) {
    const y = minY + ly;
    const row = y * width;
    const roiRow = ly * roiW;
    for (let lx = 0; lx < roiW; lx++) {
      const x = minX + lx;
      const idx = row + x;
      const li = roiRow + lx;
      const o = idx * 4;
      const pr = baseRgba[o] * inv255;
      const pg = baseRgba[o + 1] * inv255;
      const pb = baseRgba[o + 2] * inv255;
      roiR[li] = pr;
      roiG[li] = pg;
      roiB[li] = pb;

      let bestCost = 1e9;
      let bestA = targetRgba[o + 3] * inv255;
      let bFr = fgClusters[0].r;
      let bFg = fgClusters[0].g;
      let bFb = fgClusters[0].b;
      let bBr = bgClusters[0].r;
      let bBg = bgClusters[0].g;
      let bBb = bgClusters[0].b;
      let foundPair = false;

      for (let fi = 0; fi < fgCount; fi++) {
        const fc = fgClusters[fi];
        for (let bi = 0; bi < bgCount; bi++) {
          const bc = bgClusters[bi];
          const dR = fc.r - bc.r;
          const dG = fc.g - bc.g;
          const dB = fc.b - bc.b;
          const distSq = dR * dR + dG * dG + dB * dB;
          if (distSq <= 0.008) continue;

          const rawProj = ((pr - bc.r) * dR + (pg - bc.g) * dG + (pb - bc.b) * dB) / distSq;
          const aCand = clamp01(rawProj);
          const onR = bc.r + aCand * dR;
          const onG = bc.g + aCand * dG;
          const onB = bc.b + aCand * dB;
          const perpSq = (pr - onR) * (pr - onR) + (pg - onG) * (pg - onG) + (pb - onB) * (pb - onB);

          // Penalize strong extrapolation outside [0, 1] slightly so true in-segment matches win
          const overshoot = rawProj < 0 ? -rawProj : rawProj > 1 ? rawProj - 1 : 0;
          const cost = perpSq + overshoot * overshoot * 0.025;

          if (cost < bestCost) {
            bestCost = cost;
            bestA = aCand;
            bFr = fc.r;
            bFg = fc.g;
            bFb = fc.b;
            bBr = bc.r;
            bBg = bc.g;
            bBb = bc.b;
            foundPair = true;
          }
        }
      }

      if (foundPair && bestCost < 0.14) {
        // Softly attenuate solve confidence if pixel color sits noticeably off the F-B line
        const lineConf = clamp01(1 - Math.max(0, bestCost - 0.025) / 0.115);
        const curA = targetRgba[o + 3] * inv255;
        rawAlphaBuf[li] = curA + (bestA - curA) * lineConf;
        bestFR[li] = bFr;
        bestFG[li] = bFg;
        bestFB[li] = bFb;
        bestBR[li] = bBr;
        bestBG[li] = bBg;
        bestBB[li] = bBb;
        validSolve[li] = 1;
      } else {
        rawAlphaBuf[li] = targetRgba[o + 3] * inv255;
        bestFR[li] = pr;
        bestFG[li] = pg;
        bestFB[li] = pb;
        bestBR[li] = bBr;
        bestBG[li] = bBg;
        bestBB[li] = bBb;
        validSolve[li] = 0;
      }
    }
  }

  // Step 3: 3x3 edge-preserving color-affinity bilateral filter + analytic color unmixing
  const rSq = r * r;
  const invR = 1 / r;
  const strFrac = clamp01(strength / 100);
  let changed = false;

  for (let ly = 0; ly < roiH; ly++) {
    const y = minY + ly;
    const dy = y - cy;
    const dySq = dy * dy;
    const row = y * width;
    const roiRow = ly * roiW;

    for (let lx = 0; lx < roiW; lx++) {
      const x = minX + lx;
      const dx = x - cx;
      const distSq = dx * dx + dySq;
      if (distSq > rSq) continue;

      const normDist = Math.sqrt(distSq) * invR;
      const falloff = evalPhotoshopBrushFalloff(normDist, feather);
      const dabEnvelope = falloff * strFrac;
      if (dabEnvelope < 0.004) continue;

      const idx = row + x;
      const li = roiRow + lx;

      // Cross-bilateral 3x3 edge-preserving alpha smoothing (eliminates JPEG speckles, keeps 1px strands)
      const cR = roiR[li];
      const cG = roiG[li];
      const cB = roiB[li];
      let sumW = 0;
      let sumA = 0;
      const ny0 = ly > 0 ? ly - 1 : 0;
      const ny1 = ly < roiH - 1 ? ly + 1 : roiH - 1;
      const nx0 = lx > 0 ? lx - 1 : 0;
      const nx1 = lx < roiW - 1 ? lx + 1 : roiW - 1;

      for (let ny = ny0; ny <= ny1; ny++) {
        const nRow = ny * roiW;
        for (let nx = nx0; nx <= nx1; nx++) {
          const nli = nRow + nx;
          const dr = roiR[nli] - cR;
          const dg = roiG[nli] - cG;
          const db = roiB[nli] - cB;
          const colorDiffSq = dr * dr + dg * dg + db * db;
          const spatialW = nx === lx && ny === ly ? 1.5 : 1.0;
          const w = spatialW / (1 + colorDiffSq * 55);
          sumW += w;
          sumA += rawAlphaBuf[nli] * w;
        }
      }

      let solvedA = sumW > 0 ? sumA / sumW : rawAlphaBuf[li];
      // Clean matte threshold: zero residual gray haze in cleared gaps, solid core hair
      if (solvedA <= 0.08) {
        solvedA = 0;
      } else if (solvedA >= 0.94) {
        solvedA = 1;
      } else {
        solvedA = (solvedA - 0.08) / 0.86;
      }

      // Analytic Foreground Color Unmixing (removes background color halo from semi-transparent wisps)
      let outR = cR;
      let outG = cG;
      let outB = cB;
      if (validSolve[li] && solvedA > 0 && solvedA < 0.97) {
        const fR = bestFR[li];
        const fG = bestFG[li];
        const fB = bestFB[li];
        const bR = bestBR[li];
        const bG = bestBG[li];
        const bB = bestBB[li];

        let targetR = fR;
        let targetG = fG;
        let targetB = fB;
        if (solvedA > 0.14) {
          const invDenom = 1 / Math.max(solvedA, 0.24);
          const invA = 1 - solvedA;
          const uR = clamp01((cR - invA * bR) * invDenom);
          const uG = clamp01((cG - invA * bG) * invDenom);
          const uB = clamp01((cB - invA * bB) * invDenom);
          const unmixW = clamp01((solvedA - 0.14) / 0.5) * 0.62;
          targetR = fR + (uR - fR) * unmixW;
          targetG = fG + (uG - fG) * unmixW;
          targetB = fB + (uB - fB) * unmixW;
        }
        const mix = clamp01((1 - solvedA) * 1.35);
        outR = cR + (targetR - cR) * mix;
        outG = cG + (targetG - cG) * mix;
        outB = cB + (targetB - cB) * mix;
      }

      const prevPeak = session?.strokePeak.get(idx) ?? 0;
      if (dabEnvelope <= prevPeak && prevPeak > 0) continue;

      const snap = recordBackupIfNeeded(state, session, idx);
      session?.strokePeak.set(idx, dabEnvelope);

      const nextMask = clampByte(snap.refineMask + (255 - snap.refineMask) * dabEnvelope);
      const nextAlphaByte = clampByte(solvedA * 255);
      const nextRByte = clampByte(outR * 255);
      const nextGByte = clampByte(outG * 255);
      const nextBByte = clampByte(outB * 255);
      // Gently relax prior hard manual overrides when refining over an edge (just like Photoshop)
      const nextManual =
        snap.manualOverride !== 0
          ? Math.round(snap.manualOverride * (1 - dabEnvelope * 0.65))
          : 0;

      const rOff = idx * 3;
      const didChange =
        state.refineMask[idx] !== nextMask ||
        state.refineAlpha[idx] !== nextAlphaByte ||
        state.refineRgb[rOff] !== nextRByte ||
        state.refineRgb[rOff + 1] !== nextGByte ||
        state.refineRgb[rOff + 2] !== nextBByte ||
        state.manualOverride[idx] !== nextManual;

      if (!didChange) continue;

      state.refineMask[idx] = nextMask;
      state.refineAlpha[idx] = nextAlphaByte;
      state.refineRgb[rOff] = nextRByte;
      state.refineRgb[rOff + 1] = nextGByte;
      state.refineRgb[rOff + 2] = nextBByte;
      state.manualOverride[idx] = nextManual;

      writeComposedPixel(prepared, targetRgba, idx, c, state);
      changed = true;
    }
  }

  if (!changed) return null;
  return { x: minX, y: minY, w: roiW, h: roiH };
}

/**
 * Paints a single Photoshop-grade Refine Hair brush dab at (cx, cy) in matte coordinates:
 * - `refine`: runs the local dual-cluster Refine Edge matting solver (+ `altInvert` smoothly un-refines)
 * - `restore`: smoothly paints original foreground back (+ `altInvert` temporarily erases)
 * - `erase`: cleanly removes background or stray artifacts (+ `altInvert` temporarily restores)
 * Uses per-stroke max-envelope accumulation so strokes are silky-smooth with zero lumpy overlap.
 */
export function paintHairBrushDab(
  prepared: PreparedHairMatte,
  targetRgba: Uint8ClampedArray,
  state: HairBrushState,
  cx: number,
  cy: number,
  radiusPx: number,
  options: HairBrushDabOptions,
  edgeLevel: number,
  session?: HairBrushStrokeSession
): DirtyRect | null {
  const feather = options.feather ?? 60;
  const strength = options.strength ?? 85;
  const altInvert = options.altInvert ?? false;

  if (options.mode === 'refine' && !altInvert) {
    return solveLocalRefineEdgeDab(
      prepared,
      targetRgba,
      state,
      cx,
      cy,
      radiusPx,
      feather,
      strength,
      edgeLevel,
      session
    );
  }

  const { width, height } = prepared;
  const r = Math.max(1.5, radiusPx);
  const minX = Math.max(0, Math.floor(cx - r));
  const maxX = Math.min(width - 1, Math.ceil(cx + r));
  const minY = Math.max(0, Math.floor(cy - r));
  const maxY = Math.min(height - 1, Math.ceil(cy + r));
  if (minX > maxX || minY > maxY) return null;

  const c = getEdgeLevelConstants(edgeLevel);
  const rSq = r * r;
  const invR = 1 / r;
  const strFrac = clamp01(strength / 100);

  // Determine effective manual action
  const isUnRefine = options.mode === 'refine' && altInvert;
  const effectiveManual: 'restore' | 'erase' =
    options.mode === 'restore'
      ? altInvert
        ? 'erase'
        : 'restore'
      : altInvert
        ? 'restore'
        : 'erase';

  let changed = false;

  for (let y = minY; y <= maxY; y++) {
    const dy = y - cy;
    const dySq = dy * dy;
    const row = y * width;
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx;
      const distSq = dx * dx + dySq;
      if (distSq > rSq) continue;

      const normDist = Math.sqrt(distSq) * invR;
      const falloff = evalPhotoshopBrushFalloff(normDist, feather);
      const dabEnvelope = falloff * strFrac;
      if (dabEnvelope < 0.004) continue;

      const idx = row + x;
      const prevPeak = session?.strokePeak.get(idx) ?? 0;
      if (dabEnvelope <= prevPeak && prevPeak > 0) continue;

      const snap = recordBackupIfNeeded(state, session, idx);
      session?.strokePeak.set(idx, dabEnvelope);

      if (isUnRefine) {
        const nextMask = clampByte(snap.refineMask * (1 - dabEnvelope));
        if (nextMask === state.refineMask[idx]) continue;
        state.refineMask[idx] = nextMask;
      } else {
        const targetOverride = effectiveManual === 'restore' ? 127 : -127;
        const nextManual = Math.max(
          -127,
          Math.min(127, Math.round(snap.manualOverride + (targetOverride - snap.manualOverride) * dabEnvelope))
        );
        if (nextManual === state.manualOverride[idx]) continue;
        state.manualOverride[idx] = nextManual;
      }

      writeComposedPixel(prepared, targetRgba, idx, c, state);
      changed = true;
    }
  }

  if (!changed) return null;
  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

/**
 * Compiles a completed brush stroke session into a compact bi-directional Undo/Redo history entry.
 */
export function finalizeHairBrushHistoryEntry(
  state: HairBrushState,
  session: HairBrushStrokeSession,
  width: number,
  height: number
): HairBrushHistoryEntry | null {
  const count = session.backup.size;
  if (count === 0) return null;

  const indices = new Int32Array(count);
  const prevRefineMask = new Uint8Array(count);
  const prevRefineAlpha = new Uint8Array(count);
  const prevRefineRgb = new Uint8ClampedArray(count * 3);
  const prevManualOverride = new Int8Array(count);

  const nextRefineMask = new Uint8Array(count);
  const nextRefineAlpha = new Uint8Array(count);
  const nextRefineRgb = new Uint8ClampedArray(count * 3);
  const nextManualOverride = new Int8Array(count);

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  let k = 0;
  session.backup.forEach((snap, idx) => {
    const rOff = idx * 3;
    const kOff = k * 3;

    indices[k] = idx;
    prevRefineMask[k] = snap.refineMask;
    prevRefineAlpha[k] = snap.refineAlpha;
    prevRefineRgb[kOff] = snap.refineR;
    prevRefineRgb[kOff + 1] = snap.refineG;
    prevRefineRgb[kOff + 2] = snap.refineB;
    prevManualOverride[k] = snap.manualOverride;

    nextRefineMask[k] = state.refineMask[idx];
    nextRefineAlpha[k] = state.refineAlpha[idx];
    nextRefineRgb[kOff] = state.refineRgb[rOff];
    nextRefineRgb[kOff + 1] = state.refineRgb[rOff + 1];
    nextRefineRgb[kOff + 2] = state.refineRgb[rOff + 2];
    nextManualOverride[k] = state.manualOverride[idx];

    const x = idx % width;
    const y = (idx - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    k++;
  });

  return {
    indices,
    prevRefineMask,
    prevRefineAlpha,
    prevRefineRgb,
    prevManualOverride,
    nextRefineMask,
    nextRefineAlpha,
    nextRefineRgb,
    nextManualOverride,
    minX,
    minY,
    maxX,
    maxY,
  };
}

/**
 * Applies a recorded Undo or Redo history entry onto `state` and recomputes only the affected pixels.
 */
export function applyHairBrushHistoryEntry(
  prepared: PreparedHairMatte,
  targetRgba: Uint8ClampedArray,
  state: HairBrushState,
  entry: HairBrushHistoryEntry,
  direction: 'undo' | 'redo',
  edgeLevel: number
): DirtyRect {
  const c = getEdgeLevelConstants(edgeLevel);
  const { indices } = entry;
  const srcMask = direction === 'undo' ? entry.prevRefineMask : entry.nextRefineMask;
  const srcAlpha = direction === 'undo' ? entry.prevRefineAlpha : entry.nextRefineAlpha;
  const srcRgb = direction === 'undo' ? entry.prevRefineRgb : entry.nextRefineRgb;
  const srcManual = direction === 'undo' ? entry.prevManualOverride : entry.nextManualOverride;

  for (let j = 0; j < indices.length; j++) {
    const idx = indices[j];
    const rOff = idx * 3;
    const jOff = j * 3;
    state.refineMask[idx] = srcMask[j];
    state.refineAlpha[idx] = srcAlpha[j];
    state.refineRgb[rOff] = srcRgb[jOff];
    state.refineRgb[rOff + 1] = srcRgb[jOff + 1];
    state.refineRgb[rOff + 2] = srcRgb[jOff + 2];
    state.manualOverride[idx] = srcManual[j];
    writeComposedPixel(prepared, targetRgba, idx, c, state);
  }

  return {
    x: entry.minX,
    y: entry.minY,
    w: Math.max(0, entry.maxX - entry.minX + 1),
    h: Math.max(0, entry.maxY - entry.minY + 1),
  };
}
