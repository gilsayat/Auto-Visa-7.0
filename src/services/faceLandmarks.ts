import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { DetectedFaceMetrics } from '../types/visa';
import { getElectronDesktopBridge, resolveAiAssetPaths } from '../utils/runtimeAssets';

let landmarkerPromise: Promise<FaceLandmarker | null> | null = null;

// MediaPipe's Emscripten WASM build writes C++ "INFO: Created TensorFlow Lite XNNPACK delegate for CPU."
// to stderr, which Emscripten maps to console.error. Redirect only those benign INFO lines to console.info.
let activeMediaPipeCalls = 0;
let originalConsoleError: typeof console.error | null = null;

function isBenignTfliteInfoLog(args: unknown[]): boolean {
  if (args.length === 0 || typeof args[0] !== 'string') return false;
  const msg = args[0];
  return (
    msg.startsWith('INFO: Created TensorFlow Lite') ||
    msg.startsWith('INFO: Initialized TensorFlow Lite') ||
    (msg.startsWith('INFO:') && msg.includes('TensorFlow Lite'))
  );
}

function enterMediaPipeLogFilter(): void {
  if (activeMediaPipeCalls === 0) {
    originalConsoleError = console.error;
    const origErr = originalConsoleError;
    console.error = (...args: unknown[]) => {
      if (isBenignTfliteInfoLog(args)) {
        console.info(...args);
        return;
      }
      origErr.apply(console, args);
    };
  }
  activeMediaPipeCalls++;
}

function exitMediaPipeLogFilter(): void {
  activeMediaPipeCalls = Math.max(0, activeMediaPipeCalls - 1);
  if (activeMediaPipeCalls === 0 && originalConsoleError) {
    console.error = originalConsoleError;
    originalConsoleError = null;
  }
}

export async function preloadFaceLandmarker(): Promise<boolean> {
  const lm = await getFaceLandmarker();
  return lm !== null;
}

async function getFaceLandmarker(): Promise<FaceLandmarker | null> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      enterMediaPipeLogFilter();
      try {
        const assets = resolveAiAssetPaths(getElectronDesktopBridge());
        const vision = await FilesetResolver.forVisionTasks(assets.mediapipeWasmBase);
        return await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: assets.mediapipeModelPath,
            delegate: 'CPU',
          },
          runningMode: 'IMAGE',
          numFaces: 3,
          minFaceDetectionConfidence: 0.35,
          minFacePresenceConfidence: 0.35,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
        });
      } catch (err) {
        console.warn('MediaPipe FaceLandmarker unavailable, using geometric fallback:', err);
        return null;
      } finally {
        exitMediaPipeLogFilter();
      }
    })();
  }
  return landmarkerPromise;
}

// MediaPipe 468-landmark indices matching eye, nose bridge, forehead top, cheek contour, and chin geometry
const LEFT_EYE_INDICES = [33, 160, 158, 133, 153, 144];
const RIGHT_EYE_INDICES = [362, 385, 387, 263, 373, 380];
const NOSE_BRIDGE_INDEX = 168;
const FOREHEAD_TOP_INDEX = 10;
const CHIN_INDEX = 152;
const LEFT_CHEEK_CONTOUR_INDEX = 234;
const RIGHT_CHEEK_CONTOUR_INDEX = 454;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function getSourceDimensions(source: HTMLImageElement | HTMLCanvasElement): { width: number; height: number } {
  if (source instanceof HTMLImageElement) {
    return {
      width: source.naturalWidth || source.width,
      height: source.naturalHeight || source.height,
    };
  }
  return { width: source.width, height: source.height };
}

function createProxyCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  maxDim: number,
  fillWhiteBg: boolean
): HTMLCanvasElement {
  const { width: srcW, height: srcH } = getSourceDimensions(source);
  const scale = srcW <= maxDim && srcH <= maxDim ? 1 : Math.min(maxDim / srcW, maxDim / srcH);
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    if (fillWhiteBg) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
  }
  return c;
}

/**
 * Detects facial landmarks (eyes, nose bridge, forehead, cheek contour, chin, eye slope)
 * on the portrait image or extracted foreground canvas for Auto-Snap framing.
 */
