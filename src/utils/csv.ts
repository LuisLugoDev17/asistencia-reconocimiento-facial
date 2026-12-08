export interface CsvAttendanceRow {
  cedula: string;
  nombre: string;
  fecha: string;
  entrada: string;
  salida: string;
  horas_trabajadas: string;
  observaciones: string;
}

function sanitizeCsvCell(raw: string): string {
  const val = String(raw ?? '');
  const safe = /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function downloadAttendanceCsv(rows: CsvAttendanceRow[], filename: string): void {
  const headers = [
    'cédula',
    'nombre',
    'fecha',
    'entrada',
    'salida',
    'horas trabajadas',
    'observaciones',
  ];

  const lines = [
    headers.map(sanitizeCsvCell).join(','),
    ...rows.map((r) =>
      [
        r.cedula,
        r.nombre,
        r.fecha,
        r.entrada,
        r.salida,
        r.horas_trabajadas,
        r.observaciones,
      ]
        .map(sanitizeCsvCell)
        .join(',')
    ),
  ];

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
