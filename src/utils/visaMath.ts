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
  faceCenterX?: number;
  foreheadTopY?: number;
  detectedEyeSlopeDeg: number;
  autoTiltDeg: number;
  sourceWidth?: number;
  sourceHeight: number;
}

export interface AutoSnapResult {
  panX: number;
  panY: number;
  zoomOffset: number;
  tilt: number;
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

/**
 * Exact inverse of the 2D canvas render transform: maps a point (canvasX, canvasY)
 * in [0..targetSize] viewport space back into source-matte pixel coordinates (mx, my)
 * and returns the current render scale so screen-space brush diameters map accurately
 * at any pan, zoom, or head tilt.
 */
export function canvasPointToMattePoint(
  canvasX: number,
  canvasY: number,
  geometry: MasterGeometry,
  req: ProcessingRequest,
  targetSize: number
): { mx: number; my: number; scale: number } {
  const t = computeTransformParams(geometry, req, targetSize);
  const rx = canvasX - (targetSize / 2 + t.panXPx);
  const ry = canvasY - (t.targetEyeYOnCanvas + t.panYPx);
  const invRad = (-t.totalTiltDeg * Math.PI) / 180;
  const cos = Math.cos(invRad);
  const sin = Math.sin(invRad);
  const dx = rx * cos - ry * sin;
  const dy = rx * sin + ry * cos;
  const safeScale = Math.max(1e-5, t.scale);
  return {
    mx: geometry.eyeX + dx / safeScale,
    my: geometry.eyeY + dy / safeScale,
    scale: safeScale,
  };
}

/**
 * Automatically calculates optimal pan, zoom, and residual tilt from face-landmark
 * geometry so head size (1"–1 3/8" / 50–69%), eye level (56–69% from bottom),
 * crown headroom, chin baseline, centering (±3.5%), and head level (±2.0°) all pass
 * U.S. Visa 2x2" requirements immediately on image load.
 */
export function computeAutoSnapParams(geometry: MasterGeometry): AutoSnapResult {
  const targetSize = 600;
  const pxPerPct = targetSize * 0.01; // 6px per 1%

  // 1. Level residual eye slope beyond autoTiltDeg's ±15° clamp
  const residualTilt = clamp(-geometry.detectedEyeSlopeDeg - geometry.autoTiltDeg, -10, 10);
  const totalTiltDeg = geometry.autoTiltDeg + residualTilt;
  const rad = (totalTiltDeg * Math.PI) / 180.0;
  const cosAbs = Math.max(0.5, Math.abs(Math.cos(rad)));

  // 2. Compute raw vertical head spans relative to eye line
  let rawHeadHeight = Math.trunc(geometry.chinY - geometry.hairTopY);
  if (rawHeadHeight <= 20) {
    rawHeadHeight = Math.trunc((geometry.sourceHeight || targetSize) * 0.5);
  }
  const baseScale = (targetSize * 0.58) / rawHeadHeight;

  const actualHeadSpan = Math.max(20, geometry.chinY - geometry.hairTopY);
  const eyeToHair = Math.max(1, geometry.eyeY - geometry.hairTopY);
  const eyeToChin = Math.max(1, geometry.chinY - geometry.eyeY);
  const spanTotal = eyeToHair + eyeToChin;
  const hairRatio = clamp(eyeToHair / spanTotal, 0.25, 0.75);
  const chinRatio = 1.0 - hairRatio;

  // 3. Jointly optimize head height (50–69%, ideal 59.5% = 357px = 1.19") so both
  //    eye level (194–256px, inside legal 186–264px) and crown band (44–146px, inside 38–150px) fit cleanly
  const eyeMinSafe = 194; // 67.7% from bottom (legal max 69%)
  const eyeMaxSafe = 256; // 57.3% from bottom (legal min 56%)
  const crownMinSafe = 44; // 6px below MAX 1 3/8" line (y=38)
  const crownMaxSafe = 146; // 4px above MIN 1" line (y=150)
  const chinMaxSafe = 472; // comfortably above bottom edge, near y=450 chin baseline

  const idealHeadPx = targetSize * 0.595; // 357px (1.19 in / 30.2 mm)
  const maxHeadForHair = (eyeMaxSafe - crownMinSafe) / hairRatio;
  const maxHeadForChin = (chinMaxSafe - eyeMinSafe) / chinRatio;
  const targetHeadPx = clamp(
    Math.min(idealHeadPx, maxHeadForHair, maxHeadForChin),
    targetSize * 0.54,
    targetSize * 0.64
  );

  // Compensate for cos(tilt) vertical foreshortening so rendered head height matches targetHeadPx
  const desiredScale = targetHeadPx / (actualHeadSpan * cosAbs);
  const zoomOffset = clamp((desiredScale / baseScale - 1.0) * 100, -40, 80);
  const effectiveScale = baseScale * (1.0 + zoomOffset / 100);

  // 4. Solve optimal eye Y (panY) inside the intersection of eye-zone, crown-band, and chin bounds
  const hairDistPx = eyeToHair * effectiveScale * cosAbs;
  const chinDistPx = eyeToChin * effectiveScale * cosAbs;

  const feasibleEyeMin = Math.max(eyeMinSafe, crownMinSafe + hairDistPx);
  const feasibleEyeMax = Math.min(eyeMaxSafe, crownMaxSafe + hairDistPx, chinMaxSafe - chinDistPx);

  const defaultEyeY = targetSize * 0.375; // 225px (62.5% from bottom)
  const chinAlignedEyeY = 450 - chinDistPx;
  const preferredEyeY = defaultEyeY * 0.65 + chinAlignedEyeY * 0.35;

  let finalEyeY: number;
  if (feasibleEyeMin <= feasibleEyeMax) {
    finalEyeY = clamp(preferredEyeY, feasibleEyeMin, feasibleEyeMax);
  } else {
    // Preserve strict eye-level compliance while getting as close as possible to crown margin
    finalEyeY = clamp(crownMinSafe + hairDistPx, eyeMinSafe, eyeMaxSafe);
  }

  const panY = clamp((finalEyeY - defaultEyeY) / pxPerPct, -35, 35);

  // 5. Center holistic face contour horizontally while keeping eye midpoint strictly within ±2.5%
  let panX = 0;
  if (typeof geometry.faceCenterX === 'number' && Number.isFinite(geometry.faceCenterX)) {
    const faceOffsetPx = (geometry.faceCenterX - geometry.eyeX) * effectiveScale * cosAbs;
    panX = clamp(-faceOffsetPx / pxPerPct, -2.5, 2.5);
  }

  return {
    panX: Number(panX.toFixed(2)),
    panY: Number(panY.toFixed(2)),
    zoomOffset: Number(zoomOffset.toFixed(2)),
    tilt: Number(residualTilt.toFixed(2)),
  };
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
