import { preload, removeBackground, type Config } from '@imgly/background-removal';
import type { DetectedFaceMetrics } from '../types/visa';
import {
  applyHairBrushHistoryEntry,
  applyPreparedHairMatte,
  createHairBrushState,
  finalizeHairBrushHistoryEntry,
  paintHairBrushDab,
  prepareHairMatte,
  refinePortraitMatte,
  type FaceProtectionRegion,
  type HairBrushDabOptions,
  type HairBrushHistoryEntry,
  type HairBrushState,
  type HairBrushStrokeSession,
  type PreparedHairMatte,
} from '../utils/hairMattingRefiner';
import { getElectronDesktopBridge, resolveAiAssetPaths } from '../utils/runtimeAssets';

export interface HairMatteSurface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  imageData: ImageData | null;
  prepared: PreparedHairMatte;
  initialized: boolean;
  brushState: HairBrushState | null;
  undoStack: HairBrushHistoryEntry[];
  redoStack: HairBrushHistoryEntry[];
}

export interface ExtractionResult {
  canvas: HTMLCanvasElement;
  previewCanvas: HTMLCanvasElement;
  fullSurface: HairMatteSurface;
  previewSurface: HairMatteSurface;
  origRgb: Uint8ClampedArray;
  rawAlpha: Uint8ClampedArray;
  width: number;
  height: number;
  usedFallback: boolean;
}

const MAX_REFINEMENT_DIM = 2048;
const MAX_PREVIEW_MATTE_DIM = 768;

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
        onProgress(`Caching offline models (${pct}%)...`);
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

function computeWorkingDimensions(
  srcW: number,
  srcH: number,
  maxDim = MAX_REFINEMENT_DIM
): { w: number; h: number } {
  if (srcW <= maxDim && srcH <= maxDim) {
    return { w: srcW, h: srcH };
  }
  const scale = Math.min(maxDim / srcW, maxDim / srcH);
  return {
    w: Math.max(1, Math.round(srcW * scale)),
    h: Math.max(1, Math.round(srcH * scale)),
  };
}

const MAX_BRUSH_HISTORY_STEPS = 25;

function scaleFaceProtection(
  metrics: DetectedFaceMetrics | undefined,
  origW: number,
  origH: number,
  targetW: number,
  targetH: number
): FaceProtectionRegion | undefined {
  if (!metrics || !metrics.faceFound || origW <= 0 || origH <= 0) return undefined;
  const sx = targetW / origW;
  const sy = targetH / origH;
  return {
    eyeX: metrics.eyeX * sx,
    eyeY: metrics.eyeY * sy,
    chinY: metrics.chinY * sy,
    foreheadTopY: metrics.foreheadTopY !== undefined ? metrics.foreheadTopY * sy : undefined,
    faceCenterX: metrics.faceCenterX !== undefined ? metrics.faceCenterX * sx : undefined,
    faceWidth: metrics.faceWidth !== undefined ? metrics.faceWidth * sx : undefined,
    faceFound: true,
  };
}

/**
 * Updates a reusable HairMatteSurface directly from its precomputed sparse PreparedHairMatte
 * and preserves any non-destructive Refine Hair brush edits on top (< 3ms).
 */
export function applyPreparedMatteToSurface(
  surface: HairMatteSurface,
  edgeLevel = 50
): HTMLCanvasElement {
  const { canvas, ctx, prepared } = surface;
  if (!ctx) return canvas;

  if (!surface.imageData || surface.imageData.width !== prepared.width || surface.imageData.height !== prepared.height) {
    surface.imageData = ctx.createImageData(prepared.width, prepared.height);
    surface.initialized = false;
  }

  const firstPaint = !surface.initialized;
  applyPreparedHairMatte(prepared, surface.imageData.data, edgeLevel, firstPaint, surface.brushState);
  surface.initialized = true;

  if (firstPaint || surface.brushState !== null || prepared.dirtyW <= 0 || prepared.dirtyH <= 0) {
    ctx.putImageData(surface.imageData, 0, 0);
  } else {
    ctx.putImageData(
      surface.imageData,
      0,
      0,
      prepared.dirtyX,
      prepared.dirtyY,
      prepared.dirtyW,
      prepared.dirtyH
    );
  }
  return canvas;
}

