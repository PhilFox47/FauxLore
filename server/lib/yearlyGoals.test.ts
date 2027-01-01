import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../db/schema';
import { calculateRPGState } from '../../src/lib/rpgSystem';
import { rollYearlyGoals, mergeGoalEdits } from './yearlyGoals';
import { MEDIA_TYPES, getMetricForType } from '../../src/types/schema';

function fixture() {
  const db = new Database(':memory:');
  initSchema(db);
  db.exec('ALTER TABLE media ADD COLUMN storyHeavyModifier REAL');
  db.exec(`INSERT INTO users (id, username, passwordHash) VALUES ('a','a','test'),('b','b','test');
    INSERT INTO settings (userId,yearlyGoals) VALUES ('a','{"Game":25,"Book":10}')`);
  for (const type of MEDIA_TYPES) {
    db.prepare(`INSERT INTO media (id,userId,title,mediaType,status) VALUES (?,'a',?,?,'Active')`).run(type,type,type);
  }
  const log = db.prepare(`INSERT INTO logs (id,userId,mediaId,timestamp,metricType,delta,isHistoric)
    VALUES (lower(hex(randomblob(16))),'a',?,?,?,?,?)`);
  return {db,log};
}

test('05:00 in Berlin snapshots prior progress once, independently of old targets',()=>{
  const {db,log} = fixture();
  const roll = (date:string) => rollYearlyGoals(db,'a','Europe/Berlin',new Date(date));
  log.run('Game','2026-01-01T04:00:00Z','playtimeHours',1000,0);
  log.run('Book','2027-01-01T03:59:59Z','pagesRead',8000,0);
  log.run('Game','2027-01-01T04:00:00Z','playtimeHours',10,0);
  log.run('Game','2026-07-01T00:00:00Z','playtimeHours',100,1);
  log.run('Book','2026-07-01T00:00:00Z','statusChange',500,0);
  assert.equal(roll('2027-01-01T03:59:59Z').Game,25);
  const saved = roll('2027-01-01T04:00:00Z');
  assert.equal(saved.Game,900);
  assert.equal(saved.Total,18000);
  assert.equal(saved.Book,7200);
  assert.equal(saved.Movie,0);
  assert.equal(saved.history?.[2026].Game,25);
  assert.equal(mergeGoalEdits(saved,{Game:5}).Game,900);
  assert.equal(rollYearlyGoals(db,'b','UTC',new Date('2027-05-01')).Game,undefined);
  const quests = (year:number) => calculateRPGState([],[],{yearlyGoals:saved},[],[],new Date(year,5,1)).quests;
  assert.equal(quests(2026).find(q=>q.title==='Game Mastery')?.targetAmount,25);
  assert.equal(quests(2027).find(q=>q.title==='Grandmaster of Media')?.targetAmount,18000);
  const edited = mergeGoalEdits(saved,{year:2027,Game:300});
  db.prepare('UPDATE settings SET yearlyGoals=? WHERE userId=?').run(JSON.stringify(edited),'a');
  assert.equal(roll('2027-10-10').Game,300);
  const next = roll('2028-01-11');
  assert.equal(next.Game,9);
  assert.equal(next.history?.[2027].Game,300);
  db.close();
});

test('all eight units, actual runtime and modifiers, and missed years',()=>{
  const {db,log} = fixture();
  db.exec("UPDATE media SET runtimeMinutes=100,storyHeavyModifier=2");
  for (const type of MEDIA_TYPES) log.run(type,'2027-06-01',getMetricForType(type),5,0);
  const saved = rollYearlyGoals(db,'a','UTC',new Date('2028-03-01'));
  for (const type of MEDIA_TYPES) assert.equal(saved[type],5);
  assert.equal(saved.Total,Math.ceil((24+48+30+40+40+1+5+20)*5*0.9));
  db.close();
});

test('existing 2027 targets round up once, preserving history, zero and manual overrides', () => {
  const {db} = fixture();
  const old = {year:2027, Game:1044.06, Book:1447.2, Movie:41.4, Manga:0, Comic:120, Total:18000.01, history:{2026:{Game:20.5}}};
  db.prepare("UPDATE settings SET yearlyGoals=? WHERE userId='a'").run(JSON.stringify(old));
  const read = () => rollYearlyGoals(db,'a','UTC',new Date('2027-01-02'));
  const rounded = read();
  assert.deepEqual(rounded, {...old, Game:1045, Book:1448, Movie:42, Total:18001});
  const changes = () => db.prepare("SELECT total_changes()").pluck().get();
  const before = changes();
  assert.deepEqual(read(), rounded);
  assert.equal(changes(), before);
  assert.equal(mergeGoalEdits(rounded,{year:2027,Game:5.1}).Game,6);
  db.close();
});
