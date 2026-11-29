const formatDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function dateForJourneyDay(startDate: string | undefined, day: number) {
  if (!startDate) return '';
  const date = new Date(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return '';
  date.setUTCDate(date.getUTCDate() + day - 1);
  return formatDate.format(date);
}
