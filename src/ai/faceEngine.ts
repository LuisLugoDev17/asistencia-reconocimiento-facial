import * as faceapi from '@vladmandic/face-api';

let modelsReady = false;
let loadingPromise: Promise<void> | null = null;

export const DETECTOR_OPTIONS = new faceapi.TinyFaceDetectorOptions({
  inputSize: 320,
  scoreThreshold: 0.35,
});

export async function initFaceEngine(onProgress?: (msg: string) => void): Promise<void> {
  if (modelsReady) return;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    const tf = faceapi.tf as unknown as {
      setBackend: (name: string) => Promise<boolean>;
      ready: () => Promise<void>;
    };

    onProgress?.('Inicializando motor WebGL local...');
    try {
      await tf.setBackend('webgl');
      await tf.ready();
    } catch {
      await tf.setBackend('cpu');
      await tf.ready();
    }

    onProgress?.('Cargando modelos locales...');
    const MODEL_URL = '/static/models';
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);

    onProgress?.('Optimizando aceleración gráfica...');
    const warmup = document.createElement('canvas');
    warmup.width = 160;
    warmup.height = 160;
    await faceapi.detectSingleFace(warmup, DETECTOR_OPTIONS).withFaceLandmarks();
    modelsReady = true;
  })();

  try {
    await loadingPromise;
  } catch (err) {
    loadingPromise = null;
    throw err;
  }
}

export function isFaceEngineReady(): boolean {
  return modelsReady;
}

export interface FastLandmarkResult {
  score: number;
  box: { x: number; y: number; width: number; height: number };
  landmarks: Array<{ x: number; y: number }>;
}

export interface LiveDetectionResult extends FastLandmarkResult {
  descriptor: Float32Array;
}

/**
 * Fast tracking pass (~25-45ms) for real-time EAR blink detection without running ResNet-34 every frame.
 */
export async function detectFaceWithLandmarksOnly(
  input: HTMLVideoElement | HTMLCanvasElement
): Promise<FastLandmarkResult | null> {
  const result = await faceapi
    .detectSingleFace(input, DETECTOR_OPTIONS)
    .withFaceLandmarks();

  if (!result) return null;

  return {
    score: result.detection.score,
    box: {
      x: result.detection.box.x,
      y: result.detection.box.y,
      width: result.detection.box.width,
      height: result.detection.box.height,
    },
    landmarks: result.landmarks.positions.map((p) => ({ x: p.x, y: p.y })),
  };
}

/**
 * Full pass including 128D face descriptor; run once after liveness passes or during enrollment.
 */
export async function detectSingleFaceComplete(
  input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): Promise<LiveDetectionResult | null> {
  const result = await faceapi
    .detectSingleFace(input, DETECTOR_OPTIONS)
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!result) return null;

  return {
    score: result.detection.score,
    box: {
      x: result.detection.box.x,
      y: result.detection.box.y,
      width: result.detection.box.width,
      height: result.detection.box.height,
    },
    landmarks: result.landmarks.positions.map((p) => ({ x: p.x, y: p.y })),
    descriptor: result.descriptor,
  };
}

export function snapshotVideoToCanvas(video: HTMLVideoElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

export function averageAndNormalizeDescriptors(descriptors: Float32Array[]): number[] {
  if (descriptors.length === 0) {
    throw new Error('Se requiere al menos un descriptor facial');
  }
  const avg = new Float32Array(128);
  for (const d of descriptors) {
    for (let i = 0; i < 128; i++) {
      avg[i] += d[i];
    }
  }
  let normSq = 0;
  for (let i = 0; i < 128; i++) {
    avg[i] /= descriptors.length;
    normSq += avg[i] * avg[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  return Array.from(avg, (v) => Number((v / norm).toFixed(6)));
}
