/**
 * Studio-grade portrait hair edge refinement & foreground color decontamination.
 *
 * Designed to run on RGBA pixel buffers after neural matting (e.g. ISNet/RMBG) or
 * local border matting so wispy hair strands composite cleanly onto pure white (#FFFFFF)
 * or studio off-white (#F2F2F2) U.S. Visa photo backgrounds without halos or fringes.
 */

export interface HairRefinementOptions {
  /** Radius in pixels for edge-preserving guided alpha refinement (default: 3). */
  guidedRadius?: number;
  /** Regularization epsilon for guided filter (smaller = sharper strand locking, default: 0.0025). */
  guidedEps?: number;
  /** Radius in pixels to search for pure foreground hair color during spill removal (default: 4). */
  decontamRadius?: number;
  /** Strength of foreground color decontamination in [0, 1] (default: 0.85). */
  decontamStrength?: number;
  /** Alpha values <= this threshold (0-255) are cleaned to pure 0 to prevent background haze (default: 10). */
  lowAlphaCutoff?: number;
  /** Alpha values >= this threshold (0-255) are locked to 255 to keep interior solid (default: 248). */
  highAlphaLock?: number;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Fast O(N) separable box filter on a single-channel Float32Array.
 */
function boxFilter(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const temp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);
  if (radius <= 0) {
    dst.set(src);
    return dst;
  }

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    let sum = 0;
    let count = 0;

    for (let x = 0; x <= Math.min(radius, width - 1); x++) {
      sum += src[rowOffset + x];
      count++;
    }
    temp[rowOffset] = sum / count;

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
      temp[rowOffset + x] = sum / count;
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    let count = 0;

    for (let y = 0; y <= Math.min(radius, height - 1); y++) {
      sum += temp[y * width + x];
      count++;
    }
    dst[x] = sum / count;

    for (let y = 1; y < height; y++) {
      const addY = y + radius;
      if (addY < height) {
        sum += temp[addY * width + x];
        count++;
      }
      const remY = y - radius - 1;
      if (remY >= 0) {
        sum -= temp[remY * width + x];
        count--;
      }
      dst[y * width + x] = sum / count;
    }
  }

  return dst;
}

/**
 * Computes a binary trimap transition band mask (1 = near alpha edge where guided filtering applies).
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
 * 1. Edge-preserving guided alpha refinement using high-res original RGB luminance
 *    to lock alpha tightly onto individual hair strands.
 * 2. Smooth alpha cleanup (removes faint background haze and locks solid interior).
 * 3. Foreground color decontamination on semi-transparent boundary pixels to eliminate
 *    colored wall halos/fringes when composited onto pure white studio backgrounds.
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

  const guidedRadius = options.guidedRadius ?? 3;
  const guidedEps = options.guidedEps ?? 0.0025;
  const decontamRadius = options.decontamRadius ?? 4;
  const decontamStrength = options.decontamStrength ?? 0.85;
  const lowCut = (options.lowAlphaCutoff ?? 10) / 255;
  const highLock = (options.highAlphaLock ?? 248) / 255;

  const rgbSrc = originalRgb && originalRgb.length >= n * 4 ? originalRgb : rgba;

  // Step 1: Extract normalized guide luminance I and input matte p
  const I = new Float32Array(n);
  const p = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    I[i] = (0.299 * rgbSrc[o] + 0.587 * rgbSrc[o + 1] + 0.114 * rgbSrc[o + 2]) / 255;
    p[i] = rgba[o + 3] / 255;
  }

  // Only refine within the dilated silhouette transition band so solid face/body stays pristine
  const band = buildTransitionBand(p, width, height, guidedRadius + 1);

  // Step 2: Edge-Preserving Guided Filter (He et al.)
  const meanI = boxFilter(I, width, height, guidedRadius);
  const meanP = boxFilter(p, width, height, guidedRadius);

  const II = new Float32Array(n);
  const Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    II[i] = I[i] * I[i];
    Ip[i] = I[i] * p[i];
  }

  const meanII = boxFilter(II, width, height, guidedRadius);
  const meanIp = boxFilter(Ip, width, height, guidedRadius);

  const aCoeff = new Float32Array(n);
  const bCoeff = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = Math.max(0, meanII[i] - meanI[i] * meanI[i]);
    const covIp = meanIp[i] - meanI[i] * meanP[i];
    const a = covIp / (varI + guidedEps);
    aCoeff[i] = a;
    bCoeff[i] = meanP[i] - a * meanI[i];
  }

  const meanA = boxFilter(aCoeff, width, height, guidedRadius);
  const meanB = boxFilter(bCoeff, width, height, guidedRadius);

  const refinedAlpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let alpha = p[i];
    if (band[i]) {
      const guided = meanA[i] * I[i] + meanB[i];
      // Blend 75% guided + 25% original neural prediction to keep silhouette fidelity while sharpening strands
      alpha = Math.max(0, Math.min(1, guided * 0.75 + p[i] * 0.25));
    }

    // Clean faint background haze and lock solid interior without hard step artifacts
    if (alpha <= lowCut) {
      alpha = 0;
    } else if (alpha >= highLock) {
      alpha = 1;
    } else {
      alpha = (alpha - lowCut) / (highLock - lowCut);
    }

    refinedAlpha[i] = alpha;
  }

  // Step 3: Foreground Color Decontamination (removes colored background halo along semi-transparent hair)
  // Build alpha-weighted foreground RGB sums using O(N) box filters over high-confidence foreground pixels
  const fgWeight = new Float32Array(n);
  const fgR = new Float32Array(n);
  const fgG = new Float32Array(n);
  const fgB = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const a = refinedAlpha[i];
    if (a > 0.78) {
      // Cubic weighting strongly prioritizes pure confident interior hair pixels over edge pixels
      const w = a * a * a;
      const o = i * 4;
      fgWeight[i] = w;
      fgR[i] = rgbSrc[o] * w;
      fgG[i] = rgbSrc[o + 1] * w;
      fgB[i] = rgbSrc[o + 2] * w;
    }
  }

  const sumW = boxFilter(fgWeight, width, height, decontamRadius);
  const sumR = boxFilter(fgR, width, height, decontamRadius);
  const sumG = boxFilter(fgG, width, height, decontamRadius);
  const sumB = boxFilter(fgB, width, height, decontamRadius);

  // Step 4: Write refined alpha + decontaminated foreground RGB back into RGBA buffer
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = refinedAlpha[i];

    if (a <= 0) {
      rgba[o + 3] = 0;
      continue;
    }

    if (a < 0.96 && sumW[i] > 0.005) {
      // Estimated pure hair/foreground color from adjacent confident foreground pixels
      const estR = sumR[i] / sumW[i];
      const estG = sumG[i] / sumW[i];
      const estB = sumB[i] / sumW[i];

      // Stronger decontamination the more background was mixed into the edge pixel (1 - a)
      const mix = Math.min(1, (1 - a) * 1.15) * decontamStrength;

      rgba[o] = clampByte(rgbSrc[o] * (1 - mix) + estR * mix);
      rgba[o + 1] = clampByte(rgbSrc[o + 1] * (1 - mix) + estG * mix);
      rgba[o + 2] = clampByte(rgbSrc[o + 2] * (1 - mix) + estB * mix);
    } else if (rgbSrc !== rgba) {
      rgba[o] = rgbSrc[o];
      rgba[o + 1] = rgbSrc[o + 1];
      rgba[o + 2] = rgbSrc[o + 2];
    }

    rgba[o + 3] = clampByte(a * 255);
  }

  return rgba;
}
