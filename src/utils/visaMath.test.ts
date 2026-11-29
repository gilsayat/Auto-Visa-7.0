import test from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundColorOption, PrintLayout, type ProcessingRequest } from '../types/visa';
import {
  canvasPointToMattePoint,
  computeAutoSnapParams,
  computeComplianceReport,
  computeTransformParams,
  getSheetMetrics,
  patchJpegDpiBytes,
  type MasterGeometry,
} from './visaMath';

const baseGeometry: MasterGeometry = {
  eyeX: 500,
  eyeY: 400,
  hairTopY: 220,
  chinY: 620,
  detectedEyeSlopeDeg: 2.5,
  autoTiltDeg: -2.5,
  sourceHeight: 1000,
};

const defaultReq: ProcessingRequest = {
  layout: PrintLayout.Print4x6,
  bgColor: BackgroundColorOption.White,
  tilt: 0,
  zoomOffset: 0,
  panX: 0,
  panY: 0,
};

test('computeTransformParams calculates base 58% head scale and offsets', () => {
  const params = computeTransformParams(baseGeometry, defaultReq, 600);
  assert.ok(Math.abs(params.scale - 0.87) < 1e-6);
  assert.equal(params.targetEyeYOnCanvas, 225);
  assert.equal(params.panXPx, 0);
  assert.equal(params.panYPx, 0);
  assert.equal(params.totalTiltDeg, -2.5);
});

test('computeTransformParams falls back to 50% sourceHeight when head height is tiny', () => {
  const tinyHead: MasterGeometry = { ...baseGeometry, hairTopY: 400, chinY: 410 };
  const params = computeTransformParams(tinyHead, defaultReq, 600);
  assert.ok(Math.abs(params.scale - 0.696) < 1e-6);
});

test('computeComplianceReport passes on auto-cropped neutral portrait', () => {
  const report = computeComplianceReport(baseGeometry, defaultReq);
  assert.equal(report.headHeight.pass, true);
  assert.equal(report.eyeLevel.pass, true);
  assert.equal(report.centering.pass, true);
  assert.equal(report.headTilt.pass, true);
  assert.equal(report.overallPass, true);
});

test('computeComplianceReport flags ADJUST when zoomed too far, panned off-center, or tilted', () => {
  const badReq: ProcessingRequest = {
    ...defaultReq,
    zoomOffset: 35,
    panX: 12,
    tilt: 6,
  };
  const report = computeComplianceReport(baseGeometry, badReq);
  assert.equal(report.headHeight.pass, false);
  assert.equal(report.centering.pass, false);
  assert.equal(report.headTilt.pass, false);
  assert.equal(report.overallPass, false);
});

test('computeAutoSnapParams optimizes pan and zoom for tall-hair and short-hair portraits within US Visa 2x2 bounds', () => {
  const tallHair: MasterGeometry = {
    eyeX: 1120,
    eyeY: 620,
    hairTopY: 320, // eyeToHair = 300 (60% of 500px head)
    chinY: 820, // eyeToChin = 200 (40% of 500px head)
    faceCenterX: 1135,
    detectedEyeSlopeDeg: 3.0,
    autoTiltDeg: -3.0,
    sourceWidth: 1800,
    sourceHeight: 1600,
  };
  const snapTall = computeAutoSnapParams(tallHair);
  const reportTall = computeComplianceReport(tallHair, { ...defaultReq, ...snapTall });
  assert.equal(reportTall.overallPass, true);
  // Crown should not clip above MAX 1 3/8" boundary (y = 38 on 600px canvas)
  const tTall = computeTransformParams(tallHair, { ...defaultReq, ...snapTall }, 600);
  const crownY =
    tTall.targetEyeYOnCanvas +
    tTall.panYPx +
    (tallHair.hairTopY - tallHair.eyeY) * tTall.scale * Math.cos((tTall.totalTiltDeg * Math.PI) / 180);
  assert.ok(crownY >= 38, `Expected crownY >= 38, got ${crownY}`);

  const shortHairLongChin: MasterGeometry = {
    eyeX: 400,
    eyeY: 300,
    hairTopY: 180, // eyeToHair = 120 (30%)
    chinY: 580, // eyeToChin = 280 (70%)
    faceCenterX: 392,
    detectedEyeSlopeDeg: -1.5,
    autoTiltDeg: 1.5,
    sourceWidth: 1000,
    sourceHeight: 1000,
  };
  const snapShort = computeAutoSnapParams(shortHairLongChin);
  const reportShort = computeComplianceReport(shortHairLongChin, { ...defaultReq, ...snapShort });
  assert.equal(reportShort.overallPass, true);
});