/**
 * Paints an interpolated Photoshop-grade Refine Hair brush segment onto a HairMatteSurface
 * and uploads ONLY the changed bounding box to the canvas.
 */
export function paintBrushSegmentOnSurface(
  surface: HairMatteSurface,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radiusPx: number,
  options: HairBrushDabOptions,
  edgeLevel: number,
  session?: HairBrushStrokeSession
): boolean {
  const { ctx, prepared } = surface;
  if (!ctx) return false;

  if (!surface.imageData || surface.imageData.width !== prepared.width || surface.imageData.height !== prepared.height) {
    applyPreparedMatteToSurface(surface, edgeLevel);
  }
  if (!surface.imageData) return false;

  if (!surface.brushState) {
    surface.brushState = createHairBrushState(prepared.width, prepared.height);
  }

  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1.5, radiusPx * 0.24);
  const steps = Math.max(1, Math.ceil(dist / step));

  let minX = prepared.width;
  let minY = prepared.height;
  let maxX = -1;
  let maxY = -1;

  for (let s = 0; s <= steps; s++) {
    const frac = steps === 0 ? 1 : s / steps;
    const cx = x0 + dx * frac;
    const cy = y0 + dy * frac;
    const dirty = paintHairBrushDab(
      prepared,
      surface.imageData.data,
      surface.brushState,
      cx,
      cy,
      radiusPx,
      options,
      edgeLevel,
      session
    );
    if (dirty) {
      if (dirty.x < minX) minX = dirty.x;
      if (dirty.y < minY) minY = dirty.y;
      if (dirty.x + dirty.w - 1 > maxX) maxX = dirty.x + dirty.w - 1;
      if (dirty.y + dirty.h - 1 > maxY) maxY = dirty.y + dirty.h - 1;
    }
  }

  if (maxX < minX || maxY < minY) return false;
  ctx.putImageData(
    surface.imageData,
    0,
    0,
    minX,
    minY,
    maxX - minX + 1,
    maxY - minY + 1
  );
  return true;
}

/**
 * Commits a completed brush stroke session onto the surface's Undo stack (max 25 steps)
 * and clears the Redo stack.
 */
export function commitSurfaceBrushHistory(
  surface: HairMatteSurface,
  session: HairBrushStrokeSession
): boolean {
  if (!surface.brushState || session.backup.size === 0) return false;
  const entry = finalizeHairBrushHistoryEntry(
    surface.brushState,
    session,
    surface.prepared.width,
    surface.prepared.height
  );
  if (!entry) return false;

  surface.undoStack.push(entry);
  if (surface.undoStack.length > MAX_BRUSH_HISTORY_STEPS) {
    surface.undoStack.shift();
  }
  surface.redoStack = [];
  return true;
}

export function undoBrushOnSurface(surface: HairMatteSurface, edgeLevel: number): boolean {
  const entry = surface.undoStack.pop();
  if (!entry || !surface.brushState || !surface.imageData || !surface.ctx) return false;
  const dirty = applyHairBrushHistoryEntry(
    surface.prepared,
    surface.imageData.data,
    surface.brushState,
    entry,
    'undo',
    edgeLevel
  );
  surface.redoStack.push(entry);
  if (dirty.w > 0 && dirty.h > 0) {
    surface.ctx.putImageData(surface.imageData, 0, 0, dirty.x, dirty.y, dirty.w, dirty.h);
  }
  return true;
}

export function redoBrushOnSurface(surface: HairMatteSurface, edgeLevel: number): boolean {
  const entry = surface.redoStack.pop();
  if (!entry || !surface.brushState || !surface.imageData || !surface.ctx) return false;
  const dirty = applyHairBrushHistoryEntry(
    surface.prepared,
    surface.imageData.data,
    surface.brushState,
    entry,
    'redo',
    edgeLevel
  );
  surface.undoStack.push(entry);
  if (dirty.w > 0 && dirty.h > 0) {
    surface.ctx.putImageData(surface.imageData, 0, 0, dirty.x, dirty.y, dirty.w, dirty.h);
  }
  return true;
}

