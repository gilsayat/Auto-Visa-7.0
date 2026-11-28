import test from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundColorOption, PrintLayout, type ProcessingRequest } from '../types/visa';
import {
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
