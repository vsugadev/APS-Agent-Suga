/**
 * The facts for one person's briefing, read from the Dashboard AS THAT PERSON (their role decides what comes back — the
 * Dashboard filters it exactly as their own screen). Which screens are read depends on the role. A screen that fails is
 * listed under `unavailable` (the briefing says so) — it never stops the briefing. Everything passes redact() first.
 */
import type { DashboardPort, StaffRole } from './dashboard';
import { compactJson, redactText } from './redact';
import { nyParts, longDate } from './time';

export const SOURCE_MAX_CHARS = 3500;
/** Extra Dashboard screens per role (classes, live flags, tickets and leave are read for everyone). */
export const ROLE_SOURCES: Partial<Record<Exclude<StaffRole, 'none'>, { fn: string; args?: unknown[]; label: string }[]>> = {
  superadmin: [
    { fn: 'getLastSyncInfo', label: 'Last Google Classroom sync' }, { fn: 'getLastSyncError', label: 'Last sync error' },
    { fn: 'getAttendanceLastSyncInfo', label: 'Last attendance sync' }, { fn: 'getSchoolLeaveAdminData', label: 'School Leave (admin)' },
    { fn: 'getAssignmentHealthCard', label: 'Assignment health' }, { fn: 'previewMissingGrading', label: 'Work waiting to be graded' },
  ],
  admin: [
    { fn: 'getLastSyncInfo', label: 'Last Google Classroom sync' }, { fn: 'getLastSyncError', label: 'Last sync error' },
    { fn: 'getAttendanceLastSyncInfo', label: 'Last attendance sync' }, { fn: 'getSchoolLeaveAdminData', label: 'School Leave (admin)' },
    { fn: 'getAssignmentHealthCard', label: 'Assignment health' }, { fn: 'previewMissingGrading', label: 'Work waiting to be graded' },
  ],
  headmaster: [
    { fn: 'getAssignmentHealthCard', label: 'Assignment health' }, { fn: 'getTempTeacherData', label: 'Temp Teacher' },
    { fn: 'getClassCoverageTracking', args: [{}], label: 'Class coverage tracking' },
  ],
  teacher: [{ fn: 'getAssignmentMonitoring', args: [{}], label: 'Assignment monitoring (my classes)' }],
};
const COMMON: { fn: string; args?: unknown[]; label: string }[] = [
  { fn: 'listTickets', args: [{}], label: 'Tickets' },
  { fn: 'getApplyLeaveData', label: 'Leave requests' },
];

export interface ClassFact { id: string; name: string; day: string; time: string; nilai: string; teachers: string[]; students: number; availability: string; arrangement: string; notes: string[] }
export interface Facts {
  today: { date: string; weekday: string; long: string };
  person: { name: string; role: StaffRole };
  classes: { total: number; today: ClassFact[]; teacherNotAvailableThisWeek: ClassFact[] };
  liveFlags: { teacherNotInClass: unknown; needsTechSupport: unknown; manualStatus: unknown };
  sources: Record<string, string>;
  unavailable: string[];
}

/** "NILAI 3 - EF | FRI 6:30 - 8:00 PM EST | AY26-27" → day FRI, time "6:30 - 8:00 PM EST". */
export function classDayTime(name: string): { day: string; time: string } {
  const parts = String(name || '').split('|').map((x) => x.trim());
  const seg = parts.find((x) => /^(MON|TUE|WED|THU|FRI|SAT|SUN)\b/i.test(x)) || '';
  return { day: seg.slice(0, 3).toUpperCase(), time: seg.slice(3).trim() };
}

function classFact(c: any): ClassFact {
  const dt = classDayTime(c && c.name);
  const notes: string[] = [];
  for (const [k, v] of Object.entries(c || {})) {
    if (!/tcc|ttm|coverage|tempTeacher|merged|onCall|liveBox|status/i.test(k) || v === null || v === undefined || v === '' || v === false) continue;
    const t = typeof v === 'string' ? v : JSON.stringify(v);
    if (t && t !== '{}' && t !== '[]') notes.push(k + ': ' + redactText(t, 160));
  }
  return {
    id: String(c && c.id || ''), name: redactText(String(c && c.name || ''), 120), day: dt.day, time: dt.time,
    nilai: String(c && c.nilai || ''), teachers: (Array.isArray(c && c.teachers) ? c.teachers : []).map((t: any) => redactText(String(t && (t.name || t.email) || ''), 60)).slice(0, 6),
    students: Array.isArray(c && c.students) ? c.students.length : 0,
    availability: String(c && c.teacherAvailabilityStatus || ''), arrangement: redactText(String(c && c.teacherAvailabilityAlt || ''), 120), notes: notes.slice(0, 6),
  };
}

export async function gatherFacts(dash: DashboardPort, email: string, role: Exclude<StaffRole, 'none'>, now: Date): Promise<Facts> {
  const p = nyParts(now), unavailable: string[] = [];
  const read = async (fn: string, args: unknown[] = [], label = fn): Promise<unknown | undefined> => {
    const r = await dash.call(email, fn, args);
    if ('error' in r) { unavailable.push(label + ' (' + redactText(r.error, 80) + ')'); return undefined; }
    return r.value;
  };
  const [dashData, live] = await Promise.all([read('getDashboardData', [], 'Classes'), read('getRealtimeStatusSnapshot', [], 'Live class status')]);
  const courses: any[] = dashData && Array.isArray((dashData as any).courses) ? (dashData as any).courses : [];
  const facts = courses.map(classFact);
  const todayDay = p.day.toUpperCase();
  const scopedLimit = role === 'teacher' ? 20 : 40;
  const sources: Record<string, string> = {};
  const extra = COMMON.concat(ROLE_SOURCES[role] || []);
  const got = await Promise.all(extra.map((s) => read(s.fn, s.args || [], s.label)));
  extra.forEach((s, i) => { if (got[i] !== undefined) sources[s.label] = compactJson(got[i], SOURCE_MAX_CHARS); });
  const l: any = live || {};
  return {
    today: { date: p.date, weekday: p.day, long: longDate(now) },
    person: { name: redactText(String((dashData as any)?.name || ''), 60), role },
    classes: {
      total: facts.length,
      today: facts.filter((f) => f.day === todayDay).slice(0, scopedLimit),
      teacherNotAvailableThisWeek: facts.filter((f) => /not available/i.test(f.availability)).slice(0, scopedLimit),
    },
    liveFlags: {
      teacherNotInClass: JSON.parse(compactJson(l.teacherNotInClass || {}, 1500)),
      needsTechSupport: JSON.parse(compactJson(l.needsTechSupport || {}, 1500)),
      manualStatus: JSON.parse(compactJson(l.classStatusManual || {}, 1500)),
    },
    sources,
    unavailable,
  };
}