export function resetBrushOnSurface(surface: HairMatteSurface, edgeLevel: number): void {
  if (!surface.brushState && surface.undoStack.length === 0 && surface.redoStack.length === 0) return;
  surface.brushState = null;
  surface.undoStack = [];
  surface.redoStack = [];
  surface.initialized = false;
  applyPreparedMatteToSurface(surface, edgeLevel);
}

function createPreparedSurface(
  origRgb: Uint8ClampedArray,
  rawAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  edgeLevel: number,
  existingCanvas?: HTMLCanvasElement,
  faceProtection?: FaceProtectionRegion
): HairMatteSurface {
  const canvas = existingCanvas ?? document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const prepared = prepareHairMatte(origRgb, rawAlpha, width, height, { faceProtection });
  const surface: HairMatteSurface = {
    canvas,
    ctx,
    imageData: ctx ? ctx.createImageData(width, height) : null,
    prepared,
    initialized: false,
    brushState: null,
    undoStack: [],
    redoStack: [],
  };
  applyPreparedMatteToSurface(surface, edgeLevel);
  return surface;
}

function buildPreviewSurfaceFromFull(
  fullOrigRgb: Uint8ClampedArray,
  fullRawAlpha: Uint8ClampedArray,
  fullW: number,
  fullH: number,
  edgeLevel: number,
  fullSurface: HairMatteSurface,
  faceMetrics?: DetectedFaceMetrics,
  origW = fullW,
  origH = fullH
): HairMatteSurface {
  if (fullW <= MAX_PREVIEW_MATTE_DIM && fullH <= MAX_PREVIEW_MATTE_DIM) {
    return fullSurface;
  }

  const { w: pw, h: ph } = computeWorkingDimensions(fullW, fullH, MAX_PREVIEW_MATTE_DIM);

  const tmpSrc = document.createElement('canvas');
  tmpSrc.width = fullW;
  tmpSrc.height = fullH;
  const tmpSrcCtx = tmpSrc.getContext('2d');

  const tmpDst = document.createElement('canvas');
  tmpDst.width = pw;
  tmpDst.height = ph;
  const tmpDstCtx = tmpDst.getContext('2d', { willReadFrequently: true });

  if (!tmpSrcCtx || !tmpDstCtx) {
    return fullSurface;
  }

  const srcImgData = tmpSrcCtx.createImageData(fullW, fullH);
  const sData = srcImgData.data;
  const nFull = fullW * fullH;
  for (let i = 0; i < nFull; i++) {
    const o = i * 4;
    sData[o] = fullOrigRgb[o];
    sData[o + 1] = fullOrigRgb[o + 1];
    sData[o + 2] = fullOrigRgb[o + 2];
    sData[o + 3] = 255;
  }
  tmpSrcCtx.putImageData(srcImgData, 0, 0);

  tmpDstCtx.imageSmoothingEnabled = true;
  tmpDstCtx.imageSmoothingQuality = 'high';
  tmpDstCtx.drawImage(tmpSrc, 0, 0, pw, ph);
  const pOrigRgb = new Uint8ClampedArray(tmpDstCtx.getImageData(0, 0, pw, ph).data);

  for (let i = 0; i < nFull; i++) {
    const o = i * 4;
    const a = fullRawAlpha[i];
    sData[o] = a;
    sData[o + 1] = a;
    sData[o + 2] = a;
    sData[o + 3] = 255;
  }
  tmpSrcCtx.putImageData(srcImgData, 0, 0);
  tmpDstCtx.clearRect(0, 0, pw, ph);
  tmpDstCtx.drawImage(tmpSrc, 0, 0, pw, ph);
  const pAlphaRgba = tmpDstCtx.getImageData(0, 0, pw, ph).data;
  const pRawAlpha = new Uint8ClampedArray(pw * ph);
  for (let i = 0; i < pRawAlpha.length; i++) {
    pRawAlpha[i] = pAlphaRgba[i * 4];
  }

  const previewProtection = scaleFaceProtection(faceMetrics, origW, origH, pw, ph);
  return createPreparedSurface(pOrigRgb, pRawAlpha, pw, ph, edgeLevel, undefined, previewProtection);
}

