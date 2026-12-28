export interface DirectorCamera {
  id: string;
  label: string;
  azimuth: number;
  pitch: number;
  distance: number;
  fovDeg: number;
  target: number[];
}

export interface StageObject {
  id: string;
  type: string;
  label: string;
  x: number;
  y: number;
  z: number;
  h: number;
  r?: number;
  w?: number;
  d?: number;
  color: string;
}

export const CAMERA_PRESETS: Record<string, DirectorCamera>;
export function createDefaultStageObjects(): StageObject[];
export function fovToFocalLengthMm(fovDeg: number, sensorWidthMm?: number): number;
export function computeCameraBasis(camera?: DirectorCamera): {
  pos: number[];
  right: number[];
  up: number[];
  forward: number[];
};
export function projectPoint3D(
  point: number[],
  camera: DirectorCamera,
  width: number,
  height: number,
): { x: number; y: number; z: number; scale: number } | null;
export function buildDirectorPromptSuffix(
  camera?: DirectorCamera,
  objects?: StageObject[],
): { promptSuffix: string; focalMm: number };
export function buildKeyframeMetadata(
  camera?: DirectorCamera,
  objects?: StageObject[],
  width?: number,
  height?: number,
): {
  kind: string;
  width: number;
  height: number;
  camera: {
    azimuth: number;
    pitch: number;
    distance: number;
    fovDeg: number;
    focalMm: number;
    target: number[];
  };
  objectCount: number;
  promptSuffix: string;
  exportedAt: string;
};
