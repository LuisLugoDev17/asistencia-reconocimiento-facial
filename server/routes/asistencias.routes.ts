import bcrypt from 'bcrypt';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/client.ts';
import { requireAdmin } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  AppError,
  getConfigValue,
  getFilteredPairings,
  getJornadaDelDia,
  getMonthlySummary,
  resolveAttendanceAction,
} from '../services/attendance.service.ts';
import { formatFullName, matchEmployeeLinear } from '../services/biometrics.service.ts';
import {
  caracasLocalToUtcIso,
  toCaracasDate,
  toCaracasTime,
} from '../services/timezone.service.ts';

export const asistenciasRouter = Router();

const pinLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 20,
  message: 'Demasiados intentos con PIN.',
});

const attendanceBaseSchema = z.object({
  tipo: z.enum(['entrada', 'salida']).optional(),
  client_request_id: z.string().uuid().optional(),
  client_timestamp_utc: z.string().datetime().optional(),
  coords: z
    .object({
      lat: z.number().finite(),
      lng: z.number().finite(),
    })
    .optional(),
});

const facialMarkSchema = attendanceBaseSchema.extend({
  modo: z.literal('facial').optional().default('facial'),
  vector: z.array(z.number().finite()).length(128, 'Vector facial inválido'),
});

const pinMarkSchema = attendanceBaseSchema.extend({
  modo: z.literal('pin'),
  cedula: z.string().trim().min(5).max(20),
  pin: z.string().regex(/^\d{4}$/, 'El PIN debe tener 4 dígitos'),
});

const markBodySchema = z.union([pinMarkSchema, facialMarkSchema]);

