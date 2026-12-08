import bcrypt from 'bcrypt';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/client.ts';
import { requireAdmin } from '../middleware/auth.ts';
import { formatFullName } from '../services/biometrics.service.ts';

export const empleadosRouter = Router();

const vectorSchema = z
  .array(z.number().finite())
  .length(128, 'El vector facial debe tener exactamente 128 dimensiones');

const createEmployeeSchema = z.object({
  cedula: z.string().trim().min(5, 'Cédula requerida').max(20),
  primer_nombre: z.string().trim().min(2, 'Primer nombre requerido').max(50),
  primer_apellido: z.string().trim().min(2, 'Primer apellido requerido').max(50),
  segundo_nombre: z.string().trim().max(50).optional().default(''),
  segundo_apellido: z.string().trim().max(50).optional().default(''),
  cargo: z.string().trim().min(2, 'Cargo requerido').max(80),
  pin: z.string().regex(/^\d{4}$/, 'El PIN debe ser de exactamente 4 dígitos'),
  vector_facial: vectorSchema,
});

const updateEmployeeSchema = z.object({
  primer_nombre: z.string().trim().min(2).max(50).optional(),
  primer_apellido: z.string().trim().min(2).max(50).optional(),
  segundo_nombre: z.string().trim().max(50).optional(),
  segundo_apellido: z.string().trim().max(50).optional(),
  cargo: z.string().trim().min(2).max(80).optional(),
  activo: z.boolean().optional(),
  pin: z.string().regex(/^\d{4}$/).optional(),
  vector_facial: vectorSchema.optional(),
});

empleadosRouter.get('/empleados', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT id, cedula, primer_nombre, primer_apellido, segundo_nombre, segundo_apellido,
              cargo, fecha_registro, activo
       FROM empleados
       ORDER BY activo DESC, primer_apellido ASC, primer_nombre ASC`
    )
    .all() as Array<{
    id: number;
    cedula: string;
    primer_nombre: string;
    primer_apellido: string;
    segundo_nombre: string;
    segundo_apellido: string;
    cargo: string;
    fecha_registro: string;
    activo: number;
  }>;

  res.json({
    empleados: rows.map((r) => ({
      ...r,
      activo: Boolean(r.activo),
      nombre_completo: formatFullName(r),
    })),
  });
});

empleadosRouter.post('/empleados', requireAdmin, (req, res) => {
  const parsed = createEmployeeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Datos inválidos',
    });
    return;
  }

  const d = parsed.data;
  const existing = db.prepare('SELECT id FROM empleados WHERE cedula = ?').get(d.cedula);
  if (existing) {
    res.status(409).json({
      error: 'DUPLICATE_CEDULA',
      message: 'Ya existe un empleado registrado con esta cédula.',
    });
    return;
  }

  const pinHash = bcrypt.hashSync(d.pin, 10);
  const nowIso = new Date().toISOString();

  const info = db
    .prepare(
      `INSERT INTO empleados
       (cedula, primer_nombre, primer_apellido, segundo_nombre, segundo_apellido, cargo, vector_facial, pin_hash, fecha_registro, activo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      d.cedula,
      d.primer_nombre,
      d.primer_apellido,
      d.segundo_nombre,
      d.segundo_apellido,
      d.cargo,
      JSON.stringify(d.vector_facial),
      pinHash,
      nowIso
    );

  res.status(201).json({
    empleado: {
      id: Number(info.lastInsertRowid),
      cedula: d.cedula,
      primer_nombre: d.primer_nombre,
      primer_apellido: d.primer_apellido,
      segundo_nombre: d.segundo_nombre,
      segundo_apellido: d.segundo_apellido,
      nombre_completo: formatFullName(d),
      cargo: d.cargo,
      fecha_registro: nowIso,
      activo: true,
    },
  });
});

empleadosRouter.patch('/empleados/:id', requireAdmin, (req, res) => {
  const empId = Number(req.params.id);
  if (!Number.isInteger(empId) || empId <= 0) {
    res.status(400).json({ error: 'INVALID_ID', message: 'ID inválido' });
    return;
  }

  const parsed = updateEmployeeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Datos inválidos',
    });
    return;
  }

  const existing = db.prepare('SELECT id FROM empleados WHERE id = ?').get(empId);
  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Empleado no encontrado' });
    return;
  }

  const d = parsed.data;
  const sets: string[] = [];
  const params: Array<string | number> = [];

  if (d.primer_nombre !== undefined) {
    sets.push('primer_nombre = ?');
    params.push(d.primer_nombre);
  }
  if (d.primer_apellido !== undefined) {
    sets.push('primer_apellido = ?');
    params.push(d.primer_apellido);
  }
  if (d.segundo_nombre !== undefined) {
    sets.push('segundo_nombre = ?');
    params.push(d.segundo_nombre);
  }
  if (d.segundo_apellido !== undefined) {
    sets.push('segundo_apellido = ?');
    params.push(d.segundo_apellido);
  }
  if (d.cargo !== undefined) {
    sets.push('cargo = ?');
    params.push(d.cargo);
  }
  if (d.activo !== undefined) {
    sets.push('activo = ?');
    params.push(d.activo ? 1 : 0);
  }
  if (d.pin !== undefined) {
    sets.push('pin_hash = ?');
    params.push(bcrypt.hashSync(d.pin, 10));
  }
  if (d.vector_facial !== undefined) {
    sets.push('vector_facial = ?');
    params.push(JSON.stringify(d.vector_facial));
  }

  if (sets.length === 0) {
    res.status(400).json({ error: 'EMPTY_UPDATE', message: 'Sin cambios para aplicar' });
    return;
  }

  params.push(empId);
  db.prepare(`UPDATE empleados SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  res.json({ ok: true });
});
