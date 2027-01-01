import type { Db } from '../context';
import { calculateScaledDelta } from '../../src/lib/scaling';
import { MEDIA_TYPES, type GoalTargets, getMetricForType, type MediaItem, type Settings, type YearlyGoals } from '../../src/types/schema';

// Older installs have one undated set of targets. Preserve it through the
// last manual season, even if the first login after upgrading is in January.
const LAST_MANUAL_YEAR = 2026;

export function rollYearlyGoals(db: Db, userId: string, zone: string, now = new Date()) {
  const row = db.prepare('SELECT yearlyGoals, masterPageConfig FROM settings WHERE userId=?')
    .get(userId) as {yearlyGoals?:string; masterPageConfig?:string} | undefined;
  const stored: YearlyGoals = JSON.parse(row?.yearlyGoals || '{}');
  const calendar = new Intl.DateTimeFormat('en-US', {timeZone:zone, year:'numeric'});
  // Match calculateRPGState's five-hour shift, including at the Jan 1 boundary.
  const yearOf = (date: Date) => Number(calendar.format(date.getTime() - 5*3600000));
  const year = yearOf(now);
  const last = stored.year ?? LAST_MANUAL_YEAR;
  if (last >= year) {
    // Upgrade the active snapshot once, without replaying logs or changing past XP.
    const normalized = mergeGoalEdits(stored, stored);
    if (JSON.stringify(normalized) !== JSON.stringify(stored)) {
      db.prepare('UPDATE settings SET yearlyGoals=? WHERE userId=?').run(JSON.stringify(normalized), userId);
    }
    return normalized;
  }

  const settings = {masterPageConfig: JSON.parse(row?.masterPageConfig || '{}')} as Settings;
  const entries = db.prepare(`
    SELECT l.timestamp,l.metricType,l.delta,m.mediaType,m.runtimeMinutes,m.storyHeavyModifier
    FROM logs l JOIN media m ON m.id=l.mediaId AND m.userId=l.userId
    WHERE l.userId=? AND COALESCE(l.isHistoric,0)=0 AND l.metricType!='statusChange'
      AND l.timestamp >= ? AND l.timestamp < ?
  `).all(userId, (last-1)+'-12-30', year+'-01-03') as
    (MediaItem & {timestamp:string;metricType:string;delta:number})[];
  const totals = new Map<number,GoalTargets>();
  for (const entry of entries) {
    const date = new Date(entry.timestamp);
    if (!Number.isFinite(date.getTime())) continue;
    const source = yearOf(date);
    if (source < last || source >= year || !MEDIA_TYPES.includes(entry.mediaType)) continue;
    const sum = totals.get(source) ?? {};
    if (entry.metricType === getMetricForType(entry.mediaType)) {
      sum[entry.mediaType] = (sum[entry.mediaType] ?? 0) + entry.delta;
    }
    sum.Total = (sum.Total ?? 0) + calculateScaledDelta(entry.delta,entry,settings);
    totals.set(source,sum);
  }

  const {history = {}, year: previous, ...original} = stored;
  let goals: GoalTargets = original;
  const target = (n=0) => Math.max(0, Math.ceil(Number((n * 0.9).toFixed(9))));
  for (let source=last; source<year; source++) {
    history[source] = goals;
    const sum = totals.get(source);
    // Keep initial defaults for accounts with no recorded activity at all.
    if (!sum && previous === undefined && totals.size === 0) continue;
    goals = {Total:target(sum?.Total)};
    for (const type of MEDIA_TYPES) goals[type] = target(sum?.[type]);
  }
  const next = {...goals,year,history};
  db.prepare(`INSERT INTO settings(userId,yearlyGoals) VALUES(?,?)
    ON CONFLICT(userId) DO UPDATE SET yearlyGoals=excluded.yearlyGoals`)
    .run(userId,JSON.stringify(next));
  return next;
}

export function mergeGoalEdits(stored: YearlyGoals, edits?: YearlyGoals) {
  if (!edits || stored.year !== edits.year) return stored;
  const next = {...stored};
  for (const key of [...MEDIA_TYPES,'Total'] as const) {
    const value = edits[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) next[key] = Math.ceil(value);
  }
  return next;
}
