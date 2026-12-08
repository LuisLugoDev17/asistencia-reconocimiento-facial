import { apiFetch, ApiHttpError } from '../api/client.ts';
import { startFrontCamera, stopCameraStream } from '../ai/camera.ts';
import {
  averageAndNormalizeDescriptors,
  detectSingleFaceComplete,
  initFaceEngine,
} from '../ai/faceEngine.ts';
import { escapeHtml } from '../utils/dom.ts';

interface EmployeeRow {
  id: number;
  cedula: string;
  primer_nombre: string;
  primer_apellido: string;
  segundo_nombre: string;
  segundo_apellido: string;
  nombre_completo: string;
  cargo: string;
  fecha_registro: string;
  activo: boolean;
}

export function mountAdminEmployeesPage(container: HTMLElement): () => void {
  let employees: EmployeeRow[] = [];
  let enrollStream: MediaStream | null = null;
  let capturedDescriptors: Float32Array[] = [];
  let editingId: number | null = null;

  container.innerHTML = `
    <div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between pb-6 border-b border-slate-200">
        <div>
          <h1 class="text-2xl font-bold tracking-tight text-slate-900">Personal y enrolamiento</h1>
          <p class="mt-1 text-sm text-slate-500">Las capturas faciales se procesan localmente; solo se guarda el vector promedio de 128 dimensiones.</p>
        </div>
        <button id="btn-new-emp" type="button" class="min-h-[44px] rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 whitespace-nowrap">
          Registrar empleado
        </button>
      </div>

      <div class="mt-6 flex items-center justify-between gap-4">
        <input id="emp-search" type="search" placeholder="Buscar por cédula, nombre o cargo..." class="w-full max-w-sm min-h-[40px] rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm focus:border-slate-900 focus:outline-none" />
        <span id="emp-count" class="text-xs font-medium text-slate-500 tabular-nums">0 empleados</span>
      </div>

      <div class="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th class="px-4 py-3">Cédula</th>
                <th class="px-4 py-3">Nombre completo</th>
                <th class="px-4 py-3">Cargo / Puesto</th>
                <th class="px-4 py-3">Estado</th>
                <th class="px-4 py-3 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody id="emp-tbody" class="divide-y divide-slate-100"></tbody>
          </table>
        </div>
      </div>

      <!-- Modal de alta / edición -->
      <div id="emp-modal" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto">
        <div class="my-8 w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
          <div class="flex items-center justify-between pb-4 border-b border-slate-100">
            <h2 id="emp-modal-title" class="text-lg font-bold text-slate-900">Registrar empleado</h2>
            <button id="btn-close-emp-modal" type="button" class="min-h-[36px] px-2 text-xs font-semibold text-slate-500 hover:text-slate-900">Cerrar</button>
          </div>

          <form id="emp-form" class="mt-4 space-y-5">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Cédula *</label>
                <input id="f-cedula" type="text" required minlength="5" maxlength="20" class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm font-mono" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Cargo / Puesto *</label>
                <input id="f-cargo" type="text" required minlength="2" maxlength="80" class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Primer nombre *</label>
                <input id="f-pnombre" type="text" required minlength="2" maxlength="50" class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Segundo nombre</label>
                <input id="f-snombre" type="text" maxlength="50" class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Primer apellido *</label>
                <input id="f-papellido" type="text" required minlength="2" maxlength="50" class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Segundo apellido</label>
                <input id="f-sapellido" type="text" maxlength="50" class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm" />
              </div>
              <div class="sm:col-span-2">
                <label class="block text-xs font-semibold text-slate-700 mb-1">
                  PIN de respaldo (4 dígitos) <span id="pin-opt-hint" class="font-normal text-slate-500"></span>
                </label>
                <input id="f-pin" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" title="Debe ser un PIN numérico de 4 dígitos" placeholder="Ej. 4829" class="w-full max-w-[180px] min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm font-mono tracking-widest" />
              </div>
            </div>

            <!-- Sección captura biométrica promedio -->
            <div class="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 class="text-sm font-semibold text-slate-900">Vector facial promedio (128D)</h3>
                  <p id="bio-status" class="text-xs text-slate-600 mt-0.5">Captura 5 muestras con cámara o selecciona 3–5 fotos locales.</p>
                </div>
                <span id="bio-counter" class="font-mono text-xs font-semibold text-slate-800 tabular-nums">0 / 5 muestras</span>
              </div>

              <div class="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 sm:items-center">
                <div class="relative aspect-[4/3] overflow-hidden rounded-xl bg-slate-950 border border-slate-200">
                  <video id="enroll-video" class="h-full w-full object-cover -scale-x-100" autoplay playsinline muted></video>
                </div>
                <div class="space-y-2.5">
                  <button id="btn-start-enroll-cam" type="button" class="min-h-[40px] w-full rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800">
                    Activar cámara y capturar 5 muestras
                  </button>
                  <label class="flex min-h-[40px] w-full cursor-pointer items-center justify-center rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                    Procesar fotos locales desde disco
                    <input id="enroll-files" type="file" accept="image/*" multiple class="sr-only" />
                  </label>
                  <button id="btn-reset-samples" type="button" class="min-h-[36px] w-full text-xs font-medium text-slate-500 hover:text-slate-900">
                    Limpiar muestras capturadas
                  </button>
                </div>
              </div>
            </div>

            <div id="emp-form-error" class="hidden rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800"></div>

            <div class="flex justify-end gap-2 pt-2">
              <button id="btn-cancel-emp" type="button" class="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancelar</button>
              <button id="btn-save-emp" type="submit" class="min-h-[44px] rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700">Guardar empleado</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `;

  const tbody = container.querySelector<HTMLElement>('#emp-tbody')!;
  const countEl = container.querySelector<HTMLElement>('#emp-count')!;
  const searchInput = container.querySelector<HTMLInputElement>('#emp-search')!;
  const modal = container.querySelector<HTMLElement>('#emp-modal')!;
  const form = container.querySelector<HTMLFormElement>('#emp-form')!;
  const formError = container.querySelector<HTMLElement>('#emp-form-error')!;
  const bioStatus = container.querySelector<HTMLElement>('#bio-status')!;
  const bioCounter = container.querySelector<HTMLElement>('#bio-counter')!;
  const enrollVideo = container.querySelector<HTMLVideoElement>('#enroll-video')!;
  const enrollFiles = container.querySelector<HTMLInputElement>('#enroll-files')!;
  const btnCam = container.querySelector<HTMLButtonElement>('#btn-start-enroll-cam')!;

  function stopEnrollCam() {
    stopCameraStream(enrollStream, enrollVideo);
    enrollStream = null;
  }

  function updateBioCounter() {
    bioCounter.textContent = `${capturedDescriptors.length} / 5 muestras`;
    bioCounter.className =
      capturedDescriptors.length > 0
        ? 'font-mono text-xs font-semibold text-emerald-700 tabular-nums'
        : 'font-mono text-xs font-semibold text-slate-800 tabular-nums';
  }

  function renderTable() {
    const q = searchInput.value.trim().toLowerCase();
    const filtered = employees.filter(
      (e) =>
        !q ||
        e.cedula.toLowerCase().includes(q) ||
        e.nombre_completo.toLowerCase().includes(q) ||
        e.cargo.toLowerCase().includes(q)
    );
    countEl.textContent = `${filtered.length} empleado${filtered.length === 1 ? '' : 's'}`;

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-10 text-center text-sm text-slate-500">Sin empleados que coincidan con la búsqueda.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (e) => `
      <tr class="hover:bg-slate-50/70">
        <td class="px-4 py-3 font-mono text-xs font-medium text-slate-900 tabular-nums">${escapeHtml(e.cedula)}</td>
        <td class="px-4 py-3 font-semibold text-slate-900">${escapeHtml(e.nombre_completo)}</td>
        <td class="px-4 py-3 text-slate-600">${escapeHtml(e.cargo)}</td>
        <td class="px-4 py-3 text-xs font-semibold ${e.activo ? 'text-emerald-700' : 'text-slate-400'}">
          ${e.activo ? 'Activo' : 'Inactivo'}
        </td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
          <button type="button" data-edit="${e.id}" class="text-xs font-semibold text-slate-700 hover:text-slate-950 underline underline-offset-2 mr-3">Editar</button>
          <button type="button" data-toggle="${e.id}" class="text-xs font-semibold ${e.activo ? 'text-rose-700 hover:text-rose-900' : 'text-emerald-700 hover:text-emerald-900'} underline underline-offset-2">
            ${e.activo ? 'Desactivar' : 'Reactivar'}
          </button>
        </td>
      </tr>
    `
      )
      .join('');
  }

  async function loadEmployees() {
    try {
      const res = await apiFetch<{ empleados: EmployeeRow[] }>('/api/empleados');
      employees = res.empleados;
      renderTable();
    } catch {
      tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-8 text-center text-sm text-rose-700">Error cargando lista de personal.</td></tr>`;
    }
  }

  function openModal(emp?: EmployeeRow) {
    formError.classList.add('hidden');
    capturedDescriptors = [];
    updateBioCounter();
    stopEnrollCam();

    const cedulaEl = container.querySelector<HTMLInputElement>('#f-cedula')!;
    const cargoEl = container.querySelector<HTMLInputElement>('#f-cargo')!;
    const pnEl = container.querySelector<HTMLInputElement>('#f-pnombre')!;
    const snEl = container.querySelector<HTMLInputElement>('#f-snombre')!;
    const paEl = container.querySelector<HTMLInputElement>('#f-papellido')!;
    const saEl = container.querySelector<HTMLInputElement>('#f-sapellido')!;
    const pinEl = container.querySelector<HTMLInputElement>('#f-pin')!;
    const pinHint = container.querySelector<HTMLElement>('#pin-opt-hint')!;
    const titleEl = container.querySelector<HTMLElement>('#emp-modal-title')!;

    if (emp) {
      editingId = emp.id;
      titleEl.textContent = 'Editar empleado';
      cedulaEl.value = emp.cedula;
      cedulaEl.disabled = true;
      cargoEl.value = emp.cargo;
      pnEl.value = emp.primer_nombre;
      snEl.value = emp.segundo_nombre;
      paEl.value = emp.primer_apellido;
      saEl.value = emp.segundo_apellido;
      pinEl.value = '';
      pinEl.required = false;
      pinHint.textContent = '(opcional — dejar vacío para mantener actual)';
      bioStatus.textContent = 'Opcional: captura nuevas muestras solo si deseas actualizar su rostro.';
    } else {
      editingId = null;
      titleEl.textContent = 'Registrar empleado';
      form.reset();
      cedulaEl.disabled = false;
      pinEl.required = true;
      pinHint.textContent = '*';
      bioStatus.textContent = 'Captura 5 muestras con cámara o selecciona 3–5 fotos locales.';
    }

    modal.classList.remove('hidden');
  }

  container.querySelector('#btn-new-emp')!.addEventListener('click', () => openModal());
  const closeModal = () => {
    stopEnrollCam();
    modal.classList.add('hidden');
  };
  container.querySelector('#btn-close-emp-modal')!.addEventListener('click', closeModal);
  container.querySelector('#btn-cancel-emp')!.addEventListener('click', closeModal);

  container.querySelector('#btn-reset-samples')!.addEventListener('click', () => {
    capturedDescriptors = [];
    updateBioCounter();
    bioStatus.textContent = 'Muestras limpiadas.';
  });

  btnCam.addEventListener('click', async () => {
    btnCam.disabled = true;
    try {
      await initFaceEngine((msg) => {
        bioStatus.textContent = msg;
      });
      enrollStream = await startFrontCamera(enrollVideo);
      capturedDescriptors = [];
      updateBioCounter();
      bioStatus.textContent = 'Mantén el rostro centrado... capturando 5 muestras';

      let attempts = 0;
      while (capturedDescriptors.length < 5 && attempts < 35 && enrollStream) {
        attempts++;
        await new Promise((r) => setTimeout(r, 260));
        const det = await detectSingleFaceComplete(enrollVideo);
        if (det && det.score >= 0.65) {
          capturedDescriptors.push(det.descriptor);
          updateBioCounter();
        }
      }

      stopEnrollCam();
      bioStatus.textContent =
        capturedDescriptors.length >= 3
          ? `Listo: ${capturedDescriptors.length} muestras válidas promediables.`
          : 'No se lograron suficientes muestras claras. Reintenta con mejor luz o sube fotos.';
    } catch (err) {
      stopEnrollCam();
      bioStatus.textContent = err instanceof Error ? err.message : 'Error con la cámara.';
    } finally {
      btnCam.disabled = false;
    }
  });

  enrollFiles.addEventListener('change', async () => {
    const files = Array.from(enrollFiles.files || []).slice(0, 6);
    if (files.length === 0) return;

    try {
      await initFaceEngine((msg) => {
        bioStatus.textContent = msg;
      });
      capturedDescriptors = [];
      updateBioCounter();

      for (const file of files) {
        const imgUrl = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = imgUrl;
          });
          const det = await detectSingleFaceComplete(img);
          if (det) {
            capturedDescriptors.push(det.descriptor);
            updateBioCounter();
          }
        } finally {
          URL.revokeObjectURL(imgUrl);
        }
      }

      bioStatus.textContent =
        capturedDescriptors.length > 0
          ? `${capturedDescriptors.length} foto(s) procesada(s) localmente sin subir imágenes.`
          : 'No se detectó un rostro claro en las fotos seleccionadas.';
    } catch {
      bioStatus.textContent = 'Error procesando imágenes locales.';
    } finally {
      enrollFiles.value = '';
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    formError.classList.add('hidden');

    const cedula = container.querySelector<HTMLInputElement>('#f-cedula')!.value.trim();
    const cargo = container.querySelector<HTMLInputElement>('#f-cargo')!.value.trim();
    const primer_nombre = container.querySelector<HTMLInputElement>('#f-pnombre')!.value.trim();
    const segundo_nombre = container.querySelector<HTMLInputElement>('#f-snombre')!.value.trim();
    const primer_apellido = container.querySelector<HTMLInputElement>('#f-papellido')!.value.trim();
    const segundo_apellido = container.querySelector<HTMLInputElement>('#f-sapellido')!.value.trim();
    const pin = container.querySelector<HTMLInputElement>('#f-pin')!.value.trim();

    if (!editingId && capturedDescriptors.length === 0) {
      formError.textContent = 'Debes capturar o procesar al menos 1 muestra facial válida.';
      formError.classList.remove('hidden');
      return;
    }

    const saveBtn = container.querySelector<HTMLButtonElement>('#btn-save-emp')!;
    saveBtn.disabled = true;

    try {
      const vector_facial =
        capturedDescriptors.length > 0
          ? averageAndNormalizeDescriptors(capturedDescriptors)
          : undefined;

      if (!editingId) {
        await apiFetch('/api/empleados', {
          method: 'POST',
          body: JSON.stringify({
            cedula,
            cargo,
            primer_nombre,
            segundo_nombre,
            primer_apellido,
            segundo_apellido,
            pin,
            vector_facial,
          }),
        });
      } else {
        await apiFetch(`/api/empleados/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            cargo,
            primer_nombre,
            segundo_nombre,
            primer_apellido,
            segundo_apellido,
            ...(pin ? { pin } : {}),
            ...(vector_facial ? { vector_facial } : {}),
          }),
        });
      }

      closeModal();
      await loadEmployees();
    } catch (err) {
      formError.textContent = err instanceof ApiHttpError ? err.message : 'Error guardando empleado.';
      formError.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
    }
  });

  tbody.addEventListener('click', async (e) => {
    const editBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-edit]');
    if (editBtn) {
      const emp = employees.find((x) => x.id === Number(editBtn.dataset.edit));
      if (emp) openModal(emp);
      return;
    }
    const toggleBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-toggle]');
    if (toggleBtn) {
      const emp = employees.find((x) => x.id === Number(toggleBtn.dataset.toggle));
      if (!emp) return;
      await apiFetch(`/api/empleados/${emp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ activo: !emp.activo }),
      });
      await loadEmployees();
    }
  });

  searchInput.addEventListener('input', renderTable);

  void loadEmployees();
  return () => stopEnrollCam();
}
