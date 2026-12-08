import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface AttendanceSubmitPayload {
  modo: 'facial' | 'pin';
  vector?: number[];
  cedula?: string;
  pin?: string;
  tipo?: 'entrada' | 'salida';
  client_request_id: string;
  client_timestamp_utc: string;
}

export interface PendingMarkRecord {
  client_request_id: string;
  payload: AttendanceSubmitPayload;
  created_at_utc: string;
  label: string;
}

interface OfflineSchema extends DBSchema {
  pending_marks: {
    key: string;
    value: PendingMarkRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<OfflineSchema>> | null = null;

function getDb() {
  if (!dbPromise) {
    dbPromise = openDB<OfflineSchema>('asistencia-offline-db', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('pending_marks')) {
          db.createObjectStore('pending_marks', { keyPath: 'client_request_id' });
        }
      },
    });
  }
  return dbPromise;
}

export interface AttendanceApiSuccess {
  idempotent: boolean;
  registro: {
    id: number;
    tipo: 'entrada' | 'salida';
    timestamp_utc: string;
    fecha_local: string;
    hora_local_caracas: string;
    origen: 'facial' | 'pin' | 'manual';
    distancia?: number | null;
    empleado: {
      cedula: string;
      nombre: string;
      cargo: string;
    };
  };
}

export type SubmitOutcome =
  | { status: 'synced'; data: AttendanceApiSuccess }
  | { status: 'queued'; record: PendingMarkRecord }
  | { status: 'rejected'; code: string; message: string };

const listeners = new Set<() => void>();

export function onQueueChanged(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notifyQueueChanged() {
  for (const cb of listeners) cb();
}

export async function getPendingMarks(): Promise<PendingMarkRecord[]> {
  const db = await getDb();
  return db.getAll('pending_marks');
}

export async function submitOrQueueAttendance(
  input: Omit<AttendanceSubmitPayload, 'client_request_id' | 'client_timestamp_utc'>
): Promise<SubmitOutcome> {
  const client_request_id = crypto.randomUUID();
  const client_timestamp_utc = new Date().toISOString();
  const payload: AttendanceSubmitPayload = {
    ...input,
    client_request_id,
    client_timestamp_utc,
  };

  try {
    const res = await fetch('/api/asistencia', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      const data = (await res.json()) as AttendanceApiSuccess;
      return { status: 'synced', data };
    }

    if (res.status >= 400 && res.status < 500) {
      const errBody = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      return {
        status: 'rejected',
        code: errBody.error || 'REJECTED',
        message: errBody.message || 'Marcación rechazada por el servidor.',
      };
    }

    throw new Error('HTTP_5XX');
  } catch {
    const record: PendingMarkRecord = {
      client_request_id,
      payload,
      created_at_utc: client_timestamp_utc,
      label: input.modo === 'pin' ? `PIN (${input.cedula})` : 'Reconocimiento facial',
    };
    const db = await getDb();
    await db.put('pending_marks', record);
    notifyQueueChanged();

    // Register Background Sync if supported
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => {
          const syncReg = reg as ServiceWorkerRegistration & {
            sync?: { register: (tag: string) => Promise<void> };
          };
          return syncReg.sync?.register('sync-attendance');
        })
        .catch(() => {});
    }

    return { status: 'queued', record };
  }
}

export async function flushPendingMarks(): Promise<{ synced: number; rejected: number }> {
  if (!navigator.onLine) return { synced: 0, rejected: 0 };

  const db = await getDb();
  const pending = await db.getAll('pending_marks');
  if (pending.length === 0) return { synced: 0, rejected: 0 };

  let synced = 0;
  let rejected = 0;

  for (const item of pending) {
    try {
      const res = await fetch('/api/asistencia', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(item.payload),
      });

      if (res.ok) {
        await db.delete('pending_marks', item.client_request_id);
        synced++;
      } else if (res.status >= 400 && res.status < 500) {
        // Definitive business rejection (e.g. duplicate or unrecognized face); remove from queue
        await db.delete('pending_marks', item.client_request_id);
        rejected++;
      } else {
        break;
      }
    } catch {
      break;
    }
  }

  if (synced > 0 || rejected > 0) {
    notifyQueueChanged();
  }

  return { synced, rejected };
}

export function initOfflineSyncListeners(onSynced?: (count: number) => void): () => void {
  const handleSync = async () => {
    const result = await flushPendingMarks();
    if (result.synced > 0) {
      onSynced?.(result.synced);
    }
  };

  window.addEventListener('online', handleSync);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'SYNC_ATTENDANCE_REQUEST') {
        void handleSync();
      }
    });
  }

  void handleSync();

  return () => {
    window.removeEventListener('online', handleSync);
  };
}
