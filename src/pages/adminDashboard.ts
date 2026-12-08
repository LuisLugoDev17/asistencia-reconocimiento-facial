import { apiFetch, ApiHttpError } from '../api/client.ts';
import { escapeHtml, formatCaracasDatePretty, getCaracasTodayString } from '../utils/dom.ts';

interface JornadaItem {
  empleado_id: number;
  cedula: string;
  nombre: string;
  cargo: string;
  fecha_local: string;
  entrada_id: number | null;
  entrada_hora_local: string | null;
  entrada_origen: string | null;
  salida_id: number | null;
  salida_hora_local: string | null;
  salida_origen: string | null;
  horas_trabajadas: number | null;
  tardanza: boolean;
  estado: 'completa' | 'tardanza' | 'incompleta_sin_salida' | 'ausente';
  observaciones: string;
}

interface JornadaResponse {
  fecha_local: string;
  hora_limite_entrada: string;
  jornadas: JornadaItem[];
}

export function mountAdminDashboardPage(container: HTMLElement): () => void {
  let selectedDate = getCaracasTodayString();
  let data: JornadaResponse | null = null;

  container.innerHTML = `
    <div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between pb-6 border-b border-slate-200">
        <div>
          <h1 class="text-2xl font-bold tracking-tight text-slate-900">Jornada del día</h1>
          <p id="jornada-subtitle" class="mt-1 text-sm text-slate-500">Cargando registros...</p>
        </div>

        <div class="flex flex-wrap items-end gap-3">
          <div>
            <label for="jornada-fecha" class="block text-xs font-semibold text-slate-600 mb-1">Fecha</label>
            <input id="jornada-fecha" type="date" value="${escapeHtml(selectedDate)}" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono focus:border-slate-900 focus:outline-none" />
          </div>
          <div>
            <label for="hora-limite" class="block text-xs font-semibold text-slate-600 mb-1">Límite tardanza</label>
            <div class="flex items-center gap-1.5">
              <input id="hora-limite" type="time" value="08:15" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono focus:border-slate-900 focus:outline-none" />
              <button id="btn-save-limite" type="button" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap">
                Guardar
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Métricas del día -->
      <div id="jornada-kpis" class="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4"></div>

      <!-- Tabla de jornada -->
      <div class="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th class="px-4 py-3">Empleado</th>
                <th class="px-4 py-3">Entrada</th>
                <th class="px-4 py-3">Salida</th>
                <th class="px-4 py-3 text-right">Horas</th>
                <th class="px-4 py-3">Estado</th>
                <th class="px-4 py-3">Observaciones</th>
                <th class="px-4 py-3 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody id="jornada-tbody" class="divide-y divide-slate-100"></tbody>
          </table>
        </div>
      </div>

      <!-- Modal de corrección manual -->
      <div id="correction-modal" class="hidden fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
        <div class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
          <h2 id="modal-title" class="text-lg font-bold text-slate-900">Corregir marcación</h2>
          <p id="modal-emp-label" class="mt-1 text-xs text-slate-500"></p>
          <form id="correction-form" class="mt-4 space-y-4">
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label for="corr-fecha" class="block text-xs font-semibold text-slate-700 mb-1">Fecha</label>
                <input id="corr-fecha" type="date" required class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm font-mono" />
              </div>
              <div>
                <label for="corr-hora" class="block text-xs font-semibold text-slate-700 mb-1">Hora local</label>
                <input id="corr-hora" type="time" step="1" required class="w-full min-h-[40px] rounded-xl border border-slate-300 px-3 py-1.5 text-sm font-mono" />
              </div>
            </div>
            <div>
              <label for="corr-obs" class="block text-xs font-semibold text-slate-700 mb-1">Motivo / Observaciones</label>
              <textarea id="corr-obs" rows="3" required minlength="5" placeholder="Ej. Olvidó marcar salida al finalizar turno" class="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"></textarea>
            </div>
            <div id="corr-error" class="hidden rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800"></div>
            <div class="flex justify-end gap-2 pt-2">
              <button id="btn-cancel-corr" type="button" class="min-h-[40px] rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">Cancelar</button>
              <button type="submit" class="min-h-[40px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800">Guardar corrección</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `;

  const fechaInput = container.querySelector<HTMLInputElement>('#jornada-fecha')!;
  const limiteInput = container.querySelector<HTMLInputElement>('#hora-limite')!;
  const btnSaveLimite = container.querySelector<HTMLButtonElement>('#btn-save-limite')!;
  const subtitleEl = container.querySelector<HTMLElement>('#jornada-subtitle')!;
  const kpisEl = container.querySelector<HTMLElement>('#jornada-kpis')!;
  const tbodyEl = container.querySelector<HTMLElement>('#jornada-tbody')!;
  const modalEl = container.querySelector<HTMLElement>('#correction-modal')!;
  const corrForm = container.querySelector<HTMLFormElement>('#correction-form')!;
  const corrError = container.querySelector<HTMLElement>('#corr-error')!;

  let activeEditTarget:
    | { mode: 'patch'; id: number; fechaOp: string }
    | { mode: 'create'; empleadoId: number; tipo: 'entrada' | 'salida'; fechaOp: string }
    | null = null;

  function renderData(res: JornadaResponse) {
    data = res;
    limiteInput.value = res.hora_limite_entrada;
    subtitleEl.textContent = `${formatCaracasDatePretty(res.fecha_local)} · Límite de entrada ${res.hora_limite_entrada}`;

    const total = res.jornadas.length;
    const presentes = res.jornadas.filter((j) => j.entrada_id !== null).length;
    const tardanzas = res.jornadas.filter((j) => j.tardanza).length;
    const incompletas = res.jornadas.filter((j) => j.estado === 'incompleta_sin_salida').length;
    const ausentes = res.jornadas.filter((j) => j.estado === 'ausente').length;

    kpisEl.innerHTML = `
      <div class="rounded-2xl border border-slate-200 bg-white p-4">
        <p class="text-xs font-medium text-slate-500">Presentes hoy</p>
        <p class="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">${presentes} / ${total}</p>
      </div>
      <div class="rounded-2xl border border-slate-200 bg-white p-4">
        <p class="text-xs font-medium text-slate-500">Tardanzas (&gt; ${escapeHtml(res.hora_limite_entrada)})</p>
        <p class="mt-1 font-mono text-2xl font-bold text-amber-700 tabular-nums">${tardanzas}</p>
      </div>
      <div class="rounded-2xl border border-slate-200 bg-white p-4">
        <p class="text-xs font-medium text-slate-500">Sin salida marcada</p>
        <p class="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">${incompletas}</p>
      </div>
      <div class="rounded-2xl border border-slate-200 bg-white p-4">
        <p class="text-xs font-medium text-slate-500">Ausentes</p>
        <p class="mt-1 font-mono text-2xl font-bold text-rose-700 tabular-nums">${ausentes}</p>
      </div>
    `;

    if (res.jornadas.length === 0) {
      tbodyEl.innerHTML = `
        <tr>
          <td colspan="7" class="px-4 py-10 text-center text-sm text-slate-500">
            No hay empleados activos registrados todavía. Ve a la pestaña Personal para enrolar al equipo.
          </td>
        </tr>
      `;
      return;
    }

    tbodyEl.innerHTML = res.jornadas
      .map((j) => {
        const statusText: Record<JornadaItem['estado'], { label: string; cls: string }> = {
          completa: { label: 'Completa', cls: 'text-emerald-700 font-semibold' },
          tardanza: { label: 'Tardanza', cls: 'text-amber-700 font-semibold' },
          incompleta_sin_salida: { label: 'Sin salida', cls: 'text-amber-700 font-semibold' },
          ausente: { label: 'Ausente', cls: 'text-rose-700 font-semibold' },
        };
        const st = statusText[j.estado];

        return `
          <tr class="hover:bg-slate-50/70">
            <td class="px-4 py-3">
              <div class="font-semibold text-slate-900">${escapeHtml(j.nombre)}</div>
              <div class="text-xs text-slate-500 font-mono tabular-nums">${escapeHtml(j.cedula)} · ${escapeHtml(j.cargo)}</div>
            </td>
            <td class="px-4 py-3 font-mono text-xs tabular-nums">
              ${
                j.entrada_hora_local
                  ? `<span class="${j.tardanza ? 'text-amber-700 font-semibold' : 'text-slate-900'}">${escapeHtml(j.entrada_hora_local)}</span>
                     <div class="text-[11px] text-slate-400 font-sans">${escapeHtml(j.entrada_origen)}</div>`
                  : '<span class="text-slate-400">—</span>'
              }
            </td>
            <td class="px-4 py-3 font-mono text-xs tabular-nums">
              ${
                j.salida_hora_local
                  ? `<span class="text-slate-900">${escapeHtml(j.salida_hora_local)}</span>
                     <div class="text-[11px] text-slate-400 font-sans">${escapeHtml(j.salida_origen)}</div>`
                  : '<span class="text-slate-400">—</span>'
              }
            </td>
            <td class="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
              ${j.horas_trabajadas !== null ? `${j.horas_trabajadas.toFixed(2)} h` : '—'}
            </td>
            <td class="px-4 py-3 text-xs ${st.cls}">${st.label}</td>
            <td class="px-4 py-3 text-xs text-slate-600 max-w-[220px] truncate" title="${escapeHtml(j.observaciones)}">
              ${j.observaciones ? escapeHtml(j.observaciones) : '<span class="text-slate-400">—</span>'}
            </td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              ${
                j.entrada_id
                  ? `<button type="button" data-action="edit-entry" data-emp="${j.empleado_id}" class="text-xs font-semibold text-slate-700 hover:text-slate-950 underline underline-offset-2 mr-2">Editar entrada</button>`
                  : `<button type="button" data-action="add-entry" data-emp="${j.empleado_id}" class="text-xs font-semibold text-emerald-700 hover:text-emerald-900 underline underline-offset-2 mr-2">+ Entrada</button>`
              }
              ${
                j.salida_id
                  ? `<button type="button" data-action="edit-exit" data-emp="${j.empleado_id}" class="text-xs font-semibold text-slate-700 hover:text-slate-950 underline underline-offset-2">Editar salida</button>`
                  : `<button type="button" data-action="add-exit" data-emp="${j.empleado_id}" class="text-xs font-semibold text-amber-700 hover:text-amber-900 underline underline-offset-2">+ Salida</button>`
              }
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function loadJornada() {
    tbodyEl.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-sm text-slate-500">Cargando...</td></tr>`;
    try {
      const res = await apiFetch<JornadaResponse>(
        `/api/asistencias?view=jornada&fecha=${encodeURIComponent(selectedDate)}`
      );
      renderData(res);
    } catch (err) {
      const msg = err instanceof ApiHttpError ? err.message : 'Error cargando jornada.';
      tbodyEl.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-sm text-rose-700">${escapeHtml(msg)}</td></tr>`;
    }
  }

  tbodyEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
    if (!btn || !data) return;
    const empId = Number(btn.dataset.emp);
    const row = data.jornadas.find((j) => j.empleado_id === empId);
    if (!row) return;

    const action = btn.dataset.action;
    const titleEl = container.querySelector<HTMLElement>('#modal-title')!;
    const empLabelEl = container.querySelector<HTMLElement>('#modal-emp-label')!;
    const corrFecha = container.querySelector<HTMLInputElement>('#corr-fecha')!;
    const corrHora = container.querySelector<HTMLInputElement>('#corr-hora')!;
    const corrObs = container.querySelector<HTMLTextAreaElement>('#corr-obs')!;

    corrError.classList.add('hidden');
    corrObs.value = '';
    empLabelEl.textContent = `${row.nombre} (${row.cedula})`;
    corrFecha.value = row.fecha_local;

    if (action === 'edit-entry' && row.entrada_id) {
      activeEditTarget = { mode: 'patch', id: row.entrada_id, fechaOp: row.fecha_local };
      titleEl.textContent = 'Corregir hora de entrada';
      corrHora.value = row.entrada_hora_local || '08:00:00';
    } else if (action === 'edit-exit' && row.salida_id) {
      activeEditTarget = { mode: 'patch', id: row.salida_id, fechaOp: row.fecha_local };
      titleEl.textContent = 'Corregir hora de salida';
      corrHora.value = row.salida_hora_local || '17:00:00';
    } else if (action === 'add-entry') {
      activeEditTarget = { mode: 'create', empleadoId: row.empleado_id, tipo: 'entrada', fechaOp: row.fecha_local };
      titleEl.textContent = 'Registrar entrada manual';
      corrHora.value = '08:00:00';
    } else if (action === 'add-exit') {
      activeEditTarget = { mode: 'create', empleadoId: row.empleado_id, tipo: 'salida', fechaOp: row.fecha_local };
      titleEl.textContent = 'Registrar salida manual';
      corrHora.value = '17:00:00';
    } else {
      return;
    }

    modalEl.classList.remove('hidden');
  });

  container.querySelector('#btn-cancel-corr')!.addEventListener('click', () => {
    modalEl.classList.add('hidden');
  });

  corrForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeEditTarget) return;
    corrError.classList.add('hidden');

    const fechaVal = container.querySelector<HTMLInputElement>('#corr-fecha')!.value;
    const horaVal = container.querySelector<HTMLInputElement>('#corr-hora')!.value;
    const obsVal = container.querySelector<HTMLTextAreaElement>('#corr-obs')!.value.trim();

    try {
      if (activeEditTarget.mode === 'patch') {
        await apiFetch(`/api/asistencias/${activeEditTarget.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fecha_local: fechaVal,
            hora_local: horaVal,
            observaciones: obsVal,
          }),
        });
      } else {
        await apiFetch('/api/asistencias/manual', {
          method: 'POST',
          body: JSON.stringify({
            empleado_id: activeEditTarget.empleadoId,
            tipo: activeEditTarget.tipo,
            fecha_local: fechaVal,
            hora_local: horaVal,
            fecha_operativa: activeEditTarget.fechaOp,
            observaciones: obsVal,
          }),
        });
      }
      modalEl.classList.add('hidden');
      await loadJornada();
    } catch (err) {
      corrError.textContent = err instanceof ApiHttpError ? err.message : 'Error guardando corrección.';
      corrError.classList.remove('hidden');
    }
  });

  fechaInput.addEventListener('change', () => {
    selectedDate = fechaInput.value || getCaracasTodayString();
    void loadJornada();
  });

  btnSaveLimite.addEventListener('click', async () => {
    btnSaveLimite.disabled = true;
    try {
      await apiFetch('/api/configuracion', {
        method: 'PATCH',
        body: JSON.stringify({ hora_limite_entrada: limiteInput.value }),
      });
      await loadJornada();
    } finally {
      btnSaveLimite.disabled = false;
    }
  });

  void loadJornada();
  return () => {};
}
