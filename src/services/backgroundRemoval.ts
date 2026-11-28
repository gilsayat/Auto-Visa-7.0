import { preload, removeBackground, type Config } from '@imgly/background-removal';
import { refinePortraitMatte } from '../utils/hairMattingRefiner';
import { getElectronDesktopBridge, resolveAiAssetPaths } from '../utils/runtimeAssets';

export interface ExtractionResult {
  canvas: HTMLCanvasElement;
  usedFallback: boolean;
}

const MAX_REFINEMENT_DIM = 2048;

export async function preloadBackgroundRemoval(
  onProgress?: (label: string) => void
): Promise<void> {
  const assets = resolveAiAssetPaths(getElectronDesktopBridge());
  const config: Config = {
    ...(assets.imglyPublicPath ? { publicPath: assets.imglyPublicPath } : {}),
    model: 'isnet_fp16',
    progress: (key: string, current: number, total: number) => {
      if (!onProgress) return;
      if (key.startsWith('fetch:') && total > 0) {
        const pct = Math.min(100, Math.round((current / total) * 100));
        onProgress(`Caching Vision Transformer (${pct}%)...`);
      }
    },
  };
  await preload(config);
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function computeWorkingDimensions(srcW: number, srcH: number): { w: number; h: number } {
  if (srcW <= MAX_REFINEMENT_DIM && srcH <= MAX_REFINEMENT_DIM) {
    return { w: srcW, h: srcH };
  }
  const scale = Math.min(MAX_REFINEMENT_DIM / srcW, MAX_REFINEMENT_DIM / srcH);
  return {
    w: Math.max(1, Math.round(srcW * scale)),
    h: Math.max(1, Math.round(srcH * scale)),
  };
}

/**
 * Applies studio-grade guided hair-strand refinement and foreground color decontamination
 * using the original full-detail portrait pixels as the luminance and color guide.
 */
function applyStudioHairRefinement(
  extractedImg: HTMLImageElement,
  sourceImage: HTMLImageElement
): HTMLCanvasElement {
  const rawW = extractedImg.naturalWidth || extractedImg.width;
  const rawH = extractedImg.naturalHeight || extractedImg.height;
  const { w, h } = computeWorkingDimensions(rawW, rawH);

  const matteCanvas = document.createElement('canvas');
  matteCanvas.width = w;
  matteCanvas.height = h;
  const matteCtx = matteCanvas.getContext('2d', { willReadFrequently: true });
  if (!matteCtx) return matteCanvas;

  matteCtx.imageSmoothingEnabled = true;
  matteCtx.imageSmoothingQuality = 'high';
  matteCtx.drawImage(extractedImg, 0, 0, w, h);

  // Draw the original portrait at exact matching dimensions to serve as the high-res RGB guide
  const origCanvas = document.createElement('canvas');
  origCanvas.width = w;
  origCanvas.height = h;
  const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });

  const matteData = matteCtx.getImageData(0, 0, w, h);
  let origRgb: Uint8ClampedArray | undefined;
  if (origCtx) {
    origCtx.imageSmoothingEnabled = true;
    origCtx.imageSmoothingQuality = 'high';
    origCtx.drawImage(sourceImage, 0, 0, w, h);
    origRgb = origCtx.getImageData(0, 0, w, h).data;
  }

  // Scale filter radii smoothly for portrait resolution
  const radiusScale = Math.max(1, Math.round(Math.min(w, h) / 600));
  refinePortraitMatte(matteData.data, w, h, origRgb, {
    guidedRadius: Math.min(5, 2 + radiusScale),
    guidedEps: 0.0022,
    decontamRadius: Math.min(7, 3 + radiusScale),
    decontamStrength: 0.88,
    lowAlphaCutoff: 10,
    highAlphaLock: 248,
  });

  matteCtx.putImageData(matteData, 0, 0);
  return matteCanvas;
}

/**
 * Soft-edge studio fallback matting if the ONNX model cannot be fetched (e.g. offline before caching).
 * Computes a continuous distance-band alpha ramp around the sampled backdrop, then runs full
 * guided hair refinement + foreground color decontamination to eliminate wall halos.
 */
