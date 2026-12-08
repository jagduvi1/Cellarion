export function getStatsOverview(apiFetch) {
  return apiFetch('/api/stats/overview');
}

export function getValueHistory(apiFetch, months = 12) {
  return apiFetch(`/api/stats/value-history?months=${months}`);
}

/** The member's year in wine (backend services/yearInWine). No year: the server's default year. */
export function getYearInWine(apiFetch, { year, timeZone, signal } = {}) {
  const params = new URLSearchParams();
  if (year) params.set('year', String(year));
  if (timeZone) params.set('tz', timeZone);
  const qs = params.toString();
  return apiFetch(`/api/stats/year-in-wine${qs ? `?${qs}` : ''}`, signal ? { signal } : undefined);
}
