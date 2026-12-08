import { db } from '../db/client.ts';

export const EUCLIDEAN_THRESHOLD = 0.6;
const AMBIGUITY_MARGIN = 0.035;

export interface ActiveEmployeeBiometric {
  id: number;
  cedula: string;
  primer_nombre: string;
  primer_apellido: string;
  segundo_nombre: string;
  segundo_apellido: string;
  cargo: string;
  vector: number[];
}

export function euclideanDistance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function formatFullName(emp: {
  primer_nombre: string;
  segundo_nombre?: string;
  primer_apellido: string;
  segundo_apellido?: string;
}): string {
  return [emp.primer_nombre, emp.segundo_nombre, emp.primer_apellido, emp.segundo_apellido]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

export function loadActiveEmployeeBiometrics(): ActiveEmployeeBiometric[] {
  const rows = db
    .prepare(
      `SELECT id, cedula, primer_nombre, primer_apellido, segundo_nombre, segundo_apellido, cargo, vector_facial
       FROM empleados
       WHERE activo = 1`
    )
    .all() as Array<{
    id: number;
    cedula: string;
    primer_nombre: string;
    primer_apellido: string;
    segundo_nombre: string;
    segundo_apellido: string;
    cargo: string;
    vector_facial: string;
  }>;

  const list: ActiveEmployeeBiometric[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.vector_facial) as unknown;
      if (Array.isArray(parsed) && parsed.length === 128) {
        list.push({
          id: row.id,
          cedula: row.cedula,
          primer_nombre: row.primer_nombre,
          primer_apellido: row.primer_apellido,
          segundo_nombre: row.segundo_nombre,
          segundo_apellido: row.segundo_apellido,
          cargo: row.cargo,
          vector: parsed as number[],
        });
      }
    } catch {
      // Ignore malformed vector row
    }
  }
  return list;
}

export type MatchResult =
  | { matched: true; employee: ActiveEmployeeBiometric; distance: number }
  | { matched: false; reason: 'NO_MATCH' | 'AMBIGUOUS'; bestDistance: number | null };

export function matchEmployeeLinear(probeVector: number[]): MatchResult {
  const employees = loadActiveEmployeeBiometrics();
  if (employees.length === 0) {
    return { matched: false, reason: 'NO_MATCH', bestDistance: null };
  }

  let bestEmp: ActiveEmployeeBiometric | null = null;
  let bestDist = Infinity;
  let secondDist = Infinity;

  for (const emp of employees) {
    const d = euclideanDistance(probeVector, emp.vector);
    if (d < bestDist) {
      secondDist = bestDist;
      bestDist = d;
      bestEmp = emp;
    } else if (d < secondDist) {
      secondDist = d;
    }
  }

  if (!bestEmp || bestDist >= EUCLIDEAN_THRESHOLD) {
    return {
      matched: false,
      reason: 'NO_MATCH',
      bestDistance: Number.isFinite(bestDist) ? Number(bestDist.toFixed(4)) : null,
    };
  }

  if (secondDist < EUCLIDEAN_THRESHOLD && secondDist - bestDist < AMBIGUITY_MARGIN) {
    return {
      matched: false,
      reason: 'AMBIGUOUS',
      bestDistance: Number(bestDist.toFixed(4)),
    };
  }

  return {
    matched: true,
    employee: bestEmp,
    distance: Number(bestDist.toFixed(4)),
  };
}