test('computeAutoSnapParams levels severe head tilt and zooms wide off-center portraits', () => {
  const wideTilted: MasterGeometry = {
    eyeX: 1850,
    eyeY: 420,
    hairTopY: 340,
    chinY: 520, // small 180px head on a 2400x1600 full-body shot
    faceCenterX: 1854,
    detectedEyeSlopeDeg: 18.0,
    autoTiltDeg: -15.0, // clamped at -15°, residual 3° handled by Auto-Snap
    sourceWidth: 2400,
    sourceHeight: 1600,
  };
  const snap = computeAutoSnapParams(wideTilted);
  assert.equal(snap.tilt, -3);
  const t = computeTransformParams(wideTilted, { ...defaultReq, ...snap }, 600);
  assert.ok(t.scale > 1.8, `Expected strong zoom-in scale > 1.8 for small wide-shot face, got ${t.scale}`);
  const report = computeComplianceReport(wideTilted, { ...defaultReq, ...snap });
  assert.equal(report.overallPass, true);
});

test('getSheetMetrics returns exact 600 DPI dimensions for all four layouts', () => {
  const m2x2 = getSheetMetrics(PrintLayout.Digital2x2, 600);
  assert.deepEqual([m2x2.widthPx, m2x2.heightPx, m2x2.photoCount], [1200, 1200, 1]);

  const m4x6 = getSheetMetrics(PrintLayout.Print4x6, 600);
  assert.deepEqual([m4x6.widthPx, m4x6.heightPx, m4x6.cols, m4x6.rows, m4x6.photoCount], [2400, 3600, 2, 3, 6]);

  const m4x8 = getSheetMetrics(PrintLayout.Print4x8, 600);
  assert.deepEqual([m4x8.widthPx, m4x8.heightPx, m4x8.cols, m4x8.rows, m4x8.photoCount], [2400, 4800, 2, 4, 8]);

  const m5x10 = getSheetMetrics(PrintLayout.Print5x10, 600);
  assert.deepEqual([m5x10.widthPx, m5x10.heightPx, m5x10.cols, m5x10.rows, m5x10.photoCount], [3000, 6000, 2, 4, 8]);
});

test('patchJpegDpiBytes writes 600 DPI into valid JFIF APP0 header', () => {
  const jfif = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  ]);
  patchJpegDpiBytes(jfif, 600);
  assert.equal(jfif[13], 1);
  assert.equal((jfif[14] << 8) | jfif[15], 600);
  assert.equal((jfif[16] << 8) | jfif[17], 600);
});

test('canvasPointToMattePoint accurately inverts pan, zoom, and tilt transforms', () => {
  const req: ProcessingRequest = {
    ...defaultReq,
    panX: 8.5,
    panY: -4.2,
    zoomOffset: 24,
    tilt: 5.5,
  };
  const t = computeTransformParams(baseGeometry, req, 600);
  const rad = (t.totalTiltDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const matteSamples = [
    { x: 500, y: 400 }, // eye midpoint
    { x: 420, y: 245 }, // left crown hair
    { x: 615, y: 310 }, // right temple
  ];

  for (const pt of matteSamples) {
    const dx = (pt.x - baseGeometry.eyeX) * t.scale;
    const dy = (pt.y - baseGeometry.eyeY) * t.scale;
    const canvasX = 300 + t.panXPx + (dx * cos - dy * sin);
    const canvasY = t.targetEyeYOnCanvas + t.panYPx + (dx * sin + dy * cos);

    const inv = canvasPointToMattePoint(canvasX, canvasY, baseGeometry, req, 600);
    assert.ok(Math.abs(inv.mx - pt.x) < 1e-4, `Expected mx=${pt.x}, got ${inv.mx}`);
    assert.ok(Math.abs(inv.my - pt.y) < 1e-4, `Expected my=${pt.y}, got ${inv.my}`);
    assert.ok(Math.abs(inv.scale - t.scale) < 1e-6);
  }
});
