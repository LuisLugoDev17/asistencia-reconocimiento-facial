import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import bcrypt from 'bcrypt';

const defaultDbPath = path.resolve(process.cwd(), 'data/asistencia.db');
export const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : defaultDbPath;

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    creado_en TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS configuracion (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  );

  INSERT OR IGNORE INTO configuracion (clave, valor) VALUES
    ('hora_limite_entrada', '08:15'),
    ('permitir_multiples_jornadas', '0'),
    ('politica_salida_sin_entrada', 'bloquear');

  CREATE TABLE IF NOT EXISTS empleados (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cedula TEXT NOT NULL UNIQUE,
    primer_nombre TEXT NOT NULL,
    primer_apellido TEXT NOT NULL,
    segundo_nombre TEXT NOT NULL DEFAULT '',
    segundo_apellido TEXT NOT NULL DEFAULT '',
    cargo TEXT NOT NULL,
    vector_facial TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    fecha_registro TEXT NOT NULL,
    activo BOOLEAN NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS asistencias (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    empleado_id INTEGER NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida')),
    timestamp_utc TEXT NOT NULL,
    fecha_local TEXT NOT NULL,
    origen TEXT NOT NULL DEFAULT 'facial' CHECK (origen IN ('facial', 'pin', 'manual')),
    observaciones TEXT NOT NULL DEFAULT '',
    client_request_id TEXT UNIQUE,
    modificado_por INTEGER,
    FOREIGN KEY (empleado_id) REFERENCES empleados(id) ON DELETE RESTRICT,
    FOREIGN KEY (modificado_por) REFERENCES admins(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_asistencias_fecha ON asistencias(fecha_local);
  CREATE INDEX IF NOT EXISTS idx_asistencias_emp_ts ON asistencias(empleado_id, timestamp_utc);
`);

// Migración temporal para pruebas: si la tabla existente tiene UNIQUE (empleado_id, fecha_local, tipo),
// recrearla conservando todos los registros para permitir múltiples marcaciones de prueba.
const asistenciasDef = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'asistencias'")
  .get() as { sql?: string } | undefined;

if (asistenciasDef?.sql && /UNIQUE\s*\(\s*empleado_id\s*,\s*fecha_local\s*,\s*tipo\s*\)/i.test(asistenciasDef.sql)) {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE asistencias_tmp (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empleado_id INTEGER NOT NULL,
        tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'salida')),
        timestamp_utc TEXT NOT NULL,
        fecha_local TEXT NOT NULL,
        origen TEXT NOT NULL DEFAULT 'facial' CHECK (origen IN ('facial', 'pin', 'manual')),
        observaciones TEXT NOT NULL DEFAULT '',
        client_request_id TEXT UNIQUE,
        modificado_por INTEGER,
        FOREIGN KEY (empleado_id) REFERENCES empleados(id) ON DELETE RESTRICT,
        FOREIGN KEY (modificado_por) REFERENCES admins(id) ON DELETE SET NULL
      );
      INSERT INTO asistencias_tmp (id, empleado_id, tipo, timestamp_utc, fecha_local, origen, observaciones, client_request_id, modificado_por)
      SELECT id, empleado_id, tipo, timestamp_utc, fecha_local, origen, observaciones, client_request_id, modificado_por FROM asistencias;
      DROP TABLE asistencias;
      ALTER TABLE asistencias_tmp RENAME TO asistencias;
      CREATE INDEX IF NOT EXISTS idx_asistencias_fecha ON asistencias(fecha_local);
      CREATE INDEX IF NOT EXISTS idx_asistencias_emp_ts ON asistencias(empleado_id, timestamp_utc);
    `);
  })();
  db.pragma('foreign_keys = ON');
}

// Optional bootstrap from env var only if explicitly configured and no admins exist yet
const adminInitialPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();
if (adminInitialPassword) {
  const existingCount = (db.prepare('SELECT COUNT(*) as total FROM admins').get() as { total: number }).total;
  if (existingCount === 0) {
    const hash = bcrypt.hashSync(adminInitialPassword, 12);
    db.prepare('INSERT INTO admins (username, password_hash, creado_en) VALUES (?, ?, ?)').run(
      'admin',
      hash,
      new Date().toISOString()
    );
  }
}
