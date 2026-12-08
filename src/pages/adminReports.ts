import { apiFetch, ApiHttpError } from '../api/client.ts';
import { downloadAttendanceCsv } from '../utils/csv.ts';
import { escapeHtml, getCaracasTodayString } from '../utils/dom.ts';

interface PairingRow {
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
  observaciones: string;
}

interface MonthlySummaryRow {
  empleado_id: number;
  cedula: string;
  nombre: string;
  cargo: string;
  dias_laborables_rango: number;
  dias_trabajados: number;
  total_horas: number;
  tardanzas: number;
  ausencias: number;
  incompletas: number;
}

export function mountAdminReportsPage(container: HTMLElement): () => void {
  const hoy = getCaracasTodayString();
  const inicioMes = `${hoy.slice(0, 7)}-01`;
  let activeTab: 'detalle' | 'mensual' = 'detalle';
  let lastRegistros: PairingRow[] = [];

  container.innerHTML = `
    <div class="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between pb-6 border-b border-slate-200">
        <div>
          <h1 class="text-2xl font-bold tracking-tight text-slate-900">Reportes y exportación</h1>
          <p class="mt-1 text-sm text-slate-500">Consulta histórica por rango de fechas, resumen mensual y descarga CSV compatible con Excel.</p>
        </div>
        <button id="btn-export-csv" type="button" class="min-h-[44px] rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 whitespace-nowrap">
          Exportar CSV
        </button>
      </div>

      <!-- Filtros y selector de vista -->
      <div class="mt-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div class="flex flex-wrap items-end gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Desde</label>
            <input id="rep-desde" type="date" value="${escapeHtml(inicioMes)}" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Hasta</label>
            <input id="rep-hasta" type="date" value="${escapeHtml(hoy)}" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Empleado</label>
            <select id="rep-emp" class="min-h-[40px] rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm">
              <option value="">Todos los empleados</option>
            </select>
          </div>
          <button id="btn-apply-filter" type="button" class="min-h-[40px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap">
            Consultar
          </button>
        </div>

        <div class="inline-flex rounded-xl bg-slate-100 p-1" role="tablist">
          <button type="button" data-tab="detalle" class="rep-tab min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-semibold bg-white text-slate-900 shadow-xs whitespace-nowrap">Detalle diario</button>
          <button type="button" data-tab="mensual" class="rep-tab min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 whitespace-nowrap">Resumen mensual</button>
        </div>
      </div>

      <div id="rep-table-wrap" class="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white"></div>
    </div>
  `;

  const desdeEl = container.querySelector<HTMLInputElement>('#rep-desde')!;
  const hastaEl = container.querySelector<HTMLInputElement>('#rep-hasta')!;
  const empSelect = container.querySelector<HTMLSelectElement>('#rep-emp')!;
  const tableWrap = container.querySelector<HTMLElement>('#rep-table-wrap')!;
  const tabBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.rep-tab'));

  async function loadEmployeeOptions() {
    try {
      const res = await apiFetch<{ empleados: Array<{ id: number; nombre_completo: string; cedula: string }> }>(
        '/api/empleados'
      );
      for (const e of res.empleados) {
        const opt = document.createElement('option');
        opt.value = String(e.id);
        opt.textContent = `${e.nombre_completo} (${e.cedula})`;
        empSelect.appendChild(opt);
      }
    } catch {
      // Ignore option load error
    }
  }

  async function loadReport() {
    tableWrap.innerHTML = `<div class="p-8 text-center text-sm text-slate-500">Cargando reporte...</div>`;
    const desde = desdeEl.value;
    const hasta = hastaEl.value;
    const empId = empSelect.value;

    try {
      if (activeTab === 'detalle') {
        const qs = new URLSearchParams({ view: 'registros', desde, hasta });
        if (empId) qs.set('empleado_id', empId);
        const res = await apiFetch<{ registros: PairingRow[] }>(`/api/asistencias?${qs.toString()}`);
        lastRegistros = res.registros;

        if (res.registros.length === 0) {
          tableWrap.innerHTML = `<div class="p-10 text-center text-sm text-slate-500">No hay marcaciones registradas en el rango seleccionado.</div>`;
          return;
        }

        tableWrap.innerHTML = `
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th class="px-4 py-3">Fecha</th>
                  <th class="px-4 py-3">Cédula</th>
                  <th class="px-4 py-3">Empleado</th>
                  <th class="px-4 py-3">Entrada</th>
                  <th class="px-4 py-3">Salida</th>
                  <th class="px-4 py-3 text-right">Horas</th>
                  <th class="px-4 py-3">Observaciones</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${res.registros
                  .map(
                    (r) => `
                  <tr class="hover:bg-slate-50/70">
                    <td class="px-4 py-3 font-mono text-xs tabular-nums">${escapeHtml(r.fecha_local)}</td>
                    <td class="px-4 py-3 font-mono text-xs tabular-nums">${escapeHtml(r.cedula)}</td>
                    <td class="px-4 py-3 font-semibold text-slate-900">${escapeHtml(r.nombre)}</td>
                    <td class="px-4 py-3 font-mono text-xs tabular-nums ${r.tardanza ? 'text-amber-700 font-semibold' : ''}">
                      ${r.entrada_hora_local ? `${escapeHtml(r.entrada_hora_local)} (${escapeHtml(r.entrada_origen)})` : '—'}
                    </td>
                    <td class="px-4 py-3 font-mono text-xs tabular-nums">
                      ${r.salida_hora_local ? `${escapeHtml(r.salida_hora_local)} (${escapeHtml(r.salida_origen)})` : '—'}
                    </td>
                    <td class="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                      ${r.horas_trabajadas !== null ? `${r.horas_trabajadas.toFixed(2)} h` : '—'}
                    </td>
                    <td class="px-4 py-3 text-xs text-slate-600">${r.observaciones ? escapeHtml(r.observaciones) : '—'}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `;
      } else {
        const qs = new URLSearchParams({ view: 'mensual', desde, hasta });
        const res = await apiFetch<{ resumen: MonthlySummaryRow[] }>(`/api/asistencias?${qs.toString()}`);

        if (res.resumen.length === 0) {
          tableWrap.innerHTML = `<div class="p-10 text-center text-sm text-slate-500">Sin empleados activos para resumir.</div>`;
          return;
        }

        tableWrap.innerHTML = `
          <div class="overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th class="px-4 py-3">Empleado</th>
                  <th class="px-4 py-3 text-right">Días trabajados</th>
                  <th class="px-4 py-3 text-right">Total horas</th>
                  <th class="px-4 py-3 text-right">Tardanzas</th>
                  <th class="px-4 py-3 text-right">Ausencias</th>
                  <th class="px-4 py-3 text-right">Sin salida</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${res.resumen
                  .map(
                    (s) => `
                  <tr class="hover:bg-slate-50/70">
                    <td class="px-4 py-3">
                      <div class="font-semibold text-slate-900">${escapeHtml(s.nombre)}</div>
                      <div class="text-xs font-mono text-slate-500 tabular-nums">${escapeHtml(s.cedula)} · ${escapeHtml(s.cargo)}</div>
                    </td>
                    <td class="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums">${s.dias_trabajados} / ${s.dias_laborables_rango}</td>
                    <td class="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">${s.total_horas.toFixed(2)} h</td>
                    <td class="px-4 py-3 text-right font-mono text-xs tabular-nums ${s.tardanzas > 0 ? 'text-amber-700 font-semibold' : ''}">${s.tardanzas}</td>
                    <td class="px-4 py-3 text-right font-mono text-xs tabular-nums ${s.ausencias > 0 ? 'text-rose-700 font-semibold' : ''}">${s.ausencias}</td>
                    <td class="px-4 py-3 text-right font-mono text-xs tabular-nums">${s.incompletas}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    } catch (err) {
      const msg = err instanceof ApiHttpError ? err.message : 'Error generando reporte.';
      tableWrap.innerHTML = `<div class="p-8 text-center text-sm text-rose-700">${escapeHtml(msg)}</div>`;
    }
  }

  for (const btn of tabBtns) {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab as 'detalle' | 'mensual';
      for (const b of tabBtns) {
        const active = b.dataset.tab === activeTab;
        b.className = active
          ? 'rep-tab min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-semibold bg-white text-slate-900 shadow-xs whitespace-nowrap'
          : 'rep-tab min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 whitespace-nowrap';
      }
      void loadReport();
    });
  }

  container.querySelector('#btn-apply-filter')!.addEventListener('click', () => void loadReport());

  container.querySelector('#btn-export-csv')!.addEventListener('click', async () => {
    const qs = new URLSearchParams({
      view: 'registros',
      desde: desdeEl.value,
      hasta: hastaEl.value,
    });
    if (empSelect.value) qs.set('empleado_id', empSelect.value);
    const data = lastRegistros.length
      ? { registros: lastRegistros }
      : await apiFetch<{ registros: PairingRow[] }>(`/api/asistencias?${qs.toString()}`);

    downloadAttendanceCsv(
      data.registros.map((r) => ({
        cedula: r.cedula,
        nombre: r.nombre,
        fecha: r.fecha_local,
        entrada: r.entrada_hora_local || '',
        salida: r.salida_hora_local || '',
        horas_trabajadas: r.horas_trabajadas !== null ? r.horas_trabajadas.toFixed(2) : '',
        observaciones: r.observaciones || '',
      })),
      `asistencias_${desdeEl.value}_a_${hastaEl.value}.csv`
    );
  });

  void loadEmployeeOptions();
  void loadReport();
  return () => {};
}
