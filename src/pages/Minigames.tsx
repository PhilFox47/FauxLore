import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  AudioLines,
  Target,
  Hourglass,
  Scan,
  ArrowUpDown,
  KeyRound,
  Feather,
  Trophy,
  Flame,
  CalendarDays,
  Shuffle,
  Search,
  Gamepad2,
  Play,
  Check,
  LockKeyhole,
} from 'lucide-react';
import { v4 as uuid } from 'uuid';
import { useMediaContext } from '../contexts/MediaContext';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../services/db';
import { MEDIA_TYPES } from '../types/schema';
import {
  buildLibrary,
  maskTitle,
  candidates,
  compare,
  day,
  games,
  isPlacement,
  metrics,
  pairFor,
  seeded,
  shuffle,
  timelines,
  type Clues,
  type Game,
  type Metric,
  type Score,
  type Timeline,
  type Work,
} from '../lib/minigames';
import './Minigames.css';

const info = {
  echo: [
    'Echoes',
    AudioLines,
    '#bb98ff',
    'Trace a Codex memory back to its title.',
    '10 rounds',
    'Needs a finished or caught-up title with a unique Codex memory.',
  ],
  lore: [
    'Lorele',
    Target,
    '#74b9ff',
    'Follow the comparisons to a hidden title.',
    '8 guesses',
    'Log progress on two different titles.',
  ],
  chrono: [
    'ChronoLore',
    Hourglass,
    '#ffc16b',
    'Place each title on your personal timeline.',
    '3 lives',
    'Choose a timeline with at least three dated works and two different dates.',
  ],
  cover: [
    'Cover-Up',
    Scan,
    '#ff91c7',
    'Recognize a cover as the pixels sharpen.',
    '6 guesses',
    'Add a cover to a title in your library.',
  ],
  higher: [
    'Higher or Lower',
    ArrowUpDown,
    '#63dfb2',
    'Pick the larger value and keep your streak alive.',
    'Sudden death',
    'Choose a metric with two distinct recorded values.',
  ],
  riddle: [
    'The Lorekeeper’s Riddle',
    KeyRound,
    '#ff876d',
    'Uncover a world one Codex clue at a time.',
    'Up to 5 clues',
    'Needs a finished or caught-up Codex with two or more named characters, locations, factions or items.',
  ],
  journal: [
    'Did I Really Say That?',
    Feather,
    '#83deef',
    'Match your own journal thoughts to a work.',
    '10 rounds',
    'Write a Journal Thought on a progress log to play.',
  ],
} as const;
type Run = {
  game: Game;
  seed: string;
  pool: Work[];
  answers: Work[];
  id: string;
  daily: boolean;
  mode: Timeline;
  metric?: Metric;
};
type Result = { score: number; streak: number };
const theme = (game: Game) => ({ '--accent': info[game][2] }) as React.CSSProperties;
function Artwork({ game }: { game: Game }) {
  const Icon = info[game][1];
  return (
    <div className="arc-art" aria-hidden="true">
      <div className="arc-orbit" />
      <div className="arc-orbit small" />
      <Icon size={64} strokeWidth={1.6} />
      <i>✦</i>
      <i>✧</i>
    </div>
  );
}
function Portrait({ w }: { w: Work }) {
  return (
    <span className="arc-portrait">
      {w.coverImageUrl ? (
        <img
          loading="lazy"
          src={w.coverImageUrl}
          alt=""
          onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
        />
      ) : (
        w.title[0]
      )}
    </span>
  );
}
function Caption({ w }: { w: Work }) {
  return (
    <span className="arc-caption">
      <Portrait w={w} />
      <span>
        <b>{w.title}</b>
        <small>{[w.mediaType, w.year].filter(Boolean).join(' · ')}</small>
      </span>
    </span>
  );
}
export function Minigames() {
  const { user } = useAuth();
  return <Arcade key={user?.id} account={user!.id} />;
}
function Arcade({ account }: { account: string }) {
  const { media, logs, settings, artifacts, isLoading } = useMediaContext();
  const [scores, setScores] = useState<Score[]>([]);
  const [clues, setClues] = useState<Record<string, Clues>>({});
  const [status, setStatus] = useState('loading');
  const [filter, setFilter] = useState('');
  const [daily, setDaily] = useState(false);
  const [mode, setMode] = useState<Timeline>('First encounter');
  const [metric, setMetric] = useState<Metric>();
  const [run, setRun] = useState<Run>();
  const [selection, select] = useState<Game>();
  const [result, setResult] = useState<Result>();
  const [saving, setSaving] = useState('');
  const [retry, reload] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    apiFetch('/api/minigames')
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => {
        if (active) {
          setScores(data.scores);
          setClues(data.clues);
          setStatus('ready');
        }
      })
      .catch(() => {
        if (active) setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [retry]);
  useEffect(() => {
    top.current?.scrollIntoView({ block: 'start' });
  }, [selection, run, result]);
  const library = useMemo(
    () => buildLibrary(media, logs, settings, artifacts, clues),
    [media, logs, settings, artifacts, clues],
  );
  const list = filter ? library.filter((w) => w.mediaType === filter) : library;
  const pool = selection ? candidates(list, selection, mode) : [];
  const enabled =
    list.length >= 2 &&
    pool.length > 0 &&
    (selection !== 'chrono' || (pool.length >= 3 && new Set(pool.map((w) => w.dates[mode])).size > 1)) &&
    (selection !== 'higher' || !!pairFor(pool, 'check', metric));
  function start(game: Game, asDaily = daily) {
    const id = uuid(),
      seed = asDaily
        ? [
            account,
            day(new Date().toISOString()),
            game,
            filter,
            game === 'chrono' ? mode : game === 'higher' ? metric : '',
          ].join('/')
        : id;
    const deck = shuffle(pool, seeded(seed));
    if (game === 'chrono') {
      const second = deck.findIndex((w) => w.dates[mode] !== deck[0].dates[mode]);
      if (second > 1) [deck[1], deck[second]] = [deck[second], deck[1]];
    }
    setRun({ game, id, seed, pool: deck, answers: list, daily: asDaily, mode, metric });
    setResult(undefined);
    setSaving('');
  }
  async function save(r: Run, value: Result) {
    setSaving('Saving…');
    try {
      const res = await apiFetch('/api/minigames/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: r.id, game: r.game, ...value }),
      });
      if (!res.ok) throw Error();
      setScores(await res.json());
      setSaving('Saved');
    } catch {
      setSaving('error');
    }
  }
  const record = scores.find((s) => s.game === selection);
  const back = () => {
    setRun(undefined);
    setResult(undefined);
    select(undefined);
  };
  return (
    <div className="arc" ref={top}>
      {status === 'error' && (
        <button className="arc-btn" onClick={() => reload(retry + 1)}>
          Could not load Codex clues or scores. Retry
        </button>
      )}
      {!selection ? (
        <>
          <header className="arc-head">
            <div>
              <div className="arc-kicker">
                <Gamepad2 size={16} /> EXPLORE / ARCADE
              </div>
              <h1>Minigames</h1>
              <p>Seven games built from your own library.</p>
            </div>
            <div className="arc-totals">
              <Trophy size={20} />
              <div>
                <b>{scores.reduce((a, s) => a + s.plays, 0)}</b>
                <small>Games played</small>
              </div>
              <Flame size={20} />
              <div>
                <b>{Math.max(0, ...scores.map((s) => s.streak))}</b>
                <small>Best streak</small>
              </div>
            </div>
          </header>
          <div className="arc-tools">
            <div className="arc-switch">
              <button aria-pressed={!daily} onClick={() => setDaily(false)}>
                <Shuffle size={15} />
                Free play
              </button>
              <button aria-pressed={daily} onClick={() => setDaily(true)}>
                <CalendarDays size={15} />
                Daily
              </button>
            </div>
            <select aria-label="Media type" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All formats · {library.length}</option>
              {MEDIA_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </div>
          {daily && <p>Replay today’s seeded challenges. A new selection arrives at 05:00 local time.</p>}
          {isLoading || status === 'loading' ? (
            <p>Gathering your library…</p>
          ) : (
            <div className="arc-grid">
              {games.map((game, i) => {
                const [title, , , desc, rule] = info[game],
                  stats = scores.find((s) => s.game === game);
                return (
                  <button className="arc-card" key={game} style={theme(game)} onClick={() => select(game)}>
                    <div className="arc-mast">
                      <span>
                        0{i + 1} / {rule}
                      </span>
                      <ArrowUpRight size={19} />
                    </div>
                    <Artwork game={game} />
                    <div className="arc-copy">
                      <h2>{title}</h2>
                      <p>{desc}</p>
                    </div>
                    <footer>
                      <span>
                        <Trophy size={14} />
                        {stats ? 'Best ' + stats.best.toLocaleString() : 'Unplayed'}
                      </span>
                      <b>
                        {daily ? 'Daily' : 'Play'} <Play size={13} fill="currentColor" />
                      </b>
                    </footer>
                  </button>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div style={theme(selection)} className="arc-game">
          <button className="arc-back" onClick={back} disabled={saving === 'Saving…'}>
            <ArrowLeft size={16} />
            {run && !result ? 'Leave game' : 'All games'}
          </button>
          <div className="arc-kicker">
            {(run?.daily ?? daily) ? 'Daily challenge' : 'Free play'} · {filter || 'All formats'}
          </div>
          <h1>{info[selection][0]}</h1>
          {!run ? (
            <section className="arc-stage">
              <Artwork game={selection} />
              <h2>{info[selection][3]}</h2>
              <p>
                {info[selection][4]} · {pool.length} eligible titles
              </p>
              {selection === 'chrono' && (
                <select
                  aria-label="Timeline"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as Timeline)}
                >
                  {timelines.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              )}
              {selection === 'higher' && (
                <select
                  aria-label="Metric"
                  value={metric || ''}
                  onChange={(e) => setMetric((e.target.value || undefined) as Metric | undefined)}
                >
                  <option value="">Mixed metrics</option>
                  {metrics.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              )}
              {selection === 'journal' && <p>Your private Journal Thoughts will appear on screen.</p>}
              {enabled ? (
                <button className="arc-primary" onClick={() => start(selection)}>
                  <Play size={17} />
                  Start game
                </button>
              ) : (
                <p className="arc-warn">
                  <LockKeyhole size={17} />
                  {list.length < 2
                    ? 'At least two consumed titles are needed. Try All formats.'
                    : info[selection][5]}
                </p>
              )}
              <small>
                Personal best {record?.best || 0} · Best streak {record?.streak || 0} · {record?.plays || 0}{' '}
                plays
              </small>
            </section>
          ) : result ? (
            <section className="arc-stage">
              <Trophy className="arc-highlight" size={54} />
              <div className="arc-kicker">Game complete</div>
              <h1>{result.score.toLocaleString()} pts</h1>
              <p>Best streak this game · {result.streak}</p>
              {saving === 'error' ? (
                <button className="arc-btn" onClick={() => save(run, result)}>
                  Score not saved · Retry
                </button>
              ) : (
                <small>
                  {saving} · Personal best {Math.max(record?.best || 0, result.score)}
                </small>
              )}
              <button
                disabled={saving === 'Saving…'}
                className="arc-primary"
                onClick={() => start(selection, false)}
              >
                Play again · Free play
              </button>
            </section>
          ) : (
            <Match
              run={run}
              finish={(value) => {
                setResult(value);
                void save(run, value);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Match({ run, finish }: { run: Run; finish: (r: Result) => void }) {
  const { game, pool, mode, seed, metric, answers } = run;
  const [index, advance] = useState(0);
  const [score, points] = useState(0);
  const [streak, combo] = useState(0);
  const [best, peak] = useState(0);
  const [lives, life] = useState(3);
  const [line, insert] = useState(() =>
    pool.slice(0, 2).sort((a, b) => a.dates[mode].localeCompare(b.dates[mode])),
  );
  const [outcome, setOutcome] = useState<{ win: boolean; amount: number; reason: string }>();
  const chrono = game === 'chrono',
    higher = game === 'higher',
    quiz = game === 'echo' || game === 'journal';
  const rounds = chrono ? pool.length - 2 : higher ? Infinity : quiz ? Math.min(pool.length, 10) : 1;
  const roundSeed = seed + '#' + index;
  const pair = higher ? pairFor(pool, roundSeed, metric)! : null;
  const w = pair
    ? pair.works.reduce((a, b) => (a.values[pair.key]! > b.values[pair.key]! ? a : b))
    : pool[index + (chrono ? 2 : 0)];
  const end = index + 1 >= rounds || (higher && outcome && !outcome.win) || (chrono && lives === 0);
  function resolve(win: boolean, amount: number, reason = '') {
    if (outcome) return;
    const earned = win ? amount : 0;
    setOutcome({ win, amount: earned, reason });
    points(score + earned);
    combo(win ? streak + 1 : 0);
    peak(Math.max(best, win ? streak + 1 : 0));
    if (chrono && !win) life(lives - 1);
  }
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outcome) panel.current?.scrollIntoView({ block: 'nearest' });
    else if (index > 0) anchor.current?.scrollIntoView({ block: 'start' });
  }, [index, outcome]);
  return (
    <>
      <div ref={anchor} className="arc-bar">
        <b>
          Round {index + 1}
          {Number.isFinite(rounds) ? ' / ' + rounds : ''}
        </b>
        {chrono && <span>{lives} lives</span>}
        <span>
          <Flame size={16} /> {streak}
        </span>
        <b>{score} pts</b>
      </div>
      <section className="arc-stage" key={index}>
        {chrono ? (
          <>
            <div className="arc-kicker">{mode}</div>
            <h2>Where does this fit?</h2>
            <Caption w={w} />
            <div className="arc-line">
              {Array.from({ length: line.length + 1 }, (_, i) => (
                <React.Fragment key={i}>
                  {!outcome && (
                    <button
                      className="arc-slot"
                      onClick={() => {
                        const win = isPlacement(line, i, w, mode);
                        resolve(win, 100);
                        insert([...line, w].sort((a, b) => a.dates[mode].localeCompare(b.dates[mode])));
                      }}
                    >
                      + Place here
                    </button>
                  )}
                  {line[i] && (
                    <div className={line[i] === w ? 'current' : ''}>
                      <Caption w={line[i]} />
                      <b>{line[i].dates[mode]}</b>
                    </div>
                  )}
                </React.Fragment>
              ))}
            </div>
          </>
        ) : pair ? (
          <>
            <div className="arc-kicker">Pick the higher value</div>
            <h2>{pair.key}</h2>
            <div className="arc-pair">
              {pair.works.map((item) => (
                <button
                  key={item.id}
                  disabled={!!outcome}
                  onClick={() => resolve(item === w, 100)}
                  className={outcome && item === w ? 'current' : ''}
                >
                  <Portrait w={item} />
                  <b>{item.title}</b>
                  <small>
                    {item.mediaType} · {item.year || '—'}
                  </small>
                  {outcome && <strong>{item.values[pair.key]?.toLocaleString()}</strong>}
                </button>
              ))}
            </div>
          </>
        ) : (
          <Guess
            game={game}
            w={w}
            answers={answers}
            seed={roundSeed}
            resolved={!!outcome}
            resolve={resolve}
          />
        )}
        {outcome && (
          <div ref={panel} className="arc-result" aria-live="polite">
            <div className="arc-kicker">
              {outcome.win ? (
                <>
                  <Check size={18} />
                  Correct · +{outcome.amount}
                </>
              ) : (
                outcome.reason || 'Missed this one'
              )}
            </div>
            <Caption w={w} />
            <small>
              {chrono
                ? mode + ' · ' + w.dates[mode]
                : w.dates['Last seen']
                  ? 'Last logged · ' + w.dates['Last seen']
                  : w.status}
            </small>
            <button
              className="arc-primary"
              onClick={() => {
                if (end) finish({ score, streak: best });
                else {
                  advance(index + 1);
                  setOutcome(undefined);
                }
              }}
            >
              {end ? 'See results' : 'Next round'} →
            </button>
          </div>
        )}
      </section>
    </>
  );
}

type Resolve = (win: boolean, amount: number, reason?: string) => void;
function Guess({
  game,
  w,
  answers,
  seed,
  resolved,
  resolve,
}: {
  game: Game;
  w: Work;
  answers: Work[];
  seed: string;
  resolved: boolean;
  resolve: Resolve;
}) {
  const [wrong, setWrong] = useState<Work[]>([]);
  const [choices, showChoices] = useState(false),
    [format, reveal] = useState(false),
    [extra, more] = useState(false);
  const [skips, skip] = useState(0);
  const [broken, fail] = useState(false);
  const quiz = game === 'echo' || game === 'journal',
    lore = game === 'lore',
    cover = game === 'cover';
  const limit = Math.min(answers.length, lore ? 8 : cover ? 6 : quiz ? 3 : w.hints.length);
  const turn = wrong.length + skips;
  const remaining = answers.filter((x) => !wrong.includes(x));
  const lines = shuffle(game === 'echo' ? w.memories : w.journal, seeded(seed));
  const penalty = Number(choices) + Number(format) + Number(extra);
  const points = Math.max(10, 100 - turn * (quiz ? 20 : 10) - penalty * 15);
  function guess(item: Work) {
    if (resolved) return;
    if (item === w) return resolve(true, points);
    setWrong([...wrong, item]);
    if (turn + 1 >= limit) resolve(false, 0);
  }
  const options = useMemo(() => {
    if (!choices) return [];
    const rng = seeded(seed + 'choices');
    const distractors = shuffle(
      remaining.filter((x) => x !== w),
      rng,
    ).sort((a, b) => Number(b.mediaType === w.mediaType) - Number(a.mediaType === w.mediaType));
    return shuffle([w, ...distractors.slice(0, 3)], rng);
  }, [choices, seed]);
  return (
    <>
      {!resolved && (
        <div className="arc-kicker">
          Guess {turn + 1} / {limit} · {points} pts available
        </div>
      )}
      {quiz && (
        <>
          {lines.slice(0, extra ? 2 : 1).map((l) => (
            <div key={l.text} className="arc-quote">
              <blockquote>“{resolved ? l.text : maskTitle(l.text, w.originalTitle)}”</blockquote>
              {resolved && <small>{[l.attribution, l.why].filter(Boolean).join(' · ')}</small>}
            </div>
          ))}
          {!resolved && (
            <>
              <small>Each hint costs 15 points</small>
              <div className="arc-tools">
                <button
                  className="arc-btn"
                  disabled={choices || remaining.length < 4}
                  onClick={() => showChoices(true)}
                >
                  Four choices
                </button>
                <button className="arc-btn" disabled={extra || lines.length < 2} onClick={() => more(true)}>
                  {game === 'echo' ? 'Another memory' : 'Another thought'}
                </button>
                <button
                  className="arc-btn"
                  disabled={format || answers.every((a) => a.mediaType === w.mediaType)}
                  onClick={() => reveal(true)}
                >
                  {format ? w.mediaType : 'Reveal format'}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {cover && (
        <>
          {broken ? (
            <p>Cover unavailable. Skip to reveal the title.</p>
          ) : (
            <PixelCover w={w} level={resolved ? 6 : turn} failed={() => fail(true)} />
          )}
        </>
      )}
      {game === 'riddle' && (
        <div className="arc-hints">
          {w.hints.slice(0, resolved ? 5 : turn + 1).map((h) => (
            <div key={h.name}>
              <small>{h.label}</small>
              {h.name}
            </div>
          ))}
        </div>
      )}
      {lore ? (
        <>
          <p>
            Guess a title. Arrows point toward the hidden value. Green matches, amber overlaps, and — means
            unknown.
          </p>
          {wrong.length > 0 && <Comparisons wrong={wrong} target={w} />}
        </>
      ) : (
        wrong.length > 0 && <p role="status">Incorrect · {wrong.map((x) => x.title).join(' / ')}</p>
      )}
      {!resolved && (
        <>
          {choices ? (
            <div className="arc-choices">
              {options.map((x) => (
                <button key={x.id} disabled={wrong.includes(x)} onClick={() => guess(x)}>
                  <Caption w={x} />
                </button>
              ))}
            </div>
          ) : (
            <Picker works={remaining} pick={guess} key={turn} />
          )}
          <div className="arc-tools">
            {(cover || game === 'riddle') && turn + 1 < limit && (
              <button className="arc-btn" onClick={() => skip(skips + 1)}>
                {cover ? 'Sharpen' : 'Next clue'} · −10
              </button>
            )}
            <button className="arc-back" onClick={() => resolve(false, 0, 'Answer revealed')}>
              Give up
            </button>
          </div>
        </>
      )}
    </>
  );
}
function Picker({ works, pick }: { works: Work[]; pick: (w: Work) => void }) {
  const [query, type] = useState(''),
    [open, toggle] = useState(false),
    [active, highlight] = useState(0);
  const rows = works
    .filter((w) =>
      [w.title, w.mediaType, w.year].join(' ').toLowerCase().includes(query.toLowerCase().trim()),
    )
    .sort((a, b) => a.title.localeCompare(b.title));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) box.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);
  return (
    <div
      className="arc-picker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false);
      }}
    >
      <label>
        <Search size={18} />
        <input
          aria-label="Search your library"
          autoComplete="off"
          placeholder="Search your library…"
          role="combobox"
          aria-controls="titles"
          aria-expanded={open}
          aria-activedescendant={open && rows.length ? 'title-' + active : undefined}
          value={query}
          onFocus={() => toggle(true)}
          onClick={() => toggle(true)}
          onChange={(e) => {
            type(e.target.value);
            highlight(0);
            toggle(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') toggle(false);
            if (e.key === 'Enter' && open && rows[active]) pick(rows[active]);
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              toggle(true);
              highlight(Math.max(0, Math.min(rows.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1))));
            }
          }}
        />
      </label>
      {open && (
        <div id="titles" role="listbox" ref={box}>
          {rows.map((w, i) => (
            <button
              id={'title-' + i}
              key={w.id}
              tabIndex={-1}
              role="option"
              aria-selected={active === i}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(w)}
            >
              <Caption w={w} />
            </button>
          ))}
          {!rows.length && <p>No matching titles</p>}
        </div>
      )}
    </div>
  );
}
function PixelCover({ w, level, failed }: { w: Work; level: number; failed: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const width = [6, 10, 16, 24, 40, 64, 320][level];
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const canvas = ref.current;
      if (!canvas) return;
      canvas.width = width;
      canvas.height = Math.round(width * 1.4);
      canvas.getContext('2d')?.drawImage(img, 0, 0, width, canvas.height);
    };
    img.onerror = failed;
    img.src = w.coverImageUrl!;
    return () => {
      img.onload = null;
      img.onerror = null;
    };
  }, [width, w]);
  return (
    <canvas
      aria-label="Mystery cover"
      ref={ref}
      style={{ imageRendering: level === 6 ? 'auto' : 'pixelated' }}
    />
  );
}

function Comparisons({ wrong, target }: { wrong: Work[]; target: Work }) {
  function row(w: Work) {
    const exact = (a?: string, b?: string) => (!a || !b ? '—' : a === b ? '✓' : '×');
    const overlap = (a: string[] = [], b: string[] = []) =>
      !a.length || !b.length
        ? '—'
        : a.length === b.length && a.every((v) => b.includes(v))
          ? '✓'
          : a.some((v) => b.includes(v))
            ? '≈'
            : '×';
    return [
      ['Format', w.mediaType, exact(w.mediaType, target.mediaType)],
      ['Year', w.year, compare(w.year, target.year)],
      ...(['Master Pages', 'Rating', 'Sessions', 'Logs'] as Metric[]).map((k) => [
        k,
        w.values[k],
        compare(w.values[k], target.values[k]),
      ]),
      ['Genres', w.genres?.join(', '), overlap(w.genres, target.genres)],
      ['Tags', w.tags?.join(', '), overlap(w.tags, target.tags)],
      ['Status', w.status, exact(w.status, target.status)],
      ['Creator', w.creator, exact(w.creator, target.creator)],
      ...(['First encounter', 'Last seen'] as Timeline[]).map((k) => [
        k,
        w.dates[k],
        compare(w.dates[k], target.dates[k]),
      ]),
    ];
  }
  return (
    <div className="arc-compare">
      <table>
        <thead>
          <tr>
            <th>Title</th>
            {row(target).map(([k]) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {wrong
            .slice()
            .reverse()
            .map((w) => (
              <tr key={w.id}>
                <th>{w.title}</th>
                {row(w).map(([k, v, c]) => (
                  <td key={k} data-match={c}>
                    <b>{c}</b>
                    {v ?? '—'}
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
