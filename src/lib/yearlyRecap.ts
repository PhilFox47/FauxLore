import { format, parseISO, subHours } from 'date-fns';
import type { MediaItem, ProgressLog } from '../types/schema';
import type { WrappedEvidence, WrappedFact } from './wrappedEvidence';

const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;

// UTF-8 bytes give a conservative bound for byte-level BPE, including emoji.
// Leave room for instructions, the draft, and the model's answer.
export function annualExcerpt(text: string, budget: number): string {
  const data = encoder.encode(text);
  if (data.length <= budget) return text;
  return new TextDecoder().decode(data.subarray(0, budget - 3), { stream: true }) + '…';
}

function monthOf(log: ProgressLog) {
  return format(subHours(parseISO(log.timestamp), 5), 'yyyy-MM');
}

export function yearHighlights(logs: ProgressLog[], media: MediaItem[]): WrappedFact[] {
  const titles = new Map(media.map(m => [m.id, m.title]));
  const months = new Map<string, ProgressLog[]>();
  const journeys = new Map<string, Set<string>>();
  for (const log of [...logs].sort((a,b) => a.timestamp.localeCompare(b.timestamp))) {
    const month = monthOf(log);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(log);
    if (log.metricType === 'statusChange') continue;
    if (!journeys.has(log.mediaId)) journeys.set(log.mediaId, new Set());
    journeys.get(log.mediaId)!.add(month);
  }
  const facts: WrappedFact[] = [];
  for (const [month, entries] of months) {
    const progress = entries.filter(l => l.metricType !== 'statusChange');
    const counts = new Map<string, number>();
    for (const l of progress) counts.set(l.mediaId, (counts.get(l.mediaId) || 0) + 1);
    const top = [...counts].sort((a,b) => b[1]-a[1])[0];
    const score = (l: ProgressLog) => (l.thoughts?.trim() ? 6 : 0) + (l.sessionImpact || 0);
    const moment = progress.filter(l => titles.has(l.mediaId)).sort((a,b) => score(b)-score(a))[0];
    const parts = [
      month + ' recorded ' + entries.length + ' logs, ' + counts.size + ' works with progress.',
      top && 'Most progress logs: ' + annualExcerpt(titles.get(top[0]) || 'Unknown',100) + ' (' + top[1] + ').',
      moment && score(moment) && [
        annualExcerpt(titles.get(moment.mediaId)!,100),
        moment.sessionImpact && 'impact ' + moment.sessionImpact + '/5',
        moment.thoughts?.trim() && 'journal excerpt ' + annualExcerpt(moment.thoughts.trim(),350),
      ].filter(Boolean).join(' — '),
    ];
    facts.push({ id:'month-'+month, kind:'insight', title:month,
      mediaIds:[...new Set([...(top ? [top[0]] : []), ...(moment ? [moment.mediaId] : [])])],
      evidence:parts.filter(Boolean).join(' ') });
  }
  const arcs = [...journeys].filter(([id,set]) => set.size >= 2 && titles.has(id))
    .map(([id,set]) => {
      const dates = [...set];
      const gaps = dates.slice(1).map((d,i) => Number(d.slice(-2))-Number(dates[i].slice(-2))-1);
      return {id, dates, gap:Math.max(...gaps)};
    });
  // Alternate long-running works with returns after a gap in recorded activity.
  const longest = [...arcs].sort((a,b) => b.dates.length-a.dates.length);
  const returns = arcs.filter(a => a.gap).sort((a,b) => b.gap-a.gap);
  const selected = new Set(longest.flatMap((a,i) => returns[i] ? [a, returns[i]] : [a]));
  for (const {id,dates,gap} of [...selected].slice(0,12)) {
    const title = annualExcerpt(titles.get(id)!,120);
    facts.push({id:'arc-'+id, kind:'insight', title, mediaId:id,
      evidence:title+' had recorded progress in '+dates.join(', ')+'. Longest intervening gap in progress logs: '+gap+' full months. Reasons unknown.'});
  }
  return facts;
}

export function annualDeepDive(context: string, logs: ProgressLog[], media: MediaItem[]) {
  // Budget each section independently so long journals cannot crowd out completions.
  const sections = context.split(/\n\s*\n/).filter(s => s.trim());
  const highlights = yearHighlights(logs,media).map(f => f.evidence).join('\n');
  const share = Math.floor(46000 / Math.max(1,sections.length));
  const excerpts = sections.map(s => annualExcerpt(s, Math.max(900,share)));
  return 'YEAR IN REVIEW. Examine all active quarters and trace changes across months. Treat excerpts as partial.\n'
    + highlights + '\n\n' + annualExcerpt(excerpts.join('\n\n'),48000);
}

function fitRows<T>(rows:T[], budget:number) {
  return rows.filter(row => {
    const size = bytes(JSON.stringify(row))+1;
    if (size > budget) return false;
    budget -= size;
    return true;
  });
}

export function annualEvidence(source: WrappedEvidence, logs: ProgressLog[], media: MediaItem[]): WrappedEvidence {
  const groups = new Map<string, WrappedFact[]>();
  const dates = new Map(logs.map(l => ['journal-'+l.id,monthOf(l)]));
  for (const f of source.facts) {
    const key = dates.get(f.id) || f.kind;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(f);
  }
  // Deal one card per month or category before selecting the next round.
  const ordered: WrappedFact[] = [];
  for (let i=0; ordered.length < source.facts.length; i++) {
    for (const group of groups.values()) if (group[i]) ordered.push(group[i]);
  }
  const firstJournals = [...groups].filter(([key]) => /^\d{4}-\d{2}$/.test(key))
    .map(([,group]) => group[0]);
  const facts = fitRows([...yearHighlights(logs,media), ...firstJournals,
    ...ordered.filter(f => !firstJournals.includes(f))], 48000);
  const ids = new Set(facts.flatMap(f => f.mediaId ? [f.mediaId] : f.mediaIds || []));
  return {...source, facts,
    editorialSalience:annualExcerpt(source.editorialSalience,3500),
    editorialCalibration:annualExcerpt(source.editorialCalibration,2000),
    backgroundNotes:fitRows(source.backgroundNotes || [],2500),
    media:fitRows([...source.media].sort((a,b) => Number(ids.has(b.id))-Number(ids.has(a.id))),12000),
  };
}
