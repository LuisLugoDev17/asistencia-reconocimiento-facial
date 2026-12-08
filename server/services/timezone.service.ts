export const APP_TIMEZONE = 'America/Caracas';

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const timeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: APP_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const shortTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: APP_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function toCaracasDate(isoUtc: string): string {
  return dateFormatter.format(new Date(isoUtc));
}

export function toCaracasTime(isoUtc: string): string {
  return timeFormatter.format(new Date(isoUtc));
}

export function toCaracasShortTime(isoUtc: string): string {
  return shortTimeFormatter.format(new Date(isoUtc));
}

/**
 * Converts a Caracas local date ('YYYY-MM-DD') and time ('HH:mm' or 'HH:mm:ss')
 * to an ISO-8601 UTC string. America/Caracas is fixed at UTC-04:00 year-round.
 */
export function caracasLocalToUtcIso(fechaLocal: string, horaLocal: string): string {
  const normalizedTime = horaLocal.length === 5 ? `${horaLocal}:00` : horaLocal;
  const parsed = new Date(`${fechaLocal}T${normalizedTime}-04:00`);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('Fecha u hora local inválida');
  }
  return parsed.toISOString();
}

export function getBusinessDaysInRange(desde: string, hasta: string): string[] {
  const days: string[] = [];
  const start = new Date(`${desde}T12:00:00-04:00`);
  const end = new Date(`${hasta}T12:00:00-04:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return days;
  }
  const cursor = new Date(start);
  while (cursor <= end && days.length < 366) {
    const dow = cursor.getUTCDay(); // at 12:00 -04:00 => 16:00 UTC, same calendar day
    if (dow !== 0 && dow !== 6) {
      days.push(dateFormatter.format(cursor));
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}
