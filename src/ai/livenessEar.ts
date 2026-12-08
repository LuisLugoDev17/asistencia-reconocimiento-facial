export interface Point2D {
  x: number;
  y: number;
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function calcEyeEar(eye: Point2D[]): number {
  // 6 points per eye: 0=outer, 1=top-outer, 2=top-inner, 3=inner, 4=bottom-inner, 5=bottom-outer
  const v1 = dist(eye[1], eye[5]);
  const v2 = dist(eye[2], eye[4]);
  const h = dist(eye[0], eye[3]);
  return h === 0 ? 0 : (v1 + v2) / (2.0 * h);
}

export interface LivenessStatus {
  verified: boolean;
  ear: number;
  baseline: number;
  phase: 'calibrating' | 'need_blink' | 'closed' | 'verified';
  hint: string;
}

export class BlinkLivenessDetector {
  private earSamples: number[] = [];
  private baselineEar = 0;
  private sawBlinkClosed = false;
  private framesSinceBaseline = 0;

  reset(): void {
    this.earSamples = [];
    this.baselineEar = 0;
    this.sawBlinkClosed = false;
    this.framesSinceBaseline = 0;
  }

  update(landmarks68: Point2D[]): LivenessStatus {
    if (landmarks68.length < 48) {
      return {
        verified: false,
        ear: 0,
        baseline: this.baselineEar,
        phase: 'calibrating',
        hint: 'Centra tu rostro en el marco',
      };
    }

    const leftEye = landmarks68.slice(36, 42);
    const rightEye = landmarks68.slice(42, 48);
    const ear = (calcEyeEar(leftEye) + calcEyeEar(rightEye)) / 2;

    // Fast 2-frame calibration of user's open-eye baseline
    if (this.earSamples.length < 2) {
      if (ear > 0.14) {
        this.earSamples.push(ear);
        this.baselineEar = Math.max(...this.earSamples);
      }
      return {
        verified: false,
        ear,
        baseline: this.baselineEar,
        phase: 'calibrating',
        hint: 'Detectando ojos...',
      };
    }

    // Keep baseline anchored to open-eye level (decay slightly so outlier spikes don't stick)
    if (!this.sawBlinkClosed && ear > this.baselineEar) {
      this.baselineEar = this.baselineEar * 0.4 + ear * 0.6;
    } else if (!this.sawBlinkClosed) {
      this.baselineEar = this.baselineEar * 0.985 + ear * 0.015;
    }

    // Responsive 13% dip threshold (or absolute < 0.245) catches single natural blinks on webcams
    const closedThreshold = Math.min(0.245, this.baselineEar * 0.87);
    const openThreshold = Math.max(closedThreshold + 0.012, this.baselineEar * 0.92);

    if (!this.sawBlinkClosed) {
      if (ear <= closedThreshold) {
        this.sawBlinkClosed = true;
        return {
          verified: false,
          ear,
          baseline: this.baselineEar,
          phase: 'closed',
          hint: 'Parpadeo detectado, abre los ojos...',
        };
      }

      this.framesSinceBaseline++;
      const hint =
        this.framesSinceBaseline > 25
          ? 'Parpadea una vez (cierra 1 segundo y abre)'
          : 'Rostro listo — parpadea una vez';

      return {
        verified: false,
        ear,
        baseline: this.baselineEar,
        phase: 'need_blink',
        hint,
      };
    }

    // Confirm eyes reopened after dip
    if (ear >= openThreshold) {
      return {
        verified: true,
        ear,
        baseline: this.baselineEar,
        phase: 'verified',
        hint: 'Parpadeo verificado, registrando...',
      };
    }

    return {
      verified: false,
      ear,
      baseline: this.baselineEar,
      phase: 'closed',
      hint: 'Abre los ojos para completar...',
    };
  }
}
