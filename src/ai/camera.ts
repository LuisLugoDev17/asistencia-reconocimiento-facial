export type CameraErrorCode =
  | 'NOT_SUPPORTED'
  | 'PERMISSION_DENIED'
  | 'NO_CAMERA'
  | 'CAMERA_IN_USE'
  | 'UNKNOWN';

export class CameraStartError extends Error {
  code: CameraErrorCode;

  constructor(code: CameraErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export async function startFrontCamera(videoEl: HTMLVideoElement): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraStartError(
      'NOT_SUPPORTED',
      'Este navegador o contexto (requiere HTTPS) no permite acceder a la cámara.'
    );
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
    });
    videoEl.srcObject = stream;
    videoEl.playsInline = true;
    videoEl.muted = true;
    await videoEl.play();
    return stream;
  } catch (err) {
    const domErr = err as DOMException;
    if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
      throw new CameraStartError(
        'PERMISSION_DENIED',
        'Permiso de cámara denegado. Habilita el acceso en la barra del navegador o usa tu PIN de respaldo.'
      );
    }
    if (domErr?.name === 'NotFoundError' || domErr?.name === 'DevicesNotFoundError') {
      throw new CameraStartError(
        'NO_CAMERA',
        'No se detectó cámara disponible en este dispositivo. Usa tu PIN de respaldo.'
      );
    }
    if (domErr?.name === 'NotReadableError' || domErr?.name === 'TrackStartError') {
      throw new CameraStartError(
        'CAMERA_IN_USE',
        'La cámara está ocupada por otra aplicación.'
      );
    }
    throw new CameraStartError(
      'UNKNOWN',
      'No se pudo iniciar la cámara. Verifica permisos o usa tu PIN de respaldo.'
    );
  }
}

export function stopCameraStream(stream: MediaStream | null, videoEl?: HTMLVideoElement | null): void {
  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }
  if (videoEl) {
    videoEl.srcObject = null;
  }
}
