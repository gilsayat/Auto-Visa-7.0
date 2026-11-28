import {
  PrintLayout,
  type ComplianceReport,
  type ProcessingRequest,
} from '../types/visa';

export interface MasterGeometry {
  eyeX: number;
  eyeY: number;
  hairTopY: number;
  chinY: number;
  detectedEyeSlopeDeg: number;
  autoTiltDeg: number;
  sourceHeight: number;
}

export interface TransformParams {
  scale: number;
  targetEyeYOnCanvas: number;
  panXPx: number;
  panYPx: number;
  totalTiltDeg: number;
}

export interface SheetMetrics {
  widthPx: number;
  heightPx: number;
  cols: number;
  rows: number;
  gutterPx: number;
  startX: number;
  startY: number;
  tileSizePx: number;
  inchesLabel: string;
  photoCount: number;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function computeTransformParams(
  geometry: MasterGeometry,
  req: ProcessingRequest,
  targetSize: number
): TransformParams {
  let rawHeadHeight = Math.trunc(geometry.chinY - geometry.hairTopY);
  if (rawHeadHeight <= 20) {
    rawHeadHeight = Math.trunc((geometry.sourceHeight || targetSize) * 0.5);
  }

  const baseScale = (targetSize * 0.58) / rawHeadHeight;
  const scale = baseScale * (1.0 + req.zoomOffset / 100);

  const targetEyeYOnCanvas = targetSize * 0.375;
  const panXPx = req.panX * (targetSize * 0.01);
  const panYPx = req.panY * (targetSize * 0.01);
  const totalTiltDeg = geometry.autoTiltDeg + req.tilt;

  return { scale, targetEyeYOnCanvas, panXPx, panYPx, totalTiltDeg };
}

export function computeComplianceReport(
  geometry: MasterGeometry,
  req: ProcessingRequest
): ComplianceReport {
  const targetSize = 600;
  const t = computeTransformParams(geometry, req, targetSize);
  const rad = (t.totalTiltDeg * Math.PI) / 180.0;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const transformPoint = (x: number, y: number) => {
    const dx = (x - geometry.eyeX) * t.scale;
    const dy = (y - geometry.eyeY) * t.scale;
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    return {
      x: targetSize / 2 + t.panXPx + rx,
      y: t.targetEyeYOnCanvas + t.panYPx + ry,
    };
  };

  const eyePt = transformPoint(geometry.eyeX, geometry.eyeY);
  const hairPt = transformPoint(geometry.eyeX, geometry.hairTopY);
  const chinPt = transformPoint(geometry.eyeX, geometry.chinY);

  const headHeightFrac = Math.max(0, (chinPt.y - hairPt.y) / targetSize);
  const headHeightPct = headHeightFrac * 100;
  const headHeightIn = headHeightFrac * 2.0;
  const headPass = headHeightPct >= 50.0 && headHeightPct <= 69.0;

  const eyeFromBottomFrac = 1.0 - eyePt.y / targetSize;
  const eyeFromBottomPct = eyeFromBottomFrac * 100;
  const eyeFromBottomIn = eyeFromBottomFrac * 2.0;
  const eyePass = eyeFromBottomPct >= 56.0 && eyeFromBottomPct <= 69.0;

  const centerOffsetPct = (eyePt.x / targetSize - 0.5) * 100;
  const centerPass = Math.abs(centerOffsetPct) <= 3.5;

  const effectiveTiltDeg = geometry.detectedEyeSlopeDeg + t.totalTiltDeg;
  const tiltPass = Math.abs(effectiveTiltDeg) <= 2.0;

  return {
    headHeight: {
      label: 'Head Height',
      valueText: `${headHeightPct.toFixed(1)}% (${headHeightIn.toFixed(2)} in)`,
      pass: headPass,
    },
    eyeLevel: {
      label: 'Eye Level',
      valueText: `${eyeFromBottomPct.toFixed(1)}% (${eyeFromBottomIn.toFixed(2)} in)`,
      pass: eyePass,
    },
    centering: {
      label: 'Centering',
      valueText: `${centerOffsetPct.toFixed(1)}%`,
      pass: centerPass,
    },
    headTilt: {
      label: 'Head Level',
      valueText: `${effectiveTiltDeg.toFixed(1)}°`,
      pass: tiltPass,
    },
    overallPass: headPass && eyePass && centerPass && tiltPass,
  };
}

export function getSheetMetrics(layout: PrintLayout, dpi = 600): SheetMetrics {
  const tileSizePx = 2 * dpi;
  const gutterPx = 30;

  if (layout === PrintLayout.Digital2x2) {
    return {
      widthPx: tileSizePx,
      heightPx: tileSizePx,
      cols: 1,
      rows: 1,
      gutterPx: 0,
      startX: 0,
      startY: 0,
      tileSizePx,
      inchesLabel: '2×2"',
      photoCount: 1,
    };
  }

  let widthPx = 4 * dpi;
  let heightPx = 6 * dpi;
  const cols = 2;
  let rows = 3;
  let inchesLabel = '4×6"';

  if (layout === PrintLayout.Print4x8) {
    heightPx = 8 * dpi;
    rows = 4;
    inchesLabel = '4×8"';
  } else if (layout === PrintLayout.Print5x10) {
    widthPx = 5 * dpi;
    heightPx = 10 * dpi;
    rows = 4;
    inchesLabel = '5×10"';
  }

  const startX = Math.floor((widthPx - (cols * tileSizePx + (cols - 1) * gutterPx)) / 2);
  const startY = Math.floor((heightPx - (rows * tileSizePx + (rows - 1) * gutterPx)) / 2);

  return {
    widthPx,
    heightPx,
    cols,
    rows,
    gutterPx,
    startX,
    startY,
    tileSizePx,
    inchesLabel,
    photoCount: cols * rows,
  };
}

export function patchJpegDpiBytes(bytes: Uint8Array, dpi: number): Uint8Array {
  if (
    bytes.length > 18 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[3] === 0xe0 &&
    bytes[6] === 0x4a &&
    bytes[7] === 0x46 &&
    bytes[8] === 0x49 &&
    bytes[9] === 0x46 &&
    bytes[10] === 0x00
  ) {
    bytes[13] = 1;
    bytes[14] = (dpi >> 8) & 0xff;
    bytes[15] = dpi & 0xff;
    bytes[16] = (dpi >> 8) & 0xff;
    bytes[17] = dpi & 0xff;
  }
  return bytes;
}
