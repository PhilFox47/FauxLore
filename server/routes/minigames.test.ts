import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { initSchema } from '../db/schema';
import { registerMinigameRoutes } from './minigames';
import type { ServerContext } from '../context';

test('private clues and scores stay per account, retries count once', async () => {
  const db = new Database(':memory:');
  initSchema(db);
  for (const id of ['one', 'two']) {
    db.prepare("INSERT INTO users (id,username,passwordHash) VALUES (?,?,'test')").run(id, id);
    db.prepare(
      "INSERT INTO media (id,userId,title,mediaType,status) VALUES (?,?,'Test','Movie','Completed')",
    ).run(id, id);
    db.prepare(
      "INSERT INTO media_codex (id,userId,mediaId,titleKey,title,mediaType,data,createdAt,updatedAt) VALUES (?,?,?,'k','Test','Movie',?,'now','now')",
    ).run(
      id,
      id,
      id,
      JSON.stringify({
        flavorTexts: [{ text: 'quote ' + id }, { scope: 'medium', text: 'format' }],
        characters: [{ name: 'Person' }],
      }),
    );
  }
  const app = express();
  app.use(express.json());
  registerMinigameRoutes(app, {
    db,
    getAuthUser: (req: express.Request, res: express.Response) => {
      if (!req.get('account')) res.sendStatus(401);
      return req.get('account');
    },
  } as unknown as ServerContext);
  const server = app.listen(0);
  try {
    const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/minigames';
    const read = async (account: string) => (await fetch(url, { headers: { account } })).json();
    assert.equal((await fetch(url)).status, 401);
    const post = (game: string) =>
      fetch(url + '/scores', {
        method: 'POST',
        headers: { account: 'one', 'Content-Type': 'application/json' },
        body: JSON.stringify({ game, runId: 'unique-run', score: 250, streak: 3 }),
      });
    assert.equal((await post('invalid')).status, 400);
    await post('echo');
    await post('echo');
    const a = await read('one');
    assert.deepEqual(Object.keys(a.clues), ['one']);
    assert.deepEqual(a.clues.one.memories, [{ text: 'quote one' }]);
    assert.deepEqual(a.scores, [{ game: 'echo', best: 250, plays: 1, streak: 3 }]);
    assert.deepEqual((await read('two')).scores, []);
    db.exec("UPDATE media SET status='Active'");
    assert.deepEqual((await read('one')).clues, {});
  } finally {
    server.close();
    db.close();
  }
});
