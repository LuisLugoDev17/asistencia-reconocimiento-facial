import type { NextFunction, Request, Response } from 'express';

declare module 'express-session' {
  interface SessionData {
    adminId?: number;
    username?: string;
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.session?.adminId) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Sesión de administrador requerida.' });
    return;
  }

  // CSRF check for cookie-authenticated mutations
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin;
    const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
    const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';

    let originMatches = false;
    if (origin && host) {
      try {
        originMatches = new URL(origin).host === host;
      } catch {
        originMatches = false;
      }
    }

    if (!originMatches && !hasCustomHeader) {
      res.status(403).json({ error: 'CSRF_BLOCKED', message: 'Origen de solicitud no permitido.' });
      return;
    }
  }

  next();
}