/**
 * Re-runs Hair Matting Refiner v2 directly on a cached (origRgb, rawAlpha) pair.
 */
export function refineCachedMatteToCanvas(
  targetCanvas: HTMLCanvasElement,
  origRgb: Uint8ClampedArray,
  rawAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  edgeLevel = 50
): HTMLCanvasElement {
  if (targetCanvas.width !== width) targetCanvas.width = width;
  if (targetCanvas.height !== height) targetCanvas.height = height;
  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return targetCanvas;

  const imgData = ctx.createImageData(width, height);
  const out = imgData.data;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[o] = origRgb[o];
    out[o + 1] = origRgb[o + 1];
    out[o + 2] = origRgb[o + 2];
    out[o + 3] = rawAlpha[i];
  }

  const radiusScale = Math.max(1, Math.round(Math.min(width, height) / 600));
  const t = Math.max(0, Math.min(1, edgeLevel / 100));
  refinePortraitMatte(out, width, height, origRgb, {
    edgeLevel,
    guidedRadius: Math.min(6, Math.round(2 + radiusScale + t * 1.5)),
    decontamRadius: Math.min(8, 3 + radiusScale),
  });

  ctx.putImageData(imgData, 0, 0);
  return targetCanvas;
}

/**
 * Extracts raw neural alpha + high-res original RGB at working resolution and precomputes
 * both full-resolution and preview-scale PreparedHairMatte surfaces.
 */
function buildRefinedMatteFromNeural(
  extractedImg: HTMLImageElement,
  sourceImage: HTMLImageElement,
  edgeLevel: number,
  faceMetrics?: DetectedFaceMetrics
): ExtractionResult {
  const origW = sourceImage.naturalWidth || sourceImage.width;
  const origH = sourceImage.naturalHeight || sourceImage.height;
  const rawW = extractedImg.naturalWidth || extractedImg.width;
  const rawH = extractedImg.naturalHeight || extractedImg.height;
  const { w, h } = computeWorkingDimensions(rawW, rawH);

  const matteCanvas = document.createElement('canvas');
  matteCanvas.width = w;
  matteCanvas.height = h;
  const matteCtx = matteCanvas.getContext('2d', { willReadFrequently: true });

  const origCanvas = document.createElement('canvas');
  origCanvas.width = w;
  origCanvas.height = h;
  const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });

  const n = w * h;
  const rawAlpha = new Uint8ClampedArray(n);
  let origRgb = new Uint8ClampedArray(n * 4);

  if (matteCtx) {
    matteCtx.imageSmoothingEnabled = true;
    matteCtx.imageSmoothingQuality = 'high';
    matteCtx.drawImage(extractedImg, 0, 0, w, h);
    const neuralRgba = matteCtx.getImageData(0, 0, w, h).data;
    for (let i = 0; i < n; i++) {
      rawAlpha[i] = neuralRgba[i * 4 + 3];
    }
    if (!origCtx) {
      origRgb = new Uint8ClampedArray(neuralRgba);
    }
  }

  if (origCtx) {
    origCtx.imageSmoothingEnabled = true;
    origCtx.imageSmoothingQuality = 'high';
    origCtx.drawImage(sourceImage, 0, 0, w, h);
    origRgb = new Uint8ClampedArray(origCtx.getImageData(0, 0, w, h).data);
  }

  const fullProtection = scaleFaceProtection(faceMetrics, origW, origH, w, h);
  const fullSurface = createPreparedSurface(
    origRgb,
    rawAlpha,
    w,
    h,
    edgeLevel,
    matteCanvas,
    fullProtection
  );
  const previewSurface = buildPreviewSurfaceFromFull(
    origRgb,
    rawAlpha,
    w,
    h,
    edgeLevel,
    fullSurface,
    faceMetrics,
    origW,
    origH
  );

  return {
    canvas: fullSurface.canvas,
    previewCanvas: previewSurface.canvas,
    fullSurface,
    previewSurface,
    origRgb,
    rawAlpha,
    width: w,
    height: h,
    usedFallback: false,
  };
}

