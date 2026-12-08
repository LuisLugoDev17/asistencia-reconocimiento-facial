import { startFrontCamera, stopCameraStream, CameraStartError } from '../ai/camera.ts';
import {
  detectFaceWithLandmarksOnly,
  detectSingleFaceComplete,
  initFaceEngine,
  snapshotVideoToCanvas,
} from '../ai/faceEngine.ts';
import { BlinkLivenessDetector } from '../ai/livenessEar.ts';
import {
  flushPendingMarks,
  getPendingMarks,
  onQueueChanged,
  submitOrQueueAttendance,
  type SubmitOutcome,
} from '../offline/syncManager.ts';
import { escapeHtml, formatCaracasClockNow, getCaracasTodayString } from '../utils/dom.ts';

export function mountKioskPage(container: HTMLElement): () => void {
  let stream: MediaStream | null = null;
  let rafId = 0;
  let scanning = false;
  let submitting = false;
  let manualTipo: 'auto' | 'entrada' | 'salida' = 'auto';
  let lastInferTs = 0;
  let failedAttempts = 0;

  const liveness = new BlinkLivenessDetector();

  container.innerHTML = `
    <div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
        <!-- Columna izquierda: Visor biométrico -->
        <section class="lg:col-span-7 flex flex-col rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
          <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h1 class="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">Registro de asistencia</h1>
              <p class="mt-0.5 text-sm text-slate-500">
                <span id="kiosk-date" class="tabular-nums"></span>
                <span aria-hidden="true" class="mx-1.5">·</span>
                <span>Hora Venezuela (VET)</span>
              </p>
            </div>
            <div class="text-right">
              <div id="kiosk-clock" class="font-mono text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">--:--:--</div>
            </div>
          </div>

          <!-- Selector de modo -->
          <div class="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div class="inline-flex rounded-xl bg-slate-100 p-1" role="group" aria-label="Modo de marcación">
              <button type="button" data-mode="auto" class="mode-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap bg-white text-slate-900 shadow-xs">
                Automático
              </button>
              <button type="button" data-mode="entrada" class="mode-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap text-slate-600 hover:text-slate-900">
                Entrada
              </button>
              <button type="button" data-mode="salida" class="mode-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap text-slate-600 hover:text-slate-900">
                Salida
              </button>
            </div>
            <p id="mode-indicator" class="text-xs font-medium text-slate-600">
              Detección automática según tu jornada del día
            </p>
          </div>

          <!-- Contenedor de cámara -->
          <div class="relative mt-4 aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-950 border border-slate-200">
            <video id="kiosk-video" class="h-full w-full object-cover -scale-x-100" autoplay playsinline muted></video>
            <canvas id="kiosk-overlay" class="pointer-events-none absolute inset-0 h-full w-full -scale-x-100"></canvas>

            <!-- Guía ovalada -->
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div id="face-guide" class="h-56 w-44 sm:h-64 sm:w-52 rounded-[999px] border-2 border-dashed border-white/60 transition-colors"></div>
            </div>

            <!-- Scrim inferior con instrucción en vivo -->
            <div class="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-4 py-4">
              <div class="flex items-center justify-between gap-4 text-white">
                <p id="scan-hint" class="text-sm font-medium">Presiona Iniciar escaneo para activar la cámara</p>
                <span id="ear-readout" class="hidden font-mono text-xs text-white/80 tabular-nums">EAR 0.00</span>
              </div>
            </div>

            <!-- Estado inactivo inicial -->
            <div id="camera-idle-cover" class="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/90 px-6 text-center text-white">
              <svg class="h-12 w-12 text-emerald-400 mb-3" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z" />
                <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z" />
              </svg>
              <p class="text-base font-semibold">Tu rostro nunca sale de este dispositivo</p>
              <p class="mt-1 max-w-sm text-xs text-slate-300">
                Solo enviamos el vector matemático de 128 dimensiones tras verificar un parpadeo natural.
              </p>
            </div>
          </div>

          <!-- Botones primarios (zona pulgar en móvil) -->
          <div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button id="btn-toggle-scan" type="button" class="min-h-[48px] w-full rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 active:scale-[0.99] transition whitespace-nowrap">
              Iniciar escaneo facial
            </button>
            <button id="btn-open-pin" type="button" class="min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 active:scale-[0.99] transition whitespace-nowrap">
              Usar PIN de respaldo
            </button>
          </div>
        </section>

        <!-- Columna derecha: Resultado, estado offline y guía -->
        <aside class="lg:col-span-5 flex flex-col gap-6">
          <!-- Tarjeta de resultado / feedback -->
          <div id="result-panel" class="rounded-2xl border border-slate-200 bg-white p-6 flex-1 flex flex-col justify-between">
            <div>
              <h2 class="text-base font-semibold text-slate-900">Estado de marcación</h2>
              <div id="result-body" class="mt-4 text-sm text-slate-600">
                <p>Colócate frente a la cámara con buena iluminación frontal, inicia el escaneo y realiza un parpadeo natural.</p>
                <ul class="mt-4 space-y-2 text-xs text-slate-500">
                  <li>1. Distancia recomendada: 40 a 60 cm de la lente.</li>
                  <li>2. Retira gafas oscuras o gorras que cubran los ojos.</li>
                  <li>3. Si no hay conexión, la marca se guarda localmente y se envía al volver la red.</li>
                </ul>
              </div>
            </div>

            <!-- Cola offline -->
            <div id="offline-box" class="mt-6 pt-4 border-t border-slate-100">
              <div class="flex items-center justify-between gap-3">
                <div class="text-xs text-slate-500">
                  <span id="net-status-text" class="font-medium text-slate-700">Conectado</span>
                  <span aria-hidden="true" class="mx-1.5">·</span>
                  <span id="queue-count-text" class="tabular-nums">0 pendientes</span>
                </div>
                <button id="btn-sync-now" type="button" class="hidden min-h-[36px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap">
                  Sincronizar ahora
                </button>
              </div>
            </div>
          </div>

          <!-- Panel PIN de respaldo (colapsable) -->
          <form id="pin-panel" class="hidden rounded-2xl border border-slate-200 bg-white p-6" novalidate>
            <div class="flex items-center justify-between gap-3 mb-4">
              <h2 class="text-base font-semibold text-slate-900">Marcación con PIN de respaldo</h2>
              <button id="btn-close-pin" type="button" class="min-h-[36px] px-2 text-xs font-medium text-slate-500 hover:text-slate-900">Cerrar</button>
            </div>
            <div class="space-y-4">
              <div>
                <label for="pin-cedula" class="block text-xs font-semibold text-slate-700 mb-1">Cédula</label>
                <input id="pin-cedula" name="cedula" type="text" inputmode="numeric" required placeholder="Ej. 24567890" class="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none" />
              </div>
              <div>
                <label for="pin-code" class="block text-xs font-semibold text-slate-700 mb-1">PIN de 4 dígitos</label>
                <input id="pin-code" name="pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" title="Debe ser un PIN numérico de 4 dígitos" required placeholder="••••" class="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-mono tracking-widest focus:border-slate-900 focus:outline-none" />
              </div>
              <button type="submit" class="min-h-[48px] w-full rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-700 transition">
                Registrar con PIN
              </button>
            </div>
          </form>
        </aside>
      </div>
    </div>
  `;

  const clockEl = container.querySelector<HTMLElement>('#kiosk-clock')!;
  const dateEl = container.querySelector<HTMLElement>('#kiosk-date')!;
  const videoEl = container.querySelector<HTMLVideoElement>('#kiosk-video')!;
  const overlayEl = container.querySelector<HTMLCanvasElement>('#kiosk-overlay')!;
  const idleCover = container.querySelector<HTMLElement>('#camera-idle-cover')!;
  const faceGuide = container.querySelector<HTMLElement>('#face-guide')!;
  const scanHint = container.querySelector<HTMLElement>('#scan-hint')!;
  const earReadout = container.querySelector<HTMLElement>('#ear-readout')!;
  const btnToggleScan = container.querySelector<HTMLButtonElement>('#btn-toggle-scan')!;
  const btnOpenPin = container.querySelector<HTMLButtonElement>('#btn-open-pin')!;
  const btnClosePin = container.querySelector<HTMLButtonElement>('#btn-close-pin')!;
  const pinPanel = container.querySelector<HTMLFormElement>('#pin-panel')!;
  const resultBody = container.querySelector<HTMLElement>('#result-body')!;
  const modeIndicator = container.querySelector<HTMLElement>('#mode-indicator')!;
  const netStatusText = container.querySelector<HTMLElement>('#net-status-text')!;
  const queueCountText = container.querySelector<HTMLElement>('#queue-count-text')!;
  const btnSyncNow = container.querySelector<HTMLButtonElement>('#btn-sync-now')!;
  const modeBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.mode-btn'));

  const updateClock = () => {
    clockEl.textContent = formatCaracasClockNow();
    dateEl.textContent = getCaracasTodayString();
  };
  updateClock();
  const clockInterval = window.setInterval(updateClock, 1000);

  const refreshQueueStatus = async () => {
    const pending = await getPendingMarks();
    const online = navigator.onLine;
    netStatusText.textContent = online ? 'Conectado' : 'Sin conexión (Modo Offline)';
    netStatusText.className = online ? 'font-medium text-emerald-700' : 'font-medium text-amber-700';
    queueCountText.textContent = `${pending.length} pendiente${pending.length === 1 ? '' : 's'}`;
    btnSyncNow.classList.toggle('hidden', !(pending.length > 0 && online));
  };
  void refreshQueueStatus();
  const unsubQueue = onQueueChanged(() => void refreshQueueStatus());
  const onNetChange = () => void refreshQueueStatus();
  window.addEventListener('online', onNetChange);
  window.addEventListener('offline', onNetChange);

  btnSyncNow.addEventListener('click', async () => {
    btnSyncNow.disabled = true;
    const res = await flushPendingMarks();
    btnSyncNow.disabled = false;
    await refreshQueueStatus();
    if (res.synced > 0) {
      renderMessageCard('info', 'Sincronización completada', `${res.synced} marcación(es) offline enviadas al servidor.`);
    }
  });

  function setMode(next: 'auto' | 'entrada' | 'salida') {
    manualTipo = next;
    for (const btn of modeBtns) {
      const active = btn.dataset.mode === next;
      btn.className = active
        ? 'mode-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap bg-white text-slate-900 shadow-xs'
        : 'mode-btn min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap text-slate-600 hover:text-slate-900';
    }
    modeIndicator.textContent =
      next === 'auto'
        ? 'Detección automática según tu jornada del día'
        : next === 'entrada'
          ? 'Modo manual: se registrará como ENTRADA'
          : 'Modo manual: se registrará como SALIDA';
  }

  for (const btn of modeBtns) {
    btn.addEventListener('click', () => {
      const m = btn.dataset.mode as 'auto' | 'entrada' | 'salida';
      setMode(m);
    });
  }

  function renderMessageCard(
    tone: 'success_entry' | 'success_exit' | 'queued' | 'error' | 'info',
    title: string,
    detailHtml: string
  ) {
    const palette: Record<typeof tone, string> = {
      success_entry: 'border-emerald-200 bg-emerald-50 text-emerald-950',
      success_exit: 'border-amber-200 bg-amber-50 text-amber-950',
      queued: 'border-sky-200 bg-sky-50 text-sky-950',
      error: 'border-rose-200 bg-rose-50 text-rose-950',
      info: 'border-slate-200 bg-slate-50 text-slate-900',
    };
    resultBody.innerHTML = `
      <div class="rounded-xl border p-4 ${palette[tone]}">
        <p class="text-base font-bold">${escapeHtml(title)}</p>
        <div class="mt-2 text-sm leading-relaxed">${detailHtml}</div>
      </div>
    `;
  }

  function handleOutcome(outcome: SubmitOutcome, latencyMs?: number) {
    if (outcome.status === 'synced') {
      const r = outcome.data.registro;
      const isEntrada = r.tipo === 'entrada';
      const label = isEntrada ? 'ENTRADA REGISTRADA' : 'SALIDA REGISTRADA';
      const origenLabel = r.origen === 'pin' ? 'PIN de respaldo' : 'Reconocimiento facial';
      renderMessageCard(
        isEntrada ? 'success_entry' : 'success_exit',
        label,
        `
          <p class="font-semibold">${escapeHtml(r.empleado.nombre)}</p>
          <p class="text-xs opacity-80 mt-0.5">${escapeHtml(r.empleado.cargo)} · C.I. ${escapeHtml(r.empleado.cedula)}</p>
          <div class="mt-3 pt-3 border-t border-black/10 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs tabular-nums">
            <span>Hora: ${escapeHtml(r.hora_local_caracas)}</span>
            <span>Fecha: ${escapeHtml(r.fecha_local)}</span>
            <span>Método: ${escapeHtml(origenLabel)}</span>
            ${latencyMs !== undefined ? `<span>Proceso: ${Math.round(latencyMs)} ms</span>` : ''}
          </div>
        `
      );
      failedAttempts = 0;
      return;
    }

    if (outcome.status === 'queued') {
      renderMessageCard(
        'queued',
        'Guardado sin conexión',
        `
          <p>Tu marcación quedó almacenada de forma segura con hora local exacta y se sincronizará automáticamente al recuperar internet.</p>
          <p class="mt-2 font-mono text-xs tabular-nums">Registro: ${escapeHtml(outcome.record.created_at_utc)}</p>
        `
      );
      void refreshQueueStatus();
      return;
    }

    failedAttempts++;
    renderMessageCard(
      'error',
      'No se pudo completar la marcación',
      `<p>${escapeHtml(outcome.message)}</p>${
        failedAttempts >= 2
          ? '<p class="mt-2 text-xs font-medium">Si la iluminación es baja, usa el botón "Usar PIN de respaldo".</p>'
          : ''
      }`
    );
  }

  function stopScanning() {
    scanning = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    stopCameraStream(stream, videoEl);
    stream = null;
    idleCover.classList.remove('hidden');
    earReadout.classList.add('hidden');
    faceGuide.className = 'h-56 w-44 sm:h-64 sm:w-52 rounded-[999px] border-2 border-dashed border-white/60 transition-colors';
    scanHint.textContent = 'Presiona Iniciar escaneo para activar la cámara';
    btnToggleScan.textContent = 'Iniciar escaneo facial';
  }

  async function startScanning() {
    if (scanning) {
      stopScanning();
      return;
    }

    btnToggleScan.disabled = true;
    btnToggleScan.textContent = 'Cargando modelos...';

    try {
      await initFaceEngine((msg) => {
        scanHint.textContent = msg;
      });
      stream = await startFrontCamera(videoEl);
      idleCover.classList.add('hidden');
      earReadout.classList.remove('hidden');
      liveness.reset();
      scanning = true;
      btnToggleScan.textContent = 'Detener cámara';
      btnToggleScan.disabled = false;
      scanHint.textContent = 'Mira al frente y parpadea una vez';

      const loop = async (now: number) => {
        if (!scanning) return;

        if (!submitting && now - lastInferTs >= 35 && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          lastInferTs = now;
          const t0 = performance.now();
          try {
            const det = await detectFaceWithLandmarksOnly(videoEl);
            const ctx = overlayEl.getContext('2d');
            if (ctx) {
              if (overlayEl.width !== videoEl.videoWidth || overlayEl.height !== videoEl.videoHeight) {
                overlayEl.width = videoEl.videoWidth;
                overlayEl.height = videoEl.videoHeight;
              }
              ctx.clearRect(0, 0, overlayEl.width, overlayEl.height);
              if (det) {
                ctx.strokeStyle = '#10B981';
                ctx.lineWidth = 2;
                ctx.strokeRect(det.box.x, det.box.y, det.box.width, det.box.height);

                // Draw eye landmark points (36..47) for immediate visual tracking feedback
                ctx.fillStyle = '#34D399';
                for (let i = 36; i < 48 && i < det.landmarks.length; i++) {
                  const pt = det.landmarks[i];
                  ctx.beginPath();
                  ctx.arc(pt.x, pt.y, 2, 0, Math.PI * 2);
                  ctx.fill();
                }
              }
            }

            if (det) {
              const live = liveness.update(det.landmarks);
              earReadout.textContent = `EAR ${live.ear.toFixed(2)}`;
              scanHint.textContent = live.hint;
              faceGuide.className =
                live.phase === 'closed'
                  ? 'h-56 w-44 sm:h-64 sm:w-52 rounded-[999px] border-2 border-amber-400 transition-colors'
                  : 'h-56 w-44 sm:h-64 sm:w-52 rounded-[999px] border-2 border-emerald-400 transition-colors';

              if (live.verified) {
                submitting = true;
                scanHint.textContent = 'Extrayendo vector facial...';

                // Extract 128D descriptor from crisp open-eye snapshot (up to 3 tries)
                let fullDet = await detectSingleFaceComplete(snapshotVideoToCanvas(videoEl));
                if (!fullDet) {
                  for (let retry = 0; retry < 2 && !fullDet && scanning; retry++) {
                    await new Promise((r) => setTimeout(r, 60));
                    fullDet = await detectSingleFaceComplete(snapshotVideoToCanvas(videoEl));
                  }
                }

                if (!fullDet) {
                  submitting = false;
                  liveness.reset();
                  scanHint.textContent = 'No se pudo capturar el rostro con nitidez. Parpadea de nuevo.';
                } else {
                  scanHint.textContent = 'Verificando identidad...';
                  const vector = Array.from(fullDet.descriptor, (v) => Number(v.toFixed(6)));
                  const outcome = await submitOrQueueAttendance({
                    modo: 'facial',
                    vector,
                    tipo: manualTipo === 'auto' ? undefined : manualTipo,
                  });
                  const totalMs = performance.now() - t0;
                  handleOutcome(outcome, totalMs);
                  submitting = false;
                  stopScanning();
                  return;
                }
              }
            } else {
              faceGuide.className =
                'h-56 w-44 sm:h-64 sm:w-52 rounded-[999px] border-2 border-dashed border-white/60 transition-colors';
              scanHint.textContent = 'Centra un solo rostro con buena luz frontal';
            }
          } catch (err) {
            console.error('Error en detección facial:', err);
            scanHint.textContent = 'Ajusta tu posición frente a la cámara...';
          }
        }
        if (scanning) {
          rafId = requestAnimationFrame(loop);
        }
      };

      rafId = requestAnimationFrame(loop);
    } catch (err) {
      btnToggleScan.disabled = false;
      btnToggleScan.textContent = 'Iniciar escaneo facial';
      stopScanning();
      if (err instanceof CameraStartError) {
        renderMessageCard('error', 'Cámara no disponible', `<p>${escapeHtml(err.message)}</p>`);
        pinPanel.classList.remove('hidden');
      } else {
        renderMessageCard('error', 'Error de inicialización', '<p>No se pudieron cargar los modelos biométricos locales.</p>');
      }
    }
  }

  btnToggleScan.addEventListener('click', () => void startScanning());

  btnOpenPin.addEventListener('click', () => {
    pinPanel.classList.remove('hidden');
    container.querySelector<HTMLInputElement>('#pin-cedula')?.focus();
  });

  btnClosePin.addEventListener('click', () => {
    pinPanel.classList.add('hidden');
  });

  pinPanel.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cedulaInput = container.querySelector<HTMLInputElement>('#pin-cedula')!;
    const pinInput = container.querySelector<HTMLInputElement>('#pin-code')!;
    const cedula = cedulaInput.value.trim();
    const pin = pinInput.value.trim();

    if (!cedula || !/^\d{4}$/.test(pin)) {
      renderMessageCard('error', 'Datos incompletos', '<p>Ingresa tu cédula y un PIN numérico de 4 dígitos.</p>');
      return;
    }

    const submitBtn = pinPanel.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Registrando...';

    const outcome = await submitOrQueueAttendance({
      modo: 'pin',
      cedula,
      pin,
      tipo: manualTipo === 'auto' ? undefined : manualTipo,
    });

    submitBtn.disabled = false;
    submitBtn.textContent = 'Registrar con PIN';
    handleOutcome(outcome);
    if (outcome.status === 'synced' || outcome.status === 'queued') {
      pinInput.value = '';
      pinPanel.classList.add('hidden');
    }
  });

  return () => {
    clearInterval(clockInterval);
    unsubQueue();
    window.removeEventListener('online', onNetChange);
    window.removeEventListener('offline', onNetChange);
    stopScanning();
  };
}
