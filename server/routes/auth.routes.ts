import bcrypt from 'bcrypt';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/client.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';

export const authRouter = Router();

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 12,
  message: 'Demasiados intentos de inicio de sesión.',
});

const credentialsSchema = z.object({
  username: z.string().trim().min(3, 'Usuario mínimo 3 caracteres').max(40),
  password: z.string().min(8, 'Contraseña mínimo 8 caracteres').max(100),
});

authRouter.get('/auth/status', (req, res) => {
  const row = db.prepare('SELECT COUNT(*) as total FROM admins').get() as { total: number };
  res.json({
    initialized: row.total > 0,
    authenticated: Boolean(req.session?.adminId),
    admin: req.session?.adminId
      ? { id: req.session.adminId, username: req.session.username }
      : null,
  });
});

authRouter.post('/auth/setup', (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Datos inválidos',
    });
    return;
  }

  const { username, password } = parsed.data;
  const passwordHash = bcrypt.hashSync(password, 12);
  const nowIso = new Date().toISOString();

  const created = db.transaction(() => {
    const countRow = db.prepare('SELECT COUNT(*) as total FROM admins').get() as { total: number };
    if (countRow.total > 0) {
      return null;
    }
    const info = db
      .prepare('INSERT INTO admins (username, password_hash, creado_en) VALUES (?, ?, ?)')
      .run(username, passwordHash, nowIso);
    return Number(info.lastInsertRowid);
  })();

  if (!created) {
    res.status(403).json({
      error: 'ALREADY_INITIALIZED',
      message: 'El administrador inicial ya fue configurado.',
    });
    return;
  }

  req.session.regenerate((err) => {
    if (err) {
      res.status(500).json({ error: 'SESSION_ERROR', message: 'No se pudo iniciar sesión.' });
      return;
    }
    req.session.adminId = created;
    req.session.username = username;
    res.status(201).json({ ok: true, admin: { id: created, username } });
  });
});

authRouter.post('/login', loginLimiter, (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Credenciales incompletas.' });
    return;
  }

  const { username, password } = parsed.data;
  const admin = db
    .prepare('SELECT id, username, password_hash FROM admins WHERE username = ?')
    .get(username) as { id: number; username: string; password_hash: string } | undefined;

  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Usuario o contraseña incorrectos.' });
    return;
  }

  req.session.regenerate((err) => {
    if (err) {
      res.status(500).json({ error: 'SESSION_ERROR', message: 'Error creando sesión.' });
      return;
    }
    req.session.adminId = admin.id;
    req.session.username = admin.username;
    res.json({ ok: true, admin: { id: admin.id, username: admin.username } });
  });
});

authRouter.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    res.clearCookie('ast.sid');
    if (err) {
      res.status(500).json({ error: 'LOGOUT_ERROR', message: 'Error al cerrar sesión.' });
      return;
    }
    res.json({ ok: true });
  });
});