function fallbackBorderMatting(source: HTMLImageElement): HTMLCanvasElement {
  const rawW = source.naturalWidth || source.width;
  const rawH = source.naturalHeight || source.height;
  const { w, h } = computeWorkingDimensions(rawW, rawH);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const origRgb = new Uint8ClampedArray(data);

  const sampleCoords = [
    [2, 2],
    [w - 3, 2],
    [Math.floor(w * 0.1), 2],
    [Math.floor(w * 0.9), 2],
    [2, Math.floor(h * 0.2)],
    [w - 3, Math.floor(h * 0.2)],
  ];

  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let count = 0;
  for (const [sx, sy] of sampleCoords) {
    const cx = Math.max(0, Math.min(w - 1, sx));
    const cy = Math.max(0, Math.min(h - 1, sy));
    const idx = (cy * w + cx) * 4;
    bgR += data[idx];
    bgG += data[idx + 1];
    bgB += data[idx + 2];
    count++;
  }
  bgR /= count;
  bgG /= count;
  bgB /= count;

  const visited = new Uint8Array(w * h);
  const isBgRegion = new Uint8Array(w * h);
  const softThreshold = 68;
  const hardThreshold = 34;
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const colorDist = (pos: number): number => {
    const idx = pos * 4;
    const dr = data[idx] - bgR;
    const dg = data[idx + 1] - bgG;
    const db = data[idx + 2] - bgB;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  const enqueueIfBg = (x: number, y: number) => {
    const pos = y * w + x;
    if (visited[pos]) return;
    if (colorDist(pos) <= softThreshold) {
      visited[pos] = 1;
      isBgRegion[pos] = 1;
      queue[tail++] = pos;
    }
  };

  for (let x = 0; x < w; x++) {
    enqueueIfBg(x, 0);
    enqueueIfBg(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    enqueueIfBg(0, y);
    enqueueIfBg(w - 1, y);
  }

  while (head < tail) {
    const pos = queue[head++];
    const x = pos % w;
    const y = (pos - x) / w;

    if (x > 0) enqueueIfBg(x - 1, y);
    if (x < w - 1) enqueueIfBg(x + 1, y);
    if (y > 0) enqueueIfBg(x, y - 1);
    if (y < h - 1) enqueueIfBg(x, y + 1);
  }

  // Smooth continuous alpha ramp across transition distances (no jagged binary edges)
  for (let i = 0; i < w * h; i++) {
    if (!isBgRegion[i]) continue;
    const dist = colorDist(i);
    if (dist <= hardThreshold) {
      data[i * 4 + 3] = 0;
    } else {
      const t = (dist - hardThreshold) / (softThreshold - hardThreshold);
      // Smoothstep curve for silky strand transition
      const smooth = t * t * (3 - 2 * t);
      data[i * 4 + 3] = Math.round(smooth * 255);
    }
  }

  // Run full studio guided hair refinement + foreground color decontamination
  const radiusScale = Math.max(1, Math.round(Math.min(w, h) / 600));
  refinePortraitMatte(data, w, h, origRgb, {
    guidedRadius: Math.min(5, 2 + radiusScale),
    guidedEps: 0.0025,
    decontamRadius: Math.min(7, 3 + radiusScale),
    decontamStrength: 0.9,
    lowAlphaCutoff: 12,
    highAlphaLock: 246,
  });

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Extracts portrait foreground using @imgly/background-removal (isnet_fp16),
 * followed by guided hair-strand refinement and foreground color decontamination.
 */
export async function extractBackground(
  file: File,
  sourceImage: HTMLImageElement,
  onProgress?: (label: string) => void
): Promise<ExtractionResult> {
  try {
    const assets = resolveAiAssetPaths(getElectronDesktopBridge());
    const config: Config = {
      ...(assets.imglyPublicPath ? { publicPath: assets.imglyPublicPath } : {}),
      model: 'isnet_fp16',
      output: {
        format: 'image/png',
        quality: 1.0,
      },
      progress: (key: string, current: number, total: number) => {
        if (!onProgress) return;
        if (key.startsWith('fetch:') && total > 0) {
          const pct = Math.min(100, Math.round((current / total) * 100));
          onProgress(
            assets.isBundledOffline
              ? `Loading Offline Vision Transformer (${pct}%)...`
              : `Loading Vision Transformer (${pct}%)...`
          );
        } else if (key === 'compute:inference') {
          onProgress('WebGPU Interop: Running Vision Transformer...');
        }
      },
    };

    const resultBlob = await removeBackground(file, config);
    const extractedImg = await loadImageFromBlob(resultBlob);

    onProgress?.('Refining studio hair edges & color spill...');
    const refinedCanvas = applyStudioHairRefinement(extractedImg, sourceImage);

    return { canvas: refinedCanvas, usedFallback: false };
  } catch (err) {
    console.warn('Vision Transformer background removal failed, falling back to border matting:', err);
    onProgress?.('Using offline studio matting...');
    return {
      canvas: fallbackBorderMatting(sourceImage),
      usedFallback: true,
    };
  }
}
