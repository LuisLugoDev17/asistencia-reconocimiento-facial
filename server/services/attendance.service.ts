import { db } from '../db/client.ts';
import { formatFullName } from './biometrics.service.ts';
import {
  getBusinessDaysInRange,
  toCaracasDate,
  toCaracasShortTime,
  toCaracasTime,
} from './timezone.service.ts';

export class AppError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getConfigValue(clave: string, fallback: string): string {
  const row = db
    .prepare('SELECT valor FROM configuracion WHERE clave = ?')
    .get(clave) as { valor: string } | undefined;
  return row ? row.valor : fallback;
}

export function calcWorkedHours(entradaUtc?: string | null, salidaUtc?: string | null): number | null {
  if (!entradaUtc || !salidaUtc) return null;
  const diffMs = Date.parse(salidaUtc) - Date.parse(entradaUtc);
  if (!Number.isFinite(diffMs) || diffMs < 0) return null;
  return Math.round((diffMs / 3_600_000) * 100) / 100;
}

export function resolveAttendanceAction(
  empleadoId: number,
  nowUtcIso: string,
  requestedTipo?: 'entrada' | 'salida'
): { tipo: 'entrada' | 'salida'; fechaLocalOperativa: string } {
  const hoyLocal = toCaracasDate(nowUtcIso);

  // Validación diaria deshabilitada temporalmente para pruebas:
  // alterna entrada -> salida -> entrada sin bloquear marcaciones repetidas.
  if (requestedTipo) {
    return { tipo: requestedTipo, fechaLocalOperativa: hoyLocal };
  }

  const ultimaMarca = db
    .prepare(
      `SELECT tipo
       FROM asistencias
       WHERE empleado_id = ?
       ORDER BY id DESC
       LIMIT 1`
    )
    .get(empleadoId) as { tipo: 'entrada' | 'salida' } | undefined;

  const tipoAlternado: 'entrada' | 'salida' =
    ultimaMarca?.tipo === 'entrada' ? 'salida' : 'entrada';

  return { tipo: tipoAlternado, fechaLocalOperativa: hoyLocal };
}

export interface JornadaRow {
  empleado_id: number;
  cedula: string;
  nombre: string;
  cargo: string;
  fecha_local: string;
  entrada_id: number | null;
  entrada_utc: string | null;
  entrada_hora_local: string | null;
  entrada_origen: string | null;
  salida_id: number | null;
  salida_utc: string | null;
  salida_hora_local: string | null;
  salida_origen: string | null;
  horas_trabajadas: number | null;
  tardanza: boolean;
  estado: 'completa' | 'tardanza' | 'incompleta_sin_salida' | 'ausente';
  observaciones: string;
}

export function getJornadaDelDia(fechaLocal: string): {
  fecha_local: string;
  hora_limite_entrada: string;
  jornadas: JornadaRow[];
} {
  const horaLimite = getConfigValue('hora_limite_entrada', '08:15');

  const empleados = db
    .prepare(
      `SELECT id, cedula, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, cargo
       FROM empleados
       WHERE activo = 1
       ORDER BY primer_apellido ASC, primer_nombre ASC`
    )
    .all() as Array<{
    id: number;
    cedula: string;
    primer_nombre: string;
    segundo_nombre: string;
    primer_apellido: string;
    segundo_apellido: string;
    cargo: string;
  }>;

  const marcas = db
    .prepare(
      `SELECT id, empleado_id, tipo, timestamp_utc, origen, observaciones
       FROM asistencias
       WHERE fecha_local = ?`
    )
    .all(fechaLocal) as Array<{
    id: number;
    empleado_id: number;
    tipo: 'entrada' | 'salida';
    timestamp_utc: string;
    origen: string;
    observaciones: string;
  }>;

  const mapByEmp = new Map<
    number,
    {
      entrada?: typeof marcas[number];
      salida?: typeof marcas[number];
    }
  >();

  for (const m of marcas) {
    const entry = mapByEmp.get(m.empleado_id) ?? {};
    if (m.tipo === 'entrada') entry.entrada = m;
    if (m.tipo === 'salida') entry.salida = m;
    mapByEmp.set(m.empleado_id, entry);
  }

  const jornadas: JornadaRow[] = empleados.map((emp) => {
    const pair = mapByEmp.get(emp.id);
    const entrada = pair?.entrada;
    const salida = pair?.salida;

    const entradaShort = entrada ? toCaracasShortTime(entrada.timestamp_utc) : null;
    const tardanza = Boolean(entradaShort && entradaShort > horaLimite);
    const horas = calcWorkedHours(entrada?.timestamp_utc, salida?.timestamp_utc);

    let estado: JornadaRow['estado'] = 'ausente';
    if (entrada && !salida) {
      estado = 'incompleta_sin_salida';
    } else if (entrada && salida) {
      estado = tardanza ? 'tardanza' : 'completa';
    }

    const obs = [entrada?.observaciones, salida?.observaciones]
      .map((s) => (s ?? '').trim())
      .filter(Boolean)
      .join(' | ');

    return {
      empleado_id: emp.id,
      cedula: emp.cedula,
      nombre: formatFullName(emp),
      cargo: emp.cargo,
      fecha_local: fechaLocal,
      entrada_id: entrada?.id ?? null,
      entrada_utc: entrada?.timestamp_utc ?? null,
      entrada_hora_local: entrada ? toCaracasTime(entrada.timestamp_utc) : null,
      entrada_origen: entrada?.origen ?? null,
      salida_id: salida?.id ?? null,
      salida_utc: salida?.timestamp_utc ?? null,
      salida_hora_local: salida ? toCaracasTime(salida.timestamp_utc) : null,
      salida_origen: salida?.origen ?? null,
      horas_trabajadas: horas,
      tardanza,
      estado,
      observaciones: obs,
    };
  });

  return { fecha_local: fechaLocal, hora_limite_entrada: horaLimite, jornadas };
}

