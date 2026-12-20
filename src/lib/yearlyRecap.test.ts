import test from 'node:test';
import assert from 'node:assert/strict';
import { annualDeepDive, yearHighlights } from './yearlyRecap';
import { buildWrappedEvidence } from './wrappedEvidence';
import { normalizeEditorialPlan, normalizeRecap } from '../services/recapAi';
import type { MediaItem, ProgressLog } from '../types/schema';

test('annual selection covers the full calendar within a bounded archive', () => {
  const media: MediaItem[] = Array.from({length:240}, (_,i) => ({
    id:crypto.randomUUID(), title:'Book '+i, mediaType:'Book', status:'Active',
    genres:[], tags:[], tropes:[], createdAt:'2025-01-01', updatedAt:'2025-12-31',
  }));
  const logs: ProgressLog[] = Array.from({length:1200}, (_,i) => ({
    id:crypto.randomUUID(), mediaId:media[i%240].id, metricType:'pagesRead', delta:12,
    timestamp:new Date(2025, i%12, 1+i%27, 12).toISOString(),
    thoughts:'A distinct thought '+i+' '+ '📚'.repeat(500), sessionImpact:5,
  }));
  const result = buildWrappedEvidence({timeframe:'year',timeId:'2025',logs,history:logs,media});
  const months = result.facts.filter(f=>f.id.startsWith('month-'));
  assert.equal(months.length,12);
  assert.ok(months.every(f=>f.evidence.includes('100 logs')));
  const journalIds = new Set(result.facts.filter(f=>f.kind==='journal').map(f=>f.id));
  const represented = logs.filter(l=>journalIds.has('journal-'+l.id)).map(l=>new Date(l.timestamp).getMonth());
  assert.equal(new Set(represented).size,12);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 72000);
  const context = annualDeepDive('a'.repeat(200000)+'\n\nMEDIA COMPLETED\nBook 1',logs,media);
  assert.ok(Buffer.byteLength(context)<65000);
  assert.match(context,/MEDIA COMPLETED/);
  const arc = yearHighlights([logs[0],{...logs[1],mediaId:media[0].id,timestamp:'2025-05-01T04:59:00'}],media);
  assert.match(arc.at(-1)!.evidence,/2025-01, 2025-04.*2 full months/);
});

test('long annual outlines and awards survive normalization without expanding monthly defaults', () => {
  const angles = Array(18).fill({thesis:'claim',evidence:'source',twist:'connection'});
  assert.equal(normalizeEditorialPlan({angles},true).angles.length,16);
  assert.equal(normalizeEditorialPlan({angles}).angles.length,4);
  const awards = Array(8).fill({award:'Prize',title:'Book'});
  assert.equal(normalizeRecap({awards},'',true).awards.length,6);
  assert.equal(normalizeRecap({awards}).awards.length,3);
});
