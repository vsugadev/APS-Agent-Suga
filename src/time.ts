/** America/New_York clock helpers (APS runs on Eastern time). */
export function nyParts(d: Date): { date: string; time: string; day: string } {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
  const o: Record<string, string> = {}; for (const p of f.formatToParts(d)) o[p.type] = p.value;
  const hour = o.hour === '24' ? '00' : o.hour;
  return { date: o.year + '-' + o.month + '-' + o.day, time: hour + ':' + o.minute, day: o.weekday };
}
export function longDate(d: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(d);
}