asistenciasRouter.post('/asistencia', (req, res, next) => {
  if (req.body && req.body.modo === 'pin') {
    pinLimiter(req, res, next);
    return;
  }
  next();
}, (req, res) => {
  const parsed = markBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Solicitud de marcación inválida',
    });
    return;
  }

  const data = parsed.data;

  // Idempotency check (for double-click or offline queue retry)
  if (data.client_request_id) {
    const existing = db
      .prepare(
        `SELECT a.id, a.tipo, a.timestamp_utc, a.fecha_local, a.origen,
                e.primer_nombre, e.segundo_nombre, e.primer_apellido, e.segundo_apellido, e.cargo, e.cedula
         FROM asistencias a
         JOIN empleados e ON e.id = a.empleado_id
         WHERE a.client_request_id = ?`
      )
      .get(data.client_request_id) as
      | {
          id: number;
          tipo: 'entrada' | 'salida';
          timestamp_utc: string;
          fecha_local: string;
          origen: string;
          primer_nombre: string;
          segundo_nombre: string;
          primer_apellido: string;
          segundo_apellido: string;
          cargo: string;
          cedula: string;
        }
      | undefined;

    if (existing) {
      res.status(200).json({
        idempotent: true,
        registro: {
          id: existing.id,
          tipo: existing.tipo,
          timestamp_utc: existing.timestamp_utc,
          fecha_local: existing.fecha_local,
          hora_local_caracas: toCaracasTime(existing.timestamp_utc),
          origen: existing.origen,
          empleado: {
            cedula: existing.cedula,
            nombre: formatFullName(existing),
            cargo: existing.cargo,
          },
        },
      });
      return;
    }
  }

  // Validate offline client timestamp if provided (within 72h past and +2m clock skew)
  const nowMs = Date.now();
  let effectiveUtcIso = new Date(nowMs).toISOString();
  if (data.client_timestamp_utc) {
    const clientMs = Date.parse(data.client_timestamp_utc);
    if (
      !Number.isFinite(clientMs) ||
      clientMs > nowMs + 2 * 60 * 1000 ||
      clientMs < nowMs - 72 * 60 * 60 * 1000
    ) {
      res.status(400).json({
        error: 'INVALID_TIMESTAMP',
        message: 'La marca de tiempo está fuera del rango permitido.',
      });
      return;
    }
    effectiveUtcIso = new Date(clientMs).toISOString();
  }

  // Identify employee
  let matchedEmp: {
    id: number;
    cedula: string;
    nombre: string;
    cargo: string;
  };
  let origen: 'facial' | 'pin';
  let distance: number | null = null;

  if (data.modo === 'pin') {
    const empRow = db
      .prepare(
        `SELECT id, cedula, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, cargo, pin_hash
         FROM empleados
         WHERE cedula = ? AND activo = 1`
      )
      .get(data.cedula) as
      | {
          id: number;
          cedula: string;
          primer_nombre: string;
          segundo_nombre: string;
          primer_apellido: string;
          segundo_apellido: string;
          cargo: string;
          pin_hash: string;
        }
      | undefined;

    if (!empRow || !bcrypt.compareSync(data.pin, empRow.pin_hash)) {
      res.status(401).json({
        error: 'INVALID_PIN',
        message: 'Cédula o PIN de respaldo incorrecto.',
      });
      return;
    }

    matchedEmp = {
      id: empRow.id,
      cedula: empRow.cedula,
      nombre: formatFullName(empRow),
      cargo: empRow.cargo,
    };
    origen = 'pin';
  } else {
    const match = matchEmployeeLinear(data.vector);
    if (!match.matched) {
      if (match.reason === 'AMBIGUOUS') {
        res.status(409).json({
          error: 'AMBIGUOUS_MATCH',
          message: 'Coincidencia facial ambigua. Intenta de nuevo o usa tu PIN de respaldo.',
        });
        return;
      }
      res.status(404).json({
        error: 'NO_MATCH',
        message: 'Rostro no reconocido. Acércate con buena luz o usa tu PIN de respaldo.',
      });
      return;
    }

    matchedEmp = {
      id: match.employee.id,
      cedula: match.employee.cedula,
      nombre: formatFullName(match.employee),
      cargo: match.employee.cargo,
    };
    origen = 'facial';
    distance = match.distance;
  }

  try {
    const created = db.transaction(() => {
      const resolved = resolveAttendanceAction(matchedEmp.id, effectiveUtcIso, data.tipo);
      const info = db
        .prepare(
          `INSERT INTO asistencias
           (empleado_id, tipo, timestamp_utc, fecha_local, origen, observaciones, client_request_id)
           VALUES (?, ?, ?, ?, ?, '', ?)`
        )
        .run(
          matchedEmp.id,
          resolved.tipo,
          effectiveUtcIso,
          resolved.fechaLocalOperativa,
          origen,
          data.client_request_id ?? null
        );

      return {
        id: Number(info.lastInsertRowid),
        tipo: resolved.tipo,
        fecha_local: resolved.fechaLocalOperativa,
      };
    })();

    res.status(201).json({
      idempotent: false,
      registro: {
        id: created.id,
        tipo: created.tipo,
        timestamp_utc: effectiveUtcIso,
        fecha_local: created.fecha_local,
        hora_local_caracas: toCaracasTime(effectiveUtcIso),
        origen,
        distancia: distance,
        empleado: matchedEmp,
      },
    });
  } catch (err) {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    const sqliteErr = err as { code?: string };
    if (sqliteErr?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({
        error: 'DUPLICATE_MARK',
        message: 'Ya existe una marcación de este tipo para hoy.',
      });
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Error registrando asistencia.' });
  }
});

asistenciasRouter.get('/asistencias', requireAdmin, (req, res) => {
  const hoyLocal = toCaracasDate(new Date().toISOString());
  const view = String(req.query.view || 'jornada');

  if (view === 'jornada') {
    const fecha = typeof req.query.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha)
      ? req.query.fecha
      : hoyLocal;
    res.json(getJornadaDelDia(fecha));
    return;
  }

  const defaultDesde = `${hoyLocal.slice(0, 7)}-01`;
  const desde =
    typeof req.query.desde === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.desde)
      ? req.query.desde
      : defaultDesde;
  const hasta =
    typeof req.query.hasta === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.hasta)
      ? req.query.hasta
      : hoyLocal;

  if (view === 'mensual') {
    res.json({
      desde,
      hasta,
      hora_limite_entrada: getConfigValue('hora_limite_entrada', '08:15'),
      resumen: getMonthlySummary(desde, hasta),
    });
    return;
  }

  const empleadoId = req.query.empleado_id ? Number(req.query.empleado_id) : undefined;
  const tipo =
    req.query.tipo === 'entrada' || req.query.tipo === 'salida' ? req.query.tipo : undefined;

  res.json({
    desde,
    hasta,
    hora_limite_entrada: getConfigValue('hora_limite_entrada', '08:15'),
    registros: getFilteredPairings({
      desde,
      hasta,
      empleadoId: empleadoId && Number.isInteger(empleadoId) ? empleadoId : undefined,
      tipo,
    }),
  });
});

