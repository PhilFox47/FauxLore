import type { Express } from 'express';
import type { ServerContext } from '../context';
import { isSceneReference } from '../services/codexReferences';
import { games, type Clues } from '../../src/lib/minigames';

export function registerMinigameRoutes(app: Express, { db, getAuthUser }: ServerContext) {
  const scores = db.prepare(`SELECT game, count(*) plays, max(score) best, max(streak) streak
 FROM minigame_runs WHERE userId=? GROUP BY game`);
  app.get('/api/minigames', (req, res) => {
    const user = getAuthUser(req, res);
    if (!user) return;
    // A single read of existing dossiers. Never start research on game entry.
    const clues: Record<string, Clues> = Object.create(null);
    const rows = db
      .prepare(
        `SELECT c.mediaId,c.data FROM media_codex c
   JOIN media m ON m.id=c.mediaId AND m.userId=c.userId
   WHERE c.userId=? AND c.status='ready' AND m.status IN ('Completed','Extras','Caught Up')
   ORDER BY c.updatedAt DESC`,
      )
      .iterate(user) as Iterable<{ mediaId: string; data: string }>;
    for (const { mediaId, data } of rows) {
      if (clues[mediaId]) continue;
      try {
        const d = JSON.parse(data);
        const memories = (Array.isArray(d.flavorTexts) ? d.flavorTexts : [])
          .filter(
            (m: any) =>
              typeof m?.text === 'string' &&
              m.scope !== 'medium' &&
              !(m.kind === 'reference' && isSceneReference(m.text)),
          )
          .map((m: any) => ({
            text: m.text,
            why: typeof m.why === 'string' ? m.why : undefined,
            attribution: typeof m.attribution === 'string' ? m.attribution : undefined,
          }));
        const names = (area: string) =>
          Array.isArray(d[area])
            ? d[area].map((e: any) => e?.name).filter((n: any) => typeof n === 'string' && n.trim())
            : [];
        const people = names('characters');
        const hints = [
          ['Object', names('items')[0]],
          ['Faction', names('factions')[0]],
          ['Location', names('locations')[0]],
          ['Supporting cast', people[1]],
          ['Character', people[0]],
        ]
          .filter(([, n]) => n)
          .map(([label, name]) => ({ label, name }));
        clues[mediaId] = { memories, hints };
      } catch {
        /* Ignore a corrupt dossier, leave other games available. */
      }
    }
    res.set('Cache-Control', 'no-store').json({ clues, scores: scores.all(user) });
  });
  app.post('/api/minigames/scores', (req, res) => {
    const user = getAuthUser(req, res);
    if (!user) return;
    const { runId, game, score, streak } = req.body || {};
    if (
      typeof runId !== 'string' ||
      !/^[\w-]{8,80}$/.test(runId) ||
      !games.includes(game) ||
      ![score, streak].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000000)
    ) {
      return res.status(400).json({ error: 'Invalid game result' });
    }
    db.prepare(
      'INSERT INTO minigame_runs(userId,runId,game,score,streak) VALUES(?,?,?,?,?) ON CONFLICT(userId,runId) DO NOTHING',
    ).run(user, runId, game, score, streak);
    res.json(scores.all(user));
  });
}
