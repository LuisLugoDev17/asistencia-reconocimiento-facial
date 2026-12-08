import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import session from 'express-session';
import SqliteStoreFactory from 'better-sqlite3-session-store';
import helmet from 'helmet';
import { db } from './server/db/client.ts';
import { authRouter } from './server/routes/auth.routes.ts';
import { empleadosRouter } from './server/routes/empleados.routes.ts';
import { asistenciasRouter } from './server/routes/asistencias.routes.ts';

const SqliteStore = SqliteStoreFactory(session);
const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Ephemeral fallback only for dev if SESSION_SECRET is unset
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    xFrameOptions: false,
  })
);

const allowedOrigin = process.env.CLIENT_ORIGIN?.trim();
if (allowedOrigin) {
  app.use(
    cors({
      origin: allowedOrigin,
      credentials: true,
    })
  );
} else {
  app.use(
    cors({
      origin: (origin, callback) => {
        callback(null, origin || true);
      },
      credentials: true,
    })
  );
}

app.use(express.json({ limit: '10kb' }));

app.use((req, res, next) => {
  const proto = (req.headers['x-forwarded-proto'] as string | undefined) || req.protocol;
  const isHttps = proto === 'https' || req.secure;
  if (isHttps) {
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = ((name: string, value: number | string | readonly string[]) => {
      if (name.toLowerCase() === 'set-cookie') {
        const list = Array.isArray(value) ? value : [String(value)];
        const patched = list.map((cookieStr) => {
          if (cookieStr.startsWith('ast.sid=') && !cookieStr.includes('Partitioned')) {
            return `${cookieStr}; Partitioned`;
          }
          return cookieStr;
        });
        return origSetHeader(name, patched);
      }
      return origSetHeader(name, value);
    }) as typeof res.setHeader;
  }
  next();
});

const useHttpsCookies = Boolean(process.env.APP_URL?.startsWith('https://') || isProduction);

app.use(
  session({
    name: 'ast.sid',
    store: new SqliteStore({
      client: db,
      expired: { clear: true, intervalMs: 15 * 60 * 1000 },
    }),
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    proxy: true,
    cookie: {
      httpOnly: true,
      secure: useHttpsCookies ? 'auto' : false,
      sameSite: useHttpsCookies ? 'none' : 'lax',
      maxAge: 8 * 60 * 60 * 1000,
    },
  })
);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time_utc: new Date().toISOString() });
});

app.use('/api', authRouter);
app.use('/api', empleadosRouter);
app.use('/api', asistenciasRouter);

const publicModelsDir = path.resolve(process.cwd(), 'public/static/models');
const distModelsDir = path.resolve(process.cwd(), 'dist/static/models');
const modelsDir = fs.existsSync(distModelsDir) ? distModelsDir : publicModelsDir;

app.use(
  '/static/models',
  express.static(modelsDir, {
    maxAge: '365d',
    immutable: true,
  })
);

if (!isProduction) {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
} else {
  const distDir = path.resolve(process.cwd(), 'dist');
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use(
  (
    err: { type?: string; status?: number; message?: string },
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({
        error: 'PAYLOAD_TOO_LARGE',
        message: 'El cuerpo de la solicitud supera el límite de 10 KB.',
      });
      return;
    }
    res.status(err?.status || 500).json({
      error: 'SERVER_ERROR',
      message: 'Error interno del servidor.',
    });
  }
);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor de asistencia ejecutándose en http://0.0.0.0:${PORT}`);
});