export async function detectFaceMetrics(
  source: HTMLImageElement | HTMLCanvasElement,
  options?: { fillWhiteBg?: boolean }
): Promise<DetectedFaceMetrics> {
  const { width: origW, height: origH } = getSourceDimensions(source);
  const fillWhiteBg = options?.fillWhiteBg ?? false;

  try {
    const landmarker = await getFaceLandmarker();
    if (landmarker) {
      const proxy = createProxyCanvas(source, 1280, fillWhiteBg);
      enterMediaPipeLogFilter();
      let result;
      try {
        result = landmarker.detect(proxy);
      } finally {
        exitMediaPipeLogFilter();
      }

      if (result.faceLandmarks && result.faceLandmarks.length > 0) {
        // Select largest face by bounding box area
        let bestFace = result.faceLandmarks[0];
        let bestArea = -1;
        for (const lm of result.faceLandmarks) {
          let minX = 1,
            maxX = 0,
            minY = 1,
            maxY = 0;
          for (const pt of lm) {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          const area = (maxX - minX) * (maxY - minY);
          if (area > bestArea) {
            bestArea = area;
            bestFace = lm;
          }
        }

        let lX = 0,
          lY = 0,
          rX = 0,
          rY = 0;
        for (const i of LEFT_EYE_INDICES) {
          lX += bestFace[i].x * origW;
          lY += bestFace[i].y * origH;
        }
        for (const i of RIGHT_EYE_INDICES) {
          rX += bestFace[i].x * origW;
          rY += bestFace[i].y * origH;
        }

        const avgLeftX = lX / LEFT_EYE_INDICES.length;
        const avgLeftY = lY / LEFT_EYE_INDICES.length;
        const avgRightX = rX / RIGHT_EYE_INDICES.length;
        const avgRightY = rY / RIGHT_EYE_INDICES.length;

        const noseX = bestFace[NOSE_BRIDGE_INDEX].x * origW;
        const chinY = bestFace[CHIN_INDEX].y * origH;
        const foreheadTopX = bestFace[FOREHEAD_TOP_INDEX].x * origW;
        const foreheadTopY = bestFace[FOREHEAD_TOP_INDEX].y * origH;
        const leftCheekX = bestFace[LEFT_CHEEK_CONTOUR_INDEX].x * origW;
        const rightCheekX = bestFace[RIGHT_CHEEK_CONTOUR_INDEX].x * origW;

        const eyeX = ((avgLeftX + avgRightX) / 2 + noseX) / 2;
        const eyeY = (avgLeftY + avgRightY) / 2;
        const contourCenterX = (leftCheekX + rightCheekX) / 2;
        const faceCenterX = eyeX * 0.7 + contourCenterX * 0.3;
        const faceWidth = Math.abs(rightCheekX - leftCheekX);

        // Ensure left eye is smaller X so angle is normalized regardless of viewer vs subject orientation
        const leftPt = avgLeftX <= avgRightX ? { x: avgLeftX, y: avgLeftY } : { x: avgRightX, y: avgRightY };
        const rightPt = avgLeftX <= avgRightX ? { x: avgRightX, y: avgRightY } : { x: avgLeftX, y: avgLeftY };

        const detectedEyeSlopeDeg = Math.atan2(rightPt.y - leftPt.y, rightPt.x - leftPt.x) * (180 / Math.PI);
        const autoTiltDeg = clamp(-detectedEyeSlopeDeg, -15, 15);

        return {
          eyeX,
          eyeY,
          chinY,
          foreheadTopX,
          foreheadTopY,
          faceCenterX,
          faceWidth,
          detectedEyeSlopeDeg,
          autoTiltDeg,
          faceFound: true,
        };
      }
    }
  } catch (err) {
    console.warn('Face landmark detection error, falling back to default portrait geometry:', err);
  }

  return {
    eyeX: origW / 2,
    eyeY: origH * 0.4,
    chinY: origH * 0.65,
    faceCenterX: origW / 2,
    detectedEyeSlopeDeg: 0,
    autoTiltDeg: 0,
    faceFound: false,
  };
}