/**
 * Soft-edge offline fallback matting if the neural model cannot be loaded.
 */
function fallbackBorderMatting(
  source: HTMLImageElement,
  edgeLevel: number,
  faceMetrics?: DetectedFaceMetrics
): ExtractionResult {
  const rawW = source.naturalWidth || source.width;
  const rawH = source.naturalHeight || source.height;
  const { w, h } = computeWorkingDimensions(rawW, rawH);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const n = w * h;
  if (!ctx) {
    const emptyRgb = new Uint8ClampedArray(n * 4);
    const emptyAlpha = new Uint8ClampedArray(n).fill(255);
    const fullSurface = createPreparedSurface(emptyRgb, emptyAlpha, w, h, edgeLevel, canvas);
    return {
      canvas: fullSurface.canvas,
      previewCanvas: fullSurface.canvas,
      fullSurface,
      previewSurface: fullSurface,
      origRgb: emptyRgb,
      rawAlpha: emptyAlpha,
      width: w,
      height: h,
      usedFallback: true,
    };
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const origRgb = new Uint8ClampedArray(data);
  const rawAlpha = new Uint8ClampedArray(n).fill(255);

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

  const visited = new Uint8Array(n);
  const isBgRegion = new Uint8Array(n);
  const softThreshold = 68;
  const hardThreshold = 34;
  const queue = new Int32Array(n);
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

  for (let i = 0; i < n; i++) {
    if (!isBgRegion[i]) continue;
    const dist = colorDist(i);
    if (dist <= hardThreshold) {
      rawAlpha[i] = 0;
    } else {
      const t = (dist - hardThreshold) / (softThreshold - hardThreshold);
      const smooth = t * t * (3 - 2 * t);
      rawAlpha[i] = Math.round(smooth * 255);
    }
  }

  const fullProtection = scaleFaceProtection(faceMetrics, rawW, rawH, w, h);
  const fullSurface = createPreparedSurface(
    origRgb,
    rawAlpha,
    w,
    h,
    edgeLevel,
    canvas,
    fullProtection
  );
  const previewSurface = buildPreviewSurfaceFromFull(
    origRgb,
    rawAlpha,
    w,
    h,
    edgeLevel,
    fullSurface,
    faceMetrics,
    rawW,
    rawH
  );
  return {
    canvas: fullSurface.canvas,
    previewCanvas: previewSurface.canvas,
    fullSurface,
    previewSurface,
    origRgb,
    rawAlpha,
    width: w,
    height: h,
    usedFallback: true,
  };
}

/**
 * Extracts portrait foreground using @imgly/background-removal (isnet_fp16),
 * caches the raw neural matte + high-res original RGB, and applies Deep Hair-Gap Matting (v3).
 */
export async function extractBackground(
  file: File,
  sourceImage: HTMLImageElement,
  onProgress?: (label: string) => void,
  edgeLevel = 50,
  faceMetricsPromise?: Promise<DetectedFaceMetrics>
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
          onProgress(`Loading background model (${pct}%)...`);
        } else if (key === 'compute:inference') {
          onProgress('Removing background...');
        }
      },
    };

    const resultBlob = await removeBackground(file, config);
    const extractedImg = await loadImageFromBlob(resultBlob);
    const faceMetrics = faceMetricsPromise ? await faceMetricsPromise.catch(() => undefined) : undefined;

    onProgress?.('Refining hair edges...');
    return buildRefinedMatteFromNeural(extractedImg, sourceImage, edgeLevel, faceMetrics);
  } catch (err) {
    console.warn('Background removal model unavailable, falling back to border matting:', err);
    onProgress?.('Removing background...');
    const faceMetrics = faceMetricsPromise ? await faceMetricsPromise.catch(() => undefined) : undefined;
    return fallbackBorderMatting(sourceImage, edgeLevel, faceMetrics);
  }
}
