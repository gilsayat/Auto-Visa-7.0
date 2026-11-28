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

// MediaPipe 468-landmark indices matching Dlib 68-point eye, nose bridge, and chin geometry
const LEFT_EYE_INDICES = [33, 160, 158, 133, 153, 144];
const RIGHT_EYE_INDICES = [362, 385, 387, 263, 373, 380];
const NOSE_BRIDGE_INDEX = 168;
const CHIN_INDEX = 152;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function createProxyCanvas(source: HTMLImageElement, maxDim: number): { canvas: HTMLCanvasElement; ratio: number } {
  const srcW = source.naturalWidth || source.width;
  const srcH = source.naturalHeight || source.height;
  if (srcW <= maxDim && srcH <= maxDim) {
    const c = document.createElement('canvas');
    c.width = srcW;
    c.height = srcH;
    const ctx = c.getContext('2d');
    ctx?.drawImage(source, 0, 0);
    return { canvas: c, ratio: 1 };
  }

  const scale = Math.min(maxDim / srcW, maxDim / srcH);
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
  }
  return { canvas: c, ratio: srcW / w };
}

/**
 * Detects facial landmarks (eyes, nose bridge, chin, eye slope) on the original portrait,
 * replicating VisaPhotoProcessor.cs Dlib landmark math.
 */
export async function detectFaceMetrics(originalImage: HTMLImageElement): Promise<DetectedFaceMetrics> {
  const origW = originalImage.naturalWidth || originalImage.width;
  const origH = originalImage.naturalHeight || originalImage.height;

  try {
    const landmarker = await getFaceLandmarker();
    if (landmarker) {
      const { canvas: proxy } = createProxyCanvas(originalImage, 800);
      enterMediaPipeLogFilter();
      let result;
      try {
        result = landmarker.detect(proxy);
      } finally {
        exitMediaPipeLogFilter();
      }

      if (result.faceLandmarks && result.faceLandmarks.length > 0) {
        // Select largest face by bounding box area (matching Dlib OrderByDescending(r => r.Width * r.Height))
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

        const eyeX = ((avgLeftX + avgRightX) / 2 + noseX) / 2;
        const eyeY = (avgLeftY + avgRightY) / 2;

        // Ensure left eye is smaller X so angle is normalized regardless of viewer vs subject orientation
        const leftPt = avgLeftX <= avgRightX ? { x: avgLeftX, y: avgLeftY } : { x: avgRightX, y: avgRightY };
        const rightPt = avgLeftX <= avgRightX ? { x: avgRightX, y: avgRightY } : { x: avgLeftX, y: avgLeftY };

        const detectedEyeSlopeDeg = Math.atan2(rightPt.y - leftPt.y, rightPt.x - leftPt.x) * (180 / Math.PI);
        const autoTiltDeg = clamp(-detectedEyeSlopeDeg, -15, 15);

        return {
          eyeX,
          eyeY,
          chinY,
          detectedEyeSlopeDeg,
          autoTiltDeg,
          faceFound: true,
        };
      }
    }
  } catch (err) {
    console.warn('Face landmark detection error, falling back to default portrait geometry:', err);
  }

  // Exact fallback from VisaPhotoProcessor.cs lines 110-117
  return {
    eyeX: origW / 2,
    eyeY: origH * 0.4,
    chinY: origH * 0.65,
    detectedEyeSlopeDeg: 0,
    autoTiltDeg: 0,
    faceFound: false,
  };
}