export function getFilteredPairings(params: {
  desde: string;
  hasta: string;
  empleadoId?: number;
  tipo?: 'entrada' | 'salida';
}) {
  const conditions = ['a.fecha_local >= ?', 'a.fecha_local <= ?'];
  const values: Array<string | number> = [params.desde, params.hasta];

  if (params.empleadoId) {
    conditions.push('a.empleado_id = ?');
    values.push(params.empleadoId);
  }
  if (params.tipo) {
    conditions.push('a.tipo = ?');
    values.push(params.tipo);
  }

  const rawRows = db
    .prepare(
      `SELECT a.id, a.empleado_id, a.tipo, a.timestamp_utc, a.fecha_local, a.origen, a.observaciones,
              e.cedula, e.primer_nombre, e.segundo_nombre, e.primer_apellido, e.segundo_apellido, e.cargo
       FROM asistencias a
       JOIN empleados e ON e.id = a.empleado_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY a.fecha_local DESC, e.primer_apellido ASC, a.timestamp_utc ASC`
    )
    .all(...values) as Array<{
    id: number;
    empleado_id: number;
    tipo: 'entrada' | 'salida';
    timestamp_utc: string;
    fecha_local: string;
    origen: string;
    observaciones: string;
    cedula: string;
    primer_nombre: string;
    segundo_nombre: string;
    primer_apellido: string;
    segundo_apellido: string;
    cargo: string;
  }>;

  const horaLimite = getConfigValue('hora_limite_entrada', '08:15');
  const grouped = new Map<
    string,
    {
      empleado_id: number;
      cedula: string;
      nombre: string;
      cargo: string;
      fecha_local: string;
      entrada_id: number | null;
      entrada_utc: string | null;
      entrada_hora_local: string | null;
      entrada_origen: string | null;
      salida_id: number | null;
      salida_utc: string | null;
      salida_hora_local: string | null;
      salida_origen: string | null;
      horas_trabajadas: number | null;
      tardanza: boolean;
      observaciones: string;
    }
  >();

  for (const r of rawRows) {
    const key = `${r.empleado_id}:${r.fecha_local}`;
    const existing = grouped.get(key) ?? {
      empleado_id: r.empleado_id,
      cedula: r.cedula,
      nombre: formatFullName(r),
      cargo: r.cargo,
      fecha_local: r.fecha_local,
      entrada_id: null,
      entrada_utc: null,
      entrada_hora_local: null,
      entrada_origen: null,
      salida_id: null,
      salida_utc: null,
      salida_hora_local: null,
      salida_origen: null,
      horas_trabajadas: null,
      tardanza: false,
      observaciones: '',
    };

    if (r.tipo === 'entrada') {
      existing.entrada_id = r.id;
      existing.entrada_utc = r.timestamp_utc;
      existing.entrada_hora_local = toCaracasTime(r.timestamp_utc);
      existing.entrada_origen = r.origen;
      existing.tardanza = toCaracasShortTime(r.timestamp_utc) > horaLimite;
    } else {
      existing.salida_id = r.id;
      existing.salida_utc = r.timestamp_utc;
      existing.salida_hora_local = toCaracasTime(r.timestamp_utc);
      existing.salida_origen = r.origen;
    }

    const obsList = [existing.observaciones, r.observaciones]
      .map((s) => s.trim())
      .filter(Boolean);
    existing.observaciones = Array.from(new Set(obsList)).join(' | ');
    existing.horas_trabajadas = calcWorkedHours(existing.entrada_utc, existing.salida_utc);
    grouped.set(key, existing);
  }

  return Array.from(grouped.values());
}

export function getMonthlySummary(desde: string, hasta: string) {
  const horaLimite = getConfigValue('hora_limite_entrada', '08:15');
  const businessDays = getBusinessDaysInRange(desde, hasta);
  const totalBusinessDays = businessDays.length;

  const empleados = db
    .prepare(
      `SELECT id, cedula, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, cargo, activo
       FROM empleados
       WHERE activo = 1
       ORDER BY primer_apellido ASC, primer_nombre ASC`
    )
    .all() as Array<{
    id: number;
    cedula: string;
    primer_nombre: string;
    segundo_nombre: string;
    primer_apellido: string;
    segundo_apellido: string;
    cargo: string;
    activo: number;
  }>;

  const pairings = getFilteredPairings({ desde, hasta });

  return empleados.map((emp) => {
    const empDays = pairings.filter((p) => p.empleado_id === emp.id && p.entrada_utc !== null);
    const diasTrabajados = empDays.length;
    const totalHoras = Math.round(
      empDays.reduce((acc, d) => acc + (d.horas_trabajadas ?? 0), 0) * 100
    ) / 100;
    const tardanzas = empDays.filter(
      (d) => d.entrada_utc && toCaracasShortTime(d.entrada_utc) > horaLimite
    ).length;
    const incompletas = empDays.filter((d) => !d.salida_utc).length;
    const workedDates = new Set(empDays.map((d) => d.fecha_local));
    const ausencias = businessDays.filter((d) => !workedDates.has(d)).length;

    return {
      empleado_id: emp.id,
      cedula: emp.cedula,
      nombre: formatFullName(emp),
      cargo: emp.cargo,
      dias_laborables_rango: totalBusinessDays,
      dias_trabajados: diasTrabajados,
      total_horas: totalHoras,
      tardanzas,
      ausencias,
      incompletas,
    };
  });
}
