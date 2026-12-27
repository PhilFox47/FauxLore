import { format, subHours, differenceInCalendarDays } from 'date-fns';
import type { MediaItem, ProgressLog, Settings, Artifact, CodexFlavorText } from '../types/schema';
import { groupLogsIntoSessions } from './sessions';
import { calculateScaledDelta, calculateScaledPages } from './scaling';

export const games = ['echo', 'lore', 'chrono', 'cover', 'higher', 'riddle', 'journal'] as const;
export type Game = (typeof games)[number];
export type Clues = { memories: CodexFlavorText[]; hints: { label: string; name: string }[] };
export type Score = { game: Game; best: number; streak: number; plays: number };
export const timelines = [
  'First encounter',
  'Last seen',
  'Completion',
  'Release year',
  'First artifact',
] as const;
export type Timeline = (typeof timelines)[number];
export const metrics = [
  'Master Pages',
  'Logs',
  'Sessions',
  'Rating',
  'Enjoyment',
  'Days spanned',
  'Artifacts',
] as const;
export type Metric = (typeof metrics)[number];

export function seeded(seed: string) {
  let s = 17;
  for (const ch of seed) s = (Math.imul(s, 31) + ch.charCodeAt(0)) | 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
export function shuffle<T>(input: T[], random: () => number) {
  const a = input.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export function day(timestamp: string) {
  return format(subHours(new Date(timestamp), 5), 'yyyy-MM-dd');
}
export function buildLibrary(
  media: MediaItem[],
  logs: ProgressLog[],
  settings: Settings | null,
  artifacts: Artifact[],
  clues: Record<string, Clues>,
) {
  const valid = logs
    .filter(
      (l) =>
        !l.isHistoric && !l.timestamp.startsWith('1970-01-01') && Number.isFinite(Date.parse(l.timestamp)),
    )
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const sessions = new Map<string, number>();
  for (const s of groupLogsIntoSessions(valid)) sessions.set(s.mediaId, (sessions.get(s.mediaId) || 0) + 1);
  const byId = new Map<string, ProgressLog[]>();
  for (const l of valid) {
    if (!byId.has(l.mediaId)) byId.set(l.mediaId, []);
    byId.get(l.mediaId)!.push(l);
  }
  const seen = new Set<string>();
  const library = media
    .slice()
    .sort((a, b) => Number(!!a.isReRun) - Number(!!b.isReRun) || a.id.localeCompare(b.id))
    .flatMap((m) => {
      if (['Planning', 'Unreleased'].includes(m.status)) return [];
      const all = byId.get(m.id) || [],
        progress = all.filter((l) => l.metricType !== 'statusChange');
      const pages = progress.length
        ? progress.reduce((sum, l) => sum + calculateScaledDelta(l.delta, m, settings), 0)
        : calculateScaledPages(m, settings);
      if (
        !progress.some((l) => l.delta > 0) &&
        pages <= 0 &&
        !['Completed', 'Extras', 'Caught Up'].includes(m.status)
      )
        return [];
      const title = m.title + (m.season ? ' · S' + m.season : '');
      const key = [title.toLowerCase(), m.mediaType, m.year].join('|');
      if (seen.has(key)) return [];
      seen.add(key);
      const first = progress[0]?.timestamp,
        last = progress.at(-1)?.timestamp;
      const completed = all.find(
        (l) => l.metricType === 'statusChange' && /to (completed|extras)/i.test(l.note || ''),
      )?.timestamp;
      const loot = artifacts.filter((a) => a.mediaId === m.id);
      const earned = loot
        .map((a) => a.earnedAt)
        .filter((t) => Number.isFinite(Date.parse(t)))
        .sort()[0];
      const dates: Record<Timeline, string> = {
        'First encounter': first ? day(first) : '',
        'Last seen': last ? day(last) : '',
        Completion: completed ? day(completed) : '',
        'Release year': m.year ? String(m.year) : '',
        'First artifact': earned ? day(earned) : '',
      };
      const joy = progress.flatMap((l) =>
        typeof l.sessionEnjoyment === 'number' ? [l.sessionEnjoyment] : [],
      );
      const values: Record<Metric, number | undefined> = {
        'Master Pages': Math.round(pages),
        Logs: progress.length,
        Sessions: sessions.get(m.id) || 0,
        Rating: m.userRating ?? undefined,
        Enjoyment: joy.length ? Math.round((joy.reduce((a, b) => a + b) / joy.length) * 10) / 10 : undefined,
        'Days spanned': first && last ? differenceInCalendarDays(day(last), day(first)) : undefined,
        Artifacts: loot.length,
      };
      const source = clues[m.id];
      const memories = (source?.memories || []).filter((t) => t.text.trim());
      const journal: CodexFlavorText[] = all.flatMap((l) =>
        l.thoughts?.trim() ? [{ text: l.thoughts.trim(), why: day(l.timestamp) }] : [],
      );
      const hints = (source?.hints || []).filter(
        (h, i, a) =>
          a.findIndex((x) => x.name === h.name) === i &&
          !h.name.toLowerCase().includes(m.title.toLowerCase()),
      );
      return [{ ...m, title, originalTitle: m.title, values, dates, memories, journal, hints }];
    });
  // A repeated line cannot uniquely identify a work.
  for (const field of ['memories', 'journal'] as const) {
    const owners = new Map<string, Set<string>>();
    const norm = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');
    for (const entry of library)
      for (const line of entry[field]) {
        const k = norm(line.text);
        if (!owners.has(k)) owners.set(k, new Set());
        owners.get(k)!.add(entry.id);
      }
    for (const entry of library) {
      const used = new Set<string>();
      entry[field] = entry[field].filter((line) => {
        const k = norm(line.text);
        if (used.has(k) || owners.get(k)!.size > 1) return false;
        used.add(k);
        return true;
      });
    }
  }
  return library;
}
export type Work = ReturnType<typeof buildLibrary>[number];
export function candidates(list: Work[], game: Game, mode: Timeline) {
  return list.filter((w) =>
    game === 'echo'
      ? w.memories.length
      : game === 'journal'
        ? w.journal.length
        : game === 'cover'
          ? w.coverImageUrl
          : game === 'chrono'
            ? w.dates[mode]
            : game === 'riddle'
              ? w.hints.length >= 2
              : true,
  );
}
export function isPlacement(line: Work[], pos: number, w: Work, mode: Timeline) {
  const date = w.dates[mode];
  return (
    (!pos || line[pos - 1].dates[mode] <= date) && (pos === line.length || date <= line[pos].dates[mode])
  );
}
export function pairFor(pool: Work[], seed: string, metric?: Metric) {
  const random = seeded(seed);
  for (const key of metric ? [metric] : shuffle([...metrics], random)) {
    const valid = shuffle(
      pool.filter((w) => w.values[key] != null),
      random,
    );
    const other = valid.find((w) => w.values[key] !== valid[0].values[key]);
    if (other) return { key, works: [valid[0], other] };
  }
  return null;
}
export function compare(guess: number | string | undefined, answer: number | string | undefined) {
  return guess == null || answer == null || guess === '' || answer === ''
    ? '—'
    : answer === guess
      ? '✓'
      : answer > guess
        ? '↑'
        : '↓';
}

// Conceal literal title mentions only during play. Keep saved quotes untouched.
export function maskTitle(text: string, title: string) {
  if (!title.trim()) return text;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'giu'), '▰▰▰');
}
