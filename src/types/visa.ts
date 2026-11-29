export enum PrintLayout {
  Digital2x2 = 'Digital2x2',
  Print4x6 = 'Print4x6',
  Print4x8 = 'Print4x8',
  Print5x10 = 'Print5x10',
}

export enum BackgroundColorOption {
  White = 'White',
  OffWhite = 'OffWhite',
}

export interface ProcessingRequest {
  layout: PrintLayout;
  bgColor: BackgroundColorOption;
  tilt: number;
  zoomOffset: number;
  panX: number;
  panY: number;
}

export interface ComplianceCheckItem {
  label: string;
  valueText: string;
  pass: boolean;
}

export interface ComplianceReport {
  headHeight: ComplianceCheckItem;
  eyeLevel: ComplianceCheckItem;
  centering: ComplianceCheckItem;
  headTilt: ComplianceCheckItem;
  overallPass: boolean;
}

export interface DetectedFaceMetrics {
  eyeX: number;
  eyeY: number;
  chinY: number;
  foreheadTopX?: number;
  foreheadTopY?: number;
  faceCenterX?: number;
  faceWidth?: number;
  detectedEyeSlopeDeg: number;
  autoTiltDeg: number;
  faceFound: boolean;
}
