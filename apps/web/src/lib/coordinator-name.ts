/** The day on the device doing the writing, including when it differs from the server. */
export function dateName(now = Date.now()) {
  const day = new Date(now);
  return [day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

export function isDateName(title: string) {
  return /^\d{2}-\d{2}(?:-\d+)?$/.test(title);
}

export function nameInList(title: string, project?: string) {
  return project && isDateName(title) ? project + ' ' + title : title;
}
