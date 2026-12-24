// What a datetime-local field holds, for a moment as the server has it, and
// back. Such a field speaks the device's own time, without a zone, and takes a
// year only with its four digits.

const pad = (n, width = 2) => String(n).padStart(width, '0');

/** The text of the field for this ISO date; '' for none. */
export function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The ISO date of what the field holds; null for none. */
export function fromLocalInput(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