const patchMarkSchema = z.object({
  fecha_local: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida').optional(),
  hora_local: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, 'Hora inválida (HH:mm)'),
  observaciones: z.string().trim().min(5, 'Indica el motivo en observaciones (mín. 5 caracteres)').max(300),
});

asistenciasRouter.patch('/asistencias/:id', requireAdmin, (req, res) => {
  const markId = Number(req.params.id);
  if (!Number.isInteger(markId) || markId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'ID inválido' });
    return;
  }

  const parsed = patchMarkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Datos inválidos',
    });
    return;
  }

  const existing = db
    .prepare('SELECT id, fecha_local, tipo FROM asistencias WHERE id = ?')
    .get(markId) as { id: number; fecha_local: string; tipo: 'entrada' | 'salida' } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Registro no encontrado' });
    return;
  }

  const targetFecha = parsed.data.fecha_local || existing.fecha_local;
  const newUtcIso = caracasLocalToUtcIso(targetFecha, parsed.data.hora_local);

  db.prepare(
    `UPDATE asistencias
     SET timestamp_utc = ?, fecha_local = ?, origen = 'manual', observaciones = ?, modificado_por = ?
     WHERE id = ?`
  ).run(newUtcIso, targetFecha, parsed.data.observaciones, req.session.adminId ?? null, markId);

  res.json({ ok: true, timestamp_utc: newUtcIso, fecha_local: targetFecha });
});

const manualCreateSchema = z.object({
  empleado_id: z.number().int().positive(),
  tipo: z.enum(['entrada', 'salida']),
  fecha_local: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hora_local: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
  fecha_operativa: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  observaciones: z.string().trim().min(5, 'Motivo obligatorio (mín. 5 caracteres)').max(300),
});

asistenciasRouter.post('/asistencias/manual', requireAdmin, (req, res) => {
  const parsed = manualCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Datos inválidos',
    });
    return;
  }

  const d = parsed.data;
  const utcIso = caracasLocalToUtcIso(d.fecha_local, d.hora_local);
  const fechaOp = d.fecha_operativa || d.fecha_local;

  try {
    const info = db
      .prepare(
        `INSERT INTO asistencias
         (empleado_id, tipo, timestamp_utc, fecha_local, origen, observaciones, modificado_por)
         VALUES (?, ?, ?, ?, 'manual', ?, ?)`
      )
      .run(
        d.empleado_id,
        d.tipo,
        utcIso,
        fechaOp,
        d.observaciones,
        req.session.adminId ?? null
      );

    res.status(201).json({ ok: true, id: Number(info.lastInsertRowid) });
  } catch (err) {
    const sqliteErr = err as { code?: string };
    if (sqliteErr?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({
        error: 'DUPLICATE_MARK',
        message: 'Ya existe un registro de ese tipo para esa fecha. Edita el existente.',
      });
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'No se pudo crear el registro manual.' });
  }
});

const configSchema = z.object({
  hora_limite_entrada: z.string().regex(/^\d{2}:\d{2}$/, 'Formato HH:mm requerido'),
});

asistenciasRouter.patch('/configuracion', requireAdmin, (req, res) => {
  const parsed = configSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Configuración inválida',
    });
    return;
  }

  db.prepare(`INSERT OR REPLACE INTO configuracion (clave, valor) VALUES ('hora_limite_entrada', ?)`).run(
    parsed.data.hora_limite_entrada
  );
  res.json({ ok: true, hora_limite_entrada: parsed.data.hora_limite_entrada });
});
