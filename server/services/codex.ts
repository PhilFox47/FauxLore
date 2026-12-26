import { hasUnwantedScript } from "./codexV3Language";
import type { CodexKnowledge } from "./codexV3Knowledge";
import { acceptsReference, hasReferenceContext, isSceneReference } from "./codexReferences";
import { v4 as uuidv4 } from "uuid";
import type { Db } from "../context";
import { getAiConfig, nanoGenerateText, parseJsonLoose, type AiConfig } from "../lib/ai";
import { cliProxyResearch, type CliProxyResearchResult } from "../lib/cliProxyResearch";
import { compileCodexV2, clearCodexV2Checkpoint } from "./codexV2";
import { buildCodexV3, persistCodexV3, type CodexV3Result } from "./codexV3";
import { memoryQuality, memoryTopicsOverlap, chooseCodexFollowUp, isGenericStructure,
  verifiedResearchSource, distinctScene } from "./codexQuality";
import { nextCallId, recordAiCallStart, recordAiCall, recordPayload } from "../lib/diagnostics";
import { searchProviderById } from "../../src/lib/searchProviders";
import {
  FACETS, FACET_FLOORS, TYPE_BRIEF,
  buildDossierPrompt, buildCodexFollowUpPrompt,
  subjectSeason, subjectYear,
  type CodexIdentity, type CodexSubject, type Facet,
} from "./codexResearch";

export { subjectSeason, subjectYear, type CodexSubject };

/**
 * The Codex: one researched dossier per media entry, shared by every AI feature.
 *
 * Auto-tagging, enemy generation and item generation all used to run their own
 * web search, which meant three lookups of the same facts, three different
 * pictures of the same universe, and a bill to match. Instead the first of those
 * tasks to touch a media entry builds its Codex — a single web-search pass that
 * writes down what the thing actually is: its cast, its enemies, its art style,
 * its iconic items, its vocabulary, and the terms that describe it.
 *
 * Afterwards the creative tasks are plain generation calls. They get the Codex as
 * ground truth and are free to invent on top of it, which is both cheaper and far
 * more consistent: the enemy, the loot and the tags all come from one canon.
 *
 * A Codex is keyed by title+type rather than by row id, so re-runs of the same
 * title share one, and a Codex built while adding an entry (before it has been
 * saved) is adopted by that entry once it exists.
 */

/**
 * One thing in a work: a person, a group, a place, an object, an antagonist.
 *
 * The fields are a superset — a character has no `material` and an object has no
 * `personality` — because everything that reads a Codex reads it the same way and
 * a shared shape keeps that simple. Every field past `name` is optional and
 * absent when the research did not support it.
 *
 * Note what is NOT here: no difficulty level, no boss tier, no loot rarity. The
 * Codex records what a work contains; deciding that the Warden makes a good
 * level 4 this week is the enemy forge's job, made at the moment it has the
 * level, the history and the difficulty setting in front of it. Grading it once
 * at research time froze that decision and, worse, biased the research toward
 * things that would make good bosses instead of things that are actually there.
 */
export interface CodexEntity {
  name: string;
  /** Other names, titles, epithets and nicknames this goes by. */
  aliases?: string[];
  description?: string;
  /** What it looks like, kept apart from what it is — image prompts need this alone. */
  appearance?: string;
  /** Which group, house, team or side it belongs to. */
  affiliation?: string;

  // People
  role?: string;
  /** How central this is TO THE WORK: central, major, recurring, minor. */
  prominence?: string;
  abilities?: string;
  /** Temperament, manner, verbal tics — the voice to write it in. */
  personality?: string;
  /** How they connect to the rest of the cast: family, rivals, mentors, debts. */
  relationships?: string;
  status?: string;

  // Antagonists
  /** person, group, institution, creature type, force, circumstance. */
  nature?: string;
  motivation?: string;
  /** How it operates and what it is capable of. */
  methods?: string;
  opposedTo?: string;

  // Objects
  /** What it is made of. */
  material?: string;
  /** What it does, or what it is for. */
  purpose?: string;
  /** What it means in the work and why it matters. */
  significance?: string;
  owner?: string;
  origin?: string;

  // Places
  /** The larger place this sits inside, giving the world a hierarchy. */
  region?: string;
  atmosphere?: string;
  whatHappensThere?: string;

  // Groups
  /** Who they stand against. */
  opposes?: string;
  goal?: string;
  symbol?: string;
  colors?: string;
  members?: string[];

  /**
   * Where this first appears, in the work's own units, and as a rough
   * percentage. Lets everything downstream be gated on how far the user has
   * actually got rather than on the entry as a whole.
   */
  introducedAt?: string;
  introducedPct?: number;
}

/** A piece of in-universe vocabulary. */
export interface CodexTerm {
  term: string;
  meaning: string;
  /** rank, currency, magic or tech, institution, title, law, slang, catchphrase… */
  category?: string;
  introducedAt?: string;
  introducedPct?: number;
}

/**
 * A line the work is actually known by.
 *
 * Not the best line in it — the one that gets repeated. Three kinds share the
 * shape because a library header shows them the same way: a `quote` is said in
 * the work, a `reference` is something it is recognised by that is not a line,
 * and a `joke` is what its audience says about it rather than what it says.
 */
export interface CodexFlavorText {
  text: string;
  kind?: FlavorKind;
  referenceType?: string;
  /**
   * Whether this belongs to the work or to the format.
   *
   * A `medium` line is about the experience of consuming this KIND of thing —
   * the bookmark that has not moved since March, the guide open in the other
   * window — of the particular sort this work puts people through. It names no
   * title and no character, so it is served with no source and reads as one of
   * the app's own house lines rather than a quotation from anything.
   */
  scope?: FlavorScope;
  /** Who says it, or where it appears. Absent when nobody in particular does. */
  attribution?: string;
  /** What makes it recognisable. Shown in the Codex, not in the library header. */
  why?: string;
  /** Subject of a memory, for diversity across the work rather than across wording. */
  topic?: string;
}

export type FlavorKind = "quote" | "reference" | "joke";
export type FlavorScope = "work" | "medium";

/** The ceiling the research is told to respect, enforced rather than trusted. */
export const MAX_FLAVOR_TEXTS = 9;

/**
 * How many of those may be about the format rather than the work.
 *
 * Capped low on purpose. Format lines are the easiest thing here to write and
 * the hardest to write WELL — a model asked for one will always produce
 * something, and a generic one is indistinguishable from filler. Two is enough
 * for a work that genuinely crystallises a habit of its medium, and low enough
 * that a dossier can never become mostly house lines with a title attached.
 */
export const MAX_MEDIUM_FLAVOR_TEXTS = 2;

/** A header line has to fit on a line. Anything longer is a paragraph, not a quote. */
const MAX_FLAVOR_LENGTH = 240;

/** Words that stay lowercase inside a title and so say nothing about its case. */
const MINOR_WORDS = new Set([
  "a", "an", "the", "of", "in", "on", "and", "or", "to", "for", "at", "by", "from", "with", "vs",
]);

/**
 * A label, not a line.
 *
 * The characteristic way this research fails is by handing back the NAME of a
 * thing where a quotation was asked for — "Crimson Chronovium", "The Waiting
 * Room", "The 35 GB DLC". They look like findings and are useless: nobody says
 * them, so they cannot be quoted, and printed under a library title they read as
 * a glossary headword with the quotation marks put on by mistake.
 *
 * The tell is Title Case with nothing to end it. Everything that legitimately
 * survives is excluded first, and each exclusion is a real entry in the starter
 * set: a single word is fine ("Hodor.", "SNIKT"), terminal punctuation means
 * somebody said it ("Just Monika.", "Plus Ultra!"), an arrow or ellipsis is the
 * page itself speaking ("To Be Continued →", "MEANWHILE…"), and full caps is text
 * on a screen ("YOU DIED"). A lowercase word in the middle almost always means a
 * verb, which means a sentence — "Winter is coming" survives without a full stop.
 */
export function isBareLabel(text: string): boolean {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  if (/[.!?…。！？]$/.test(text)) return false;
  if (/[→←↑↓~—-]$/.test(text)) return false;
  if (text === text.toUpperCase()) return false;
  // Punctuation INSIDE the line means somebody is speaking, whatever the case of
  // the words. "Bye, Felicia" is Title Case with no full stop and was being
  // thrown out every boot as a glossary headword; the comma is the tell that it
  // is a person addressing another person. Same for a colon, a dash or a
  // question inside the line.
  if (/[,;:!?—–]/.test(text.slice(0, -1))) return false;

  const significant = words.filter((w) => !MINOR_WORDS.has(w.toLowerCase().replace(/[^\w']/g, "")));
  if (significant.length < 2) return false;
  return significant.every((w) => /^[^a-z]*[A-Z0-9]/.test(w));
}

/**
 * What survives of the research's answer.
 *
 * Every rule here exists because this is the one Codex field shown to the user
 * verbatim, as a real line from something they finished — so a padded list, a
 * quote wrapped in stray punctuation or a paragraph masquerading as a catchphrase
 * is worse than nothing. The research is asked for three to nine, with three a
 * target for effort rather than a quota; this is what makes the ceiling actually
 * mean the ceiling.
 */
/**
 * The prompt's own worked examples, which have been coming back as answers.
 *
 * They are printed in the brief to show the SHAPE of a good line, and one of
 * them turned up verbatim in a real dossier for Dragon Age: The Veilguard — a
 * game whose character creator it says nothing about, in a list where every
 * other entry was marketing copy. An illustration copied into the record is not
 * a memory, it is the prompt talking to itself, so they are refused here as well
 * as forbidden there.
 */
/**
 * OFF BY DEFAULT, and the reason matters.
 *
 * The examples in the brief were taken FROM the curated starter library, because
 * they are the best lines in it — so blacklisting them blacklisted nine real
 * entries, including "Wait for the trade.", "Togashi is on hiatus again." and
 * "The bookmark has not moved since March.", which were being destroyed on every
 * single boot. The guard is only correct against a model's fresh output, where
 * an example arriving back is leakage; against the hand-written library it is
 * deleting the good stuff.
 */
const PROMPT_EXAMPLES = new Set([
  "the character creator took ninety minutes. the helmet covers the face.",
  "two hundred chapters of waiting, and he arrives in a mid-season patch.",
  "uninstalled the texture pack. got thirty-five gigabytes and a blurry hero.",
  "togashi is on hiatus again.",
  "the scanlation group went quiet at chapter 214.",
  "zoro is lost again. he was standing right there.",
  "bought in the sale, installed, never launched.",
  "wait for the trade.",
  "saved before the boss. saved after the boss. saved between the two, just in case.",
  "the bookmark has not moved since march.",
  "a guide is open in the other window. it has been since hour one.",
  "finished the errand in twenty minutes; the calendar charged me for the whole day anyway.",
]);

/**
 * Where a line came from, when the attribution admits it.
 *
 * A quote is words from inside the work. These are the sources that are not:
 * the press tour, the store page, the review. They are the easiest text about
 * any work to find, which is why they kept arriving — one dossier's memories
 * were a blog post, a store description, a creative director at a trade show and
 * a note about the EA App, none of which anybody has ever said to another fan.
 *
 * Matched on the attribution rather than the text, because that is where a model
 * is honest about it: it writes "Official game description" or "Creative
 * director John Epler at Summer Game Fest" quite plainly, having simply filed it
 * under the wrong kind.
 */
const OUTSIDE_THE_WORK = new RegExp(
  [
    "marketing", "press release", "press kit", "announcement", "blog post", "store page",
    "steam page", "official (?:game )?description", "publisher", "promotional", "trailer",
    "interview", "creative director", "game director", "showcase", "summer game fest",
    "developer(?:s)?(?: said| statement| commentary)?", "dev(?:s)? said", "keynote",
    "pre-?release coverage", "review(?:er|s)?", "\\bign\\b", "gamespot", "polygon", "kotaku", "eurogamer",
  ].join("|"),
  "i",
);

export function normalizeFlavorTexts(
  value: any,
  opts: { rejectPromptExamples?: boolean; enforceDiversity?: boolean; existingReferences?: ReadonlySet<string> } = {},
): CodexFlavorText[] {
  if (!Array.isArray(value)) return [];
  const out: CodexFlavorText[] = [];
  const seen = new Set<string>();
  let medium = 0;
  // Only freshly researched memories are re-ranked. Existing curated library
  // entries keep their hand-selected order and aren't silently rewritten.
  const candidates = opts.enforceDiversity
    ? [...value].sort((a: any, b: any) =>
        memoryQuality({ text: String(b?.text || b?.quote || b || ""), ...b }) -
        memoryQuality({ text: String(a?.text || a?.quote || a || ""), ...a }))
    : value;
  for (const row of candidates) {
    const raw = typeof row === "string" ? row : row?.text ?? row?.quote;
    // Models like to hand back a quote already wrapped in the quotation marks the
    // UI is about to add around it.
    const text = String(raw ?? "").trim().replace(/^["'“”„«»]+|["'“”„«»]+$/g, "").trim();
    if (!text || text.length > MAX_FLAVOR_LENGTH) continue;
    if (isBareLabel(text)) {
      // Logged rather than dropped in silence: a run that keeps producing these
      // is the prompt losing its grip, and that is worth being able to see.
      console.warn(`[codex] Dropped a flavor text that is a name, not a line: "${text}"`);
      continue;
    }

    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    if (opts.rejectPromptExamples && PROMPT_EXAMPLES.has(key)) {
      console.warn(`[codex] Dropped a flavor text copied from the prompt's own examples: "${text}"`);
      continue;
    }

    // "inside joke", "running joke" and "joke" are all the same kind.
    const said = String(row?.kind ?? "").toLowerCase();
    const kind: FlavorKind = said.includes("joke") ? "joke" : said.includes("refer") ? "reference" : "quote";

    // Past the cap, a format line is dropped rather than demoted to the work:
    // it names nothing in the work, so filing it under the title would be a lie.
    const isMedium = String(row?.scope ?? "").toLowerCase().startsWith("medium");
    if (isMedium && medium >= MAX_MEDIUM_FLAVOR_TEXTS) continue;
    if (isMedium) medium++;

    const attributionRaw = String(row?.attribution ?? "").trim();
    if (kind === "quote" && OUTSIDE_THE_WORK.test(attributionRaw)) continue;
    // Previously saved libraries predate referenceType. Require it only for
    // new research, and retain it across repeated normalization and merges.
    if (kind === "reference" && opts.enforceDiversity && !acceptsReference(text, row) &&
        !opts.existingReferences?.has(text)) continue;

    seen.add(key);
    const entry: CodexFlavorText = { text, kind, scope: isMedium ? "medium" : "work" };
    if (kind === "reference" && hasReferenceContext(row)) entry.referenceType = row.referenceType;
    const attribution = attributionRaw;
    const why = String(row?.why ?? "").trim();
    // Nobody in particular says a format line, so an attribution on one is the
    // model having ignored the rule rather than information worth keeping.
    if (!isMedium && attribution && !/^(unknown|n\/?a|none)$/i.test(attribution)) entry.attribution = attribution;
    if (why && !/^(unknown|n\/?a|none)$/i.test(why)) entry.why = why;
    const topic = String(row?.topic ?? "").trim();
    if (topic && topic.length <= 80) entry.topic = topic;
    if (opts.enforceDiversity && out.some(existing => memoryTopicsOverlap(existing, entry))) {
      console.warn(`[codex] Dropped overlapping memory topic: "${text}" (${entry.topic || entry.why || "unspecified"})`);
      continue;
    }
    out.push(entry);
    if (out.length >= MAX_FLAVOR_TEXTS) break;
  }
  return out;
}

/** Supplement a reviewed dossier without displacing its existing lines.
 * A search receipt confirms the page was visited. The model-supplied excerpt
 * is a consistency check, not independent verification of the page content.
 */
export function supplementMemories(before: CodexFlavorText[], rows: unknown, receipts: string[], kb?: CodexKnowledge) {
  const next = [...before];
  const canonical = (s:string) => s.replace(/[’‘]/g,"'").replace(/\s+/g," ").trim().toLowerCase();
  const seen = new Set(before.map(m => canonical(m.text)));
  for (const row of Array.isArray(rows) ? rows : []) {
    if (next.length >= MAX_FLAVOR_TEXTS) break;
    if (!["quote","joke"].includes(row?.kind) || typeof row.text !== "string" ||
        typeof row.excerpt !== "string" || !verifiedResearchSource(row.sourceUrl, receipts) ||
        [row.text,row.attribution,row.why,row.topic].some(hasUnwantedScript)) continue;
    const [line] = normalizeFlavorTexts([{...row,scope:"work"}],{rejectPromptExamples:true});
    if (!line || !line.attribution || !canonical(row.excerpt).includes(canonical(line.text)) ||
        seen.has(canonical(line.text)) || next.some(m => memoryTopicsOverlap(m,line))) continue;
    seen.add(canonical(line.text));
    next.push(line);
    if (kb && !kb.entries.some(e => e.area==="flavorTexts" && canonical(e.name)===canonical(line.text))) {
      const {text,...details} = line;
      kb.entries.push({id:"supplement_"+kb.entries.length,area:"flavorTexts",name:text,
        facts:line.why?[line.why]:[],details,relatesTo:[],sourceUrls:[row.sourceUrl],
        sourceStatus:"verified",priority:"important"});
      if (!kb.sources.includes(row.sourceUrl)) kb.sources.push(row.sourceUrl);
    }
  }
  return next;
}

/** What the research actually landed on, so a wrong match can be spotted. */
export interface CodexIdentification {
  title?: string;
  coverage?: "abundant" | "moderate" | "thin";
  year?: number | string;
  /** Which season the research settled on, for series entries. */
  season?: number | string;
  type?: string;
  creator?: string;
  why?: string;
  alternatives?: string[];
  /**
   * Every other name the work goes by — original-language title, romanisation,
   * regional titles, abbreviations, what its wiki files it under. The facet
   * searches are keyed on these, which is how the detailed material gets found.
   */
  alsoKnownAs?: string[];
}

/**
 * How well-supported each part of the dossier is.
 *
 * One global flag used to tar everything with the weakest section: research can
 * be certain about the cast and vague about the soundtrack, and a consumer that
 * only reads the cast should not be told the whole thing is shaky.
 */
export type CodexSectionConfidence = Partial<Record<"identity" | Facet, string>>;

/**
 * How a section was produced: looked up, or written from the model's own memory.
 *
 * Recorded because the two are not equally trustworthy and the difference is
 * invisible in the result. A section the model wrote from recall about an
 * obscure work is exactly where invention creeps in, so it is marked rather than
 * left to look identical to a researched one.
 */
export type CodexSectionSourcing = Partial<Record<Facet, "searched" | "recalled">>;

export interface CodexData {
  identifiedAs?: CodexIdentification;
  /** The spoiler-free hook — what someone would be told before starting. */
  premise?: string;
  overview?: string;
  setting?: string;
  tone?: string;
  themes?: string[];
  /** How it is organised: arcs, routes, seasons, volumes, acts, chapters. */
  structure?: string;
  /** What separates it from the obvious comparisons. Feeds tagging. */
  distinctive?: string;
  /** The tensions that actually drive the work, and what is at stake in each. */
  conflicts?: string[];
  /** The formal systems the world runs on: magic, tech, rank, law, economy. */
  worldRules?: string;
  /** The texture of ordinary life in it. */
  everydayLife?: string;
  /** Who made it and how; notable development or production history. */
  production?: string;
  /** How it landed: reputation, awards, controversy, what it influenced. */
  reception?: string;
  /** Famous setpieces and beats, kept clear of endings. */
  signatureMoments?: string[];
  /** Its sonic identity: score, instrumentation, signature sounds. */
  soundAndMusic?: string;
  /** Who it is for, and what a reader should be warned about. */
  audience?: string;
  contentWarnings?: string[];
  /** Sibling works — sequels, adaptations, entries in the same franchise. */
  relatedWorks?: string[];
  artStyle?: {
    summary?: string;
    medium?: string;
    palette?: string;
    iconography?: string;
    /** How it is lit, and in what weather and time of day it usually sits. */
    lighting?: string;
    /** Line quality, rendering, texture, resolution of detail. */
    linework?: string;
    /** How shots are framed and composed in this work. */
    composition?: string;
    /** The design language of its people and creatures. */
    characterDesign?: string;
    /**
     * Short named craft phrases that brief this look — the medium, technique,
     * era or school. These are what an image model actually keys on: "ligne
     * claire" moves a picture, "atmospheric" does not.
     */
    styleKeywords?: string[];
    /** The wrong default someone unfamiliar would reach for. */
    notLike?: string;
    /**
     * What form the work actually takes.
     *
     * Everything else in this block is read through it: "line quality" means
     * nothing for a live-action drama and "film grain" means nothing for a
     * webcomic, so the labels shown for these fields are chosen from here rather
     * than assuming everything is drawn.
     */
    form?: string;
  };
  characters?: CodexEntity[];
  /** Who and what stands in opposition — people, groups, forces, creature types. */
  antagonists?: CodexEntity[];
  factions?: CodexEntity[];
  locations?: CodexEntity[];
  items?: CodexEntity[];
  terminology?: CodexTerm[];
  /**
   * The three to nine lines this work is known by.
   *
   * Absent on every dossier compiled before this existed, and deliberately not
   * backfilled — the library falls back to its built-in set for those, and they
   * pick these up whenever they are next re-researched.
   */
  flavorTexts?: CodexFlavorText[];
  genres?: string[];
  tags?: string[];
  creators?: string;
  releaseYear?: number | string;
  confidence?: string;
  /** Per-section confidence, so one weak area does not discredit the rest. */
  sectionConfidence?: CodexSectionConfidence;
  /** Which sections were looked up and which were written from recall. */
  sectionSourcing?: CodexSectionSourcing;
  notes?: string;
  sources?: string[];

  /**
   * Fields from dossiers compiled before the Codex became a reference work
   * rather than a template. Still rendered so old entries do not go blank, but
   * nothing asks for them any more.
   */
  /** @deprecated superseded by `antagonists`. */
  enemies?: CodexEntity[];
  /** @deprecated folded into `worldRules`. */
  powerScale?: string;
}

export interface CodexRow {
  id: string;
  userId: string;
  mediaId: string | null;
  titleKey: string;
  title: string;
  mediaType: string;
  status: "generating" | "ready" | "failed";
  error: string | null;
  data: CodexData | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Identity of a Codex: the work it describes, not the row it hangs off.
 *
 * The year is part of that identity. "Avatar: The Last Airbender" is a 2005
 * series and a 2024 series; without the year they would share one dossier and
 * whichever was researched first would win.
 *
 * So is the season. Each season of a series is its own entry in the library, and
 * a dossier for the whole show would describe a cast and a set of antagonists
 * that the season being tracked has not met yet — and spoil the ones it has not
 * reached.
 */
export function codexTitleKey(
  title: string,
  mediaType: string,
  year?: number | null,
  season?: number | null,
): string {
  const base = `${(title || "").trim().toLowerCase().replace(/\s+/g, " ")}::${(mediaType || "").trim().toLowerCase()}`;
  const withYear = year ? `${base}::${year}` : base;
  return season ? `${withYear}::s${season}` : withYear;
}

function hydrate(row: any): CodexRow | null {
  if (!row) return null;
  let data: CodexData | null = null;
  if (row.data) {
    try { data = JSON.parse(row.data); } catch (_) { data = null; }
  }
  // Hide obvious scene summaries in old dossiers without rewriting stored JSON.
  if (Array.isArray(data?.flavorTexts)) {
    data.flavorTexts = data.flavorTexts.filter(m => m?.kind !== "reference" || !isSceneReference(m.text));
  }
  return { ...row, data };
}

const list = (v: any): any[] => (Array.isArray(v) ? v : []);

/** Media rows store arrays as JSON text; the Codex subject wants real arrays. */
function safeList(value: any): string[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Human names for the research sections, used when reporting confidence. */
export const SECTION_LABEL: Record<string, string> = {
  identity: "which work this is",
  cast: "the cast",
  conflict: "conflicts & opposition",
  world: "places, factions & vocabulary",
  things: "notable objects",
  craft: "style, production & themes",
};

/**
 * The work's visual language, on its own.
 *
 * `codexPromptBlock` renders the whole dossier and flattens the eight art-style
 * fields into one pipe-joined line somewhere after the cast, the factions and
 * the terminology. For a reader that is fine. For an art director it is the one
 * section that matters buried among the ones that do not, and the resulting
 * images drifted toward whatever the image model considers default — which for
 * most works is flat cartoon vector art, the exact failure the enemy prompt has
 * always had a line telling it to avoid.
 *
 * So this pulls the visual identity out and lays it out as a style sheet, to be
 * given its own place in the prompt. `styleKeywords` leads because short named
 * craft terms are what an image model actually keys on, and `notLike` is stated
 * as the wrong default to steer off rather than as a general negative.
 */
export function codexArtStyleBlock(codex: CodexRow | null): string {
  const art = codex?.data?.artStyle;
  if (!art) return "";

  const keywords = (art.styleKeywords || []).map((k) => String(k).trim()).filter(Boolean);
  const form = String(art.form || "").toLowerCase();
  const photographic = /live action|photograph/.test(form);
  const rendered = /3d|render/.test(form);

  // The same three fields mean different things depending on what the work is,
  // and labelling them all as drawing was the bug: it invited a live-action
  // series to be described as though somebody had inked it.
  const surfaceLabel = photographic
    ? "Film stock, grain & grade"
    : rendered
      ? "Rendering, materials & post-processing"
      : "Line, texture & rendering";
  const framingLabel = photographic ? "Camera, lens & framing" : "Framing & composition";
  const peopleLabel = photographic
    ? "Casting, costume & make-up look"
    : rendered
      ? "Character models & design language"
      : "How its people and creatures look";

  const rows: [string, string | undefined][] = [
    ["Form", art.form],
    ["Named style", keywords.length ? keywords.join(", ") : undefined],
    ["In one line", art.summary],
    ["Medium & technique", art.medium],
    ["Palette", art.palette],
    ["Light & weather", art.lighting],
    [surfaceLabel, art.linework],
    [framingLabel, art.composition],
    [peopleLabel, art.characterDesign],
    ["Recurring motifs & emblems", art.iconography],
  ];

  const lines = rows
    .filter(([, v]) => v && String(v).trim())
    .map(([label, v]) => `${label}: ${String(v).trim()}`);
  if (!lines.length) return "";

  if (art.notLike && art.notLike.trim()) {
    lines.push(`Commonly pictured wrong as: ${art.notLike.trim()} — this work does not look like that.`);
  }
  if (/^none/.test(form)) {
    lines.push(
      "This work has no rendered form of its own — everything above is the visual register it is ASSOCIATED with, not a style it was drawn in. Treat it as a direction to work in, not a look to reproduce.",
    );
  }
  return [`— HOUSE STYLE OF THIS WORK —`, ...lines].join("\n");
}

/**
 * Renders a Codex as the reference section other prompts read.
 *
 * Laid out as an encyclopedia entry — the work, then its world, its cast, its
 * conflicts, its objects, its style — rather than as a set of lists a generator
 * could pick from. That ordering is doing real work: a consumer that opens with
 * "here is what is true about this thing" writes something new out of it, where
 * one that opens with a graded roster of candidates just picks a row.
 */
export function codexPromptBlock(codex: CodexRow | null): string {
  const d = codex?.data;
  if (!d) return "";

  const identified = d.identifiedAs;
  const heading = identified?.title
    ? `=== CODEX: "${identified.title}"${identified.year ? ` (${identified.year}` : " ("}${identified.type ? `${identified.year ? ", " : ""}${identified.type}` : ""}) ===`
    : `=== CODEX: "${codex!.title}" (${codex!.mediaType}) ===`;
  const lines: string[] = [heading];
  if (identified?.title) {
    lines.push(`This dossier describes that exact work — not a same-named adaptation, remake or original.`);
  }
  lines.push(
    `It is a REFERENCE on the work, not a set of ready-made pieces. Nothing in it has been graded, ranked or reserved for any purpose. Build what you need out of these facts; do not lift an entry wholesale, and do not assume the order things appear in means anything.`,
  );
  // Downstream generators need to know the scope, or an enemy written from a
  // season-1 dossier will reach for a villain the user has not met.
  if (identified?.season) {
    lines.push(
      `SCOPE: season ${identified.season} only. Everything below is that season's own cast, antagonists and vocabulary.`,
      `Do not invent or reference anything from a later season.`,
    );
  }

  const push = (label: string, value?: string) => {
    if (value && value.trim()) lines.push(`${label}: ${value.trim()}`);
  };
  const section = (title: string) => lines.push("", `— ${title} —`);
  const bullets = (label: string, values: any, limit: number) => {
    const rows = list(values).filter(Boolean).slice(0, limit);
    if (rows.length) lines.push(`${label}:`, ...rows.map((v: any) => `  - ${v}`));
  };

  /** Where a thing first appears, rendered only when the research knew. */
  const introOf = (e: any): string => {
    const at = String(e.introducedAt || "").trim();
    const pct = Number(e.introducedPct);
    if (at) return `from ${at}${Number.isFinite(pct) && pct > 0 ? ` (~${Math.round(pct)}%)` : ""}`;
    return Number.isFinite(pct) && pct > 0 ? `from ~${Math.round(pct)}% in` : "";
  };

  // Limits are generous on purpose: the dossier is compiled once and read by
  // everything, and a consumer that only needs part of a list can ignore the
  // rest far more easily than it can invent what was never researched.
  const pushEntities = (label: string, entries: any[], limit = 20) => {
    const rendered = entries
      .filter((e) => e && e.name)
      .slice(0, limit)
      .flatMap((e) => {
        const qualifier = [
          e.role,
          e.prominence,
          e.nature,
          e.affiliation,
          e.region ? `in ${e.region}` : "",
          e.opposedTo ? `against ${e.opposedTo}` : "",
          e.opposes ? `opposes ${e.opposes}` : "",
          introOf(e),
        ].filter(Boolean).join(", ");
        const aka = list(e.aliases).filter(Boolean).slice(0, 4);
        const head = `  - ${e.name}${aka.length ? ` (aka ${aka.join(", ")})` : ""}${qualifier ? ` [${qualifier}]` : ""}${e.description ? `: ${e.description}` : ""}`;

        // The specifics go on their own line so the headline stays scannable.
        const detail = [
          e.appearance ? `looks: ${e.appearance}` : "",
          e.material ? `made of: ${e.material}` : "",
          e.abilities ? `capable of: ${e.abilities}` : "",
          e.methods ? `operates by: ${e.methods}` : "",
          e.motivation ? `wants: ${e.motivation}` : "",
          e.goal ? `wants: ${e.goal}` : "",
          e.purpose ? `used for: ${e.purpose}` : "",
          e.significance ? `matters because: ${e.significance}` : "",
          e.owner ? `belongs to: ${e.owner}` : "",
          e.origin ? `origin: ${e.origin}` : "",
          e.personality ? `manner: ${e.personality}` : "",
          e.relationships ? `connected to: ${e.relationships}` : "",
          e.status ? `status: ${e.status}` : "",
          e.atmosphere ? `feels: ${e.atmosphere}` : "",
          e.whatHappensThere ? `where: ${e.whatHappensThere}` : "",
          e.symbol ? `emblem: ${e.symbol}` : "",
          e.colors ? `colours: ${e.colors}` : "",
          list(e.members).length ? `members: ${list(e.members).slice(0, 6).join(", ")}` : "",
        ].filter(Boolean).join(" | ");

        return detail ? [head, `      ${detail}`] : [head];
      });
    if (rendered.length) lines.push(`${label}:`, ...rendered);
  };

  section("THE WORK");
  push("Premise", d.premise);
  push("Overview", d.overview);
  push("Tone", d.tone);
  push("Structure & pacing", d.structure);
  push("What sets it apart", d.distinctive);
  if (list(d.themes).length) push("Themes", list(d.themes).join(", "));
  bullets("Signature moments", d.signatureMoments, 8);

  section("THE WORLD");
  push("Setting", d.setting);
  // `powerScale` is what the old, template-shaped dossiers called this.
  push("How it works", d.worldRules || d.powerScale);
  push("Everyday life", d.everydayLife);
  pushEntities("Places", list(d.locations), 16);
  pushEntities("Factions & organizations", list(d.factions), 12);
  const terms = list(d.terminology)
    .filter((t) => t && t.term)
    .slice(0, 20)
    .map((t) => {
      const qualifier = [t.category, introOf(t)].filter(Boolean).join(", ");
      return `  - ${t.term}${qualifier ? ` [${qualifier}]` : ""}: ${t.meaning || ""}`;
    });
  if (terms.length) lines.push("In-universe vocabulary:", ...terms);

  section("THE CAST");
  pushEntities("Characters", list(d.characters));

  section("CONFLICT");
  bullets("Central tensions", d.conflicts, 8);
  // Old dossiers stored this as `enemies`, already graded; render it either way.
  pushEntities("Who and what stands in opposition", list(d.antagonists?.length ? d.antagonists : d.enemies));

  section("OBJECTS");
  pushEntities("Notable objects", list(d.items));

  section("STYLE");
  if (d.artStyle) {
    const art = [
      d.artStyle.summary, d.artStyle.medium, d.artStyle.palette,
      d.artStyle.lighting, d.artStyle.linework, d.artStyle.composition,
      d.artStyle.characterDesign, d.artStyle.iconography,
    ].filter(Boolean).join(" | ");
    push("Visual identity", art);
  }
  push("Sound & music", d.soundAndMusic);

  section("PRODUCTION & RECEPTION");
  push("Creators", d.creators);
  if (d.releaseYear) push("Released", String(d.releaseYear));
  push("How it was made", d.production);
  push("How it landed", d.reception);
  if (list(d.relatedWorks).length) push("Related works", list(d.relatedWorks).slice(0, 8).join(" · "));

  section("CLASSIFICATION");
  if (list(d.genres).length) push("Descriptive genres", list(d.genres).join(", "));
  if (list(d.tags).length) push("Descriptive tags", list(d.tags).join(", "));
  push("Audience", d.audience);
  if (list(d.contentWarnings).length) push("Content notes", list(d.contentWarnings).join(", "));
  if (list(identified?.alsoKnownAs).length) {
    push("Also known as", list(identified!.alsoKnownAs).slice(0, 6).join(" · "));
  }
  if (d.confidence && d.confidence !== "high") {
    push("Research confidence", `${d.confidence}${d.notes ? ` — ${d.notes}` : ""}`);
    // Naming the weak sections stops one shaky lookup discrediting the rest: a
    // dossier can be certain about the cast and vague about the soundtrack.
    const weak = Object.entries(d.sectionConfidence || {})
      .filter(([, grade]) => grade && grade !== "high")
      .map(([sec, grade]) => `${SECTION_LABEL[sec] || sec} (${grade})`);
    if (weak.length) push("Less certain about", weak.join(", "));
  }

  lines.push("=== END CODEX ===");
  return lines.join("\n");
}

/**
 * Loose family a free-text format name belongs to, for checking the research
 * against what the entry says it is.
 */
function typeFamily(value: string): string | null {
  const v = (value || "").toLowerCase();
  if (/visual novel|renpy|ren'py/.test(v)) return "visualnovel";
  if (/manga|manhwa|manhua/.test(v)) return "manga";
  if (/comic|graphic novel/.test(v)) return "comic";
  if (/audiobook|audio drama|podcast/.test(v)) return "audiobook";
  if (/series|show|tv|television|streaming|anime series|season|reality|documentary|docuseries|sport|racing|championship|league/.test(v)) return "series";
  if (/film|movie|feature/.test(v)) return "movie";
  if (/game|videogame/.test(v)) return "game";
  if (/book|novel|light novel|memoir|non-fiction/.test(v)) return "book";
  return null;
}

/**
 * How to name the wanted format when telling the model it got the wrong one.
 * The bare media type would send it hunting for the wrong thing on a retry:
 * "find the Audiobook of that name" is unhelpful when the entry is a podcast.
 */
const RETRY_LABEL: Record<string, string> = {
  Audiobook: "audiobook or podcast",
  Series: "episodic series",
  "Visual Novel": "visual novel",
};

/** Said once at the end, where the label alone would not be enough of a steer. */
const RETRY_HINT: Record<string, string> = {
  Series: " It may be fiction, a reality or competition show, a documentary series, or a sporting competition.",
  Audiobook: " If it is a podcast, describe the show itself rather than looking for a book.",
};

const OUR_FAMILY: Record<string, string> = {
  Game: "game",
  "Visual Novel": "visualnovel",
  Book: "book",
  Audiobook: "audiobook",
  Manga: "manga",
  Comic: "comic",
  Series: "series",
  Movie: "movie",
};

/**
 * Checks the work the model says it researched against what the entry claims.
 * Returns a correction to feed back into a second attempt, or null when it lines
 * up. This is the guard that catches "asked for the 2026 film, got the 2010 one".
 */
export function identificationProblem(identified: CodexIdentity, subject: CodexSubject): string | null {
  const wantYear = subjectYear(subject);
  const gotYear = Number(identified?.year || 0);

  if (wantYear && gotYear && Math.abs(gotYear - wantYear) > 1) {
    return `You named "${identified.title || subject.title}" from ${gotYear}, but the entry is the ${wantYear} ${subject.mediaType}. Those are different works.`;
  }

  const wantSeason = subjectSeason(subject);
  const gotSeason = Number(identified?.season || 0);
  if (wantSeason && gotSeason && gotSeason !== wantSeason) {
    return `You named season ${gotSeason}, but the entry is season ${wantSeason}. Identify season ${wantSeason}.`;
  }

  const wantFamily = OUR_FAMILY[subject.mediaType];
  const gotFamily = typeFamily(String(identified?.type || ""));
  // Only complain when the model named a format we recognise and it is a
  // different one — an unrecognised label is not evidence of anything.
  if (wantFamily && gotFamily && gotFamily !== wantFamily) {
    // A book and its audiobook are the same work; so is a game and its VN.
    const sameWork = [
      ["book", "audiobook"],
      ["game", "visualnovel"],
    ].some(([a, b]) => (wantFamily === a && gotFamily === b) || (wantFamily === b && gotFamily === a));
    if (!sameWork) {
      const wanted = RETRY_LABEL[subject.mediaType] || subject.mediaType.toLowerCase();
      const article = /^[aeiou]/i.test(wanted) ? "an" : "a";
      return `You named a ${identified.type}, but the entry is ${article} ${wanted}. Find the ${wanted}${wantYear ? ` from ${wantYear}` : ""} of that name.${RETRY_HINT[subject.mediaType] || ""}`;
    }
  }

  return null;
}

export type DepthGap = { key: string; have: number; want: number };

/**
 * Which of the dossier's lists came back under their floor, and by how much.
 *
 * Reporting only. This used to decide which subject areas to go and research
 * again, and that second round is gone: it cost extra calls, a second search
 * depth, and a window between a successful research pass and the dossier being
 * saved in which a network blip could lose all of it. A short list is now taken
 * as what the sources supported and logged so it is visible.
 */
export function depthGaps(data: CodexData): DepthGap[] {
  return Object.keys(FACET_FLOORS)
    .map((key) => {
      const rows = Array.isArray((data as any)?.[key]) ? (data as any)[key] : [];
      const have = rows.filter((e: any) => e && (e.name || e.term)).length;
      return { key, have, want: FACET_FLOORS[key] || 0 };
    })
    .filter((g) => g.have < g.want);
}

/**
 * A field the research filled in with a way of saying it found nothing.
 *
 * Measured across eight real dossiers: fifty-four of them. `symbol: "Not
 * specified in the sources"`, `colors: "Not specified in the sources"`,
 * `motivation: "None — it is a standard, not a will"`. Every one of those is
 * rendered into the prompt block that enemies, loot and artwork are written
 * from, so an image generator is being told the faction's emblem is the phrase
 * "Not specified in the sources".
 *
 * An empty field already means "not found" and reads as nothing at all, which is
 * exactly right. This is deliberately narrow: "No special combat skills; her
 * power in the story is domestic and emotional" is a real answer that happens to
 * begin with "No", and it must survive.
 */
const PLACEHOLDER = [
  /^(none|n\/?a|unknown|unspecified|not applicable|nil|null|tbd|-{1,2}|—|\.)\s*[.!—–-]*$/i,
  /^not (specified|stated|mentioned|established|given|known|available|applicable|documented|described)\b/i,
  /^no (information|details?|data|sources?|record)\b/i,
  // "None — it is a standard, not a will", "None (self-funded)", "None (retired
  // criminal; forced to work for the FIB)". A qualifier after the word does not
  // stop it being an admission that the field is empty. "None of the crew trust
  // him" survives, because "of" is not a bracket or a dash.
  /^none\s*[—–\-({\[]/i,
];

function isPlaceholder(value: string): boolean {
  const v = value.trim();
  return !!v && PLACEHOLDER.some((p) => p.test(v));
}

/**
 * Strips those out, wherever they are, before the dossier is stored.
 *
 * Recursive because they turn up at every depth — on a character, inside
 * `artStyle`, in a bare string field like `soundAndMusic`. Arrays lose the
 * entries entirely; object fields become absent, which is what every consumer
 * already handles.
 */
export function stripPlaceholders<T>(value: T): T {
  if (typeof value === "string") return (isPlaceholder(value) ? "" : value) as any;
  if (Array.isArray(value)) {
    return value
      .map((v) => stripPlaceholders(v))
      .filter((v) => !(typeof v === "string" && v === "") && v !== null && v !== undefined) as any;
  }
  if (value && typeof value === "object") {
    const out: any = {};
    for (const [k, v] of Object.entries(value as any)) {
      const cleaned = stripPlaceholders(v);
      if (typeof cleaned === "string" && cleaned === "") continue;
      out[k] = cleaned;
    }
    return out;
  }
  return value;
}

/** Every list field a dossier carries, and what names its entries. */
const LIST_FIELDS: { key: string; nameField: "name" | "term" | "text" }[] = [
  { key: "characters", nameField: "name" },
  { key: "antagonists", nameField: "name" },
  { key: "locations", nameField: "name" },
  { key: "factions", nameField: "name" },
  { key: "items", nameField: "name" },
  { key: "terminology", nameField: "term" },
  { key: "flavorTexts", nameField: "text" },
];

/**
 * A short inventory of what a dossier already contains, for an expansion pass.
 *
 * Names only. The stored dossier is thirty kilobytes and handing it back would
 * double the prompt to tell the model things it is not being asked about — what
 * it needs is the list of entries NOT to spend the pass rediscovering. Prose
 * sections are reported as present or absent rather than quoted, for the same
 * reason.
 */
export function summariseForExpansion(data: CodexData): string {
  const lines: string[] = ["ALREADY ON FILE — do not return these again:"];

  for (const { key, nameField } of LIST_FIELDS) {
    const rows = list((data as any)[key]).filter(Boolean);
    const names = rows.map((r: any) => String(r?.[nameField] ?? "").trim()).filter(Boolean);
    if (names.length) lines.push(`  ${key} (${names.length}): ${names.join(" · ")}`);
    else lines.push(`  ${key}: none yet — this one is wide open`);
  }

  const prose = ["premise", "overview", "setting", "tone", "structure", "distinctive",
    "soundAndMusic", "audience", "production", "reception", "worldRules", "everydayLife"];
  const written = prose.filter((k) => String((data as any)[k] || "").trim());
  if (written.length) lines.push(`  written prose sections (keep as they are): ${written.join(", ")}`);
  if ((data as any).artStyle?.form) lines.push(`  the visual identity is already recorded`);

  return lines.join("\n");
}

/**
 * Folds an expansion into the dossier it expanded, without losing anything.
 *
 * Strictly additive, because that is what the button promises. Entries are
 * matched on their name case-insensitively and the existing one always wins —
 * an expansion that describes Vaas differently is not a correction, it is a
 * second opinion, and the user asked to add to this dossier rather than to
 * re-roll it. Prose that is already written stays written; an empty field is
 * fair game. Sources are unioned.
 */
export function mergeDossiers(existing: CodexData, addition: CodexData): CodexData {
  const merged: any = { ...existing };

  for (const { key, nameField } of LIST_FIELDS) {
    const before = list((existing as any)[key]).filter(Boolean);
    const incoming = list((addition as any)[key]).filter(Boolean);
    if (!incoming.length) continue;

    const seen = new Set(before.map((r: any) => String(r?.[nameField] ?? "").trim().toLowerCase()).filter(Boolean));
    const added = incoming.filter((r: any) => {
      const name = String(r?.[nameField] ?? "").trim().toLowerCase();
      if (!name || seen.has(name)) return false;
      seen.add(name);
      return true;
    });
    merged[key] = [...before, ...added];
  }

  // Anything scalar: only fills a gap, never overwrites an answer.
  for (const [k, v] of Object.entries(addition as any)) {
    if (LIST_FIELDS.some((f) => f.key === k)) continue;
    if (k === "sources" || k === "sectionConfidence" || k === "identifiedAs") continue;
    if (v === null || v === undefined || v === "") continue;
    const current = (merged as any)[k];
    if (current === null || current === undefined || current === "" ||
        (Array.isArray(current) && current.length === 0)) {
      merged[k] = v;
    } else if (k === "artStyle" && current && typeof current === "object" && typeof v === "object") {
      merged[k] = { ...(v as any), ...current };
    }
  }

  const sources = new Set([...list(existing.sources), ...list(addition.sources)].map(String).filter(Boolean));
  merged.sources = [...sources];

  // The memories cap is a hard limit on what gets shown, so it is re-applied to
  // the union rather than to either half.
  if (merged.flavorTexts) merged.flavorTexts = normalizeFlavorTexts(merged.flavorTexts);
  return merged as CodexData;
}

/**
 * What makes a parsed reply an actual dossier rather than merely valid JSON.
 *
 * `parseJsonLoose` scans for balanced brackets so it can recover an answer a
 * model wrapped in prose, and that leniency has a failure mode: given a broken
 * or empty document, the thing it recovers is whatever small balanced fragment
 * happens to parse. A literal `{}` satisfies every structural check and contains
 * nothing whatsoever — which is exactly what three real runs produced after
 * twenty thousand output tokens apiece.
 *
 * So the shape is checked, not just the type. A real dossier has at least one of
 * the things a dossier is made of.
 */
const DOSSIER_KEYS = [
  "identifiedAs", "premise", "overview", "characters", "conflicts",
  "antagonists", "locations", "factions", "terminology", "items", "artStyle", "flavorTexts",
];

/**
 * How the dossier pass searches.
 *
 * Deep retrieval runs its own iterative queries instead of one, and that is what
 * makes a single call viable: it returns the breadth six separate standard
 * searches were being spent to approximate, without six chances to fail.
 *
 * This is used for EVERY title, famous or obscure. There used to be a pass that
 * asked the model how much it already knew and skipped the search where it felt
 * confident; it saved a fraction of a cent and bought sections written from
 * memory, which is how a game every model claims to know ended up with a hostage
 * described as a helicopter pilot.
 *
 * WHICH backend is a setting, because the crawlers genuinely differ in what they
 * surface and which is best here is an empirical question. Every option is a
 * deep one — see SEARCH_PROVIDERS — and an unset setting means Linkup deep,
 * which is what every Codex built before the setting existed used.
 */
function dossierSearch(config: AiConfig) {
  const chosen = searchProviderById(config.searchProvider);
  return { provider: chosen.provider, depth: chosen.depth };
}

/**
 * How little search context counts as "nothing came back."
 *
 * Every dossier that visibly worked injected tens of thousands of tokens —
 * 29,787 on the thinnest of them. The Grand Tour's 2026 season injected exactly
 * ZERO on two consecutive attempts: `promptTokens` came back lower than this
 * app's own prompt is estimated at, twice, on `exa-deep-reasoning` specifically.
 * That mode is documented as reasoning between its own searches rather than
 * injecting retrieved pages the ordinary way, so it is plausible some of that
 * work happened inside the 27,000 and 13,000 reasoning tokens those two calls
 * spent — this is read from the numbers, not confirmed against the provider,
 * and stated that way rather than as certainty. Whatever the mechanism, zero
 * visible context is zero visible context, and worth reacting to either way.
 */
const NO_RETRIEVAL_THRESHOLD = 500;

/** Codex storage plus the on-demand generation the AI features call into. */
export function createCodexService({ db, onFlavorTexts, notify }: {
  db: Db;
  /**
   * Where a dossier's researched lines go so the library can serve them.
   *
   * A callback rather than an import, so this service stays unaware of the
   * flavor library entirely — it researches, and something else decides what to
   * do with the result. It fires only once a real media row exists, which is why
   * adoption calls it too: a Codex compiled from the Add Media form has no entry
   * to hang lines off yet.
   */
  onFlavorTexts?: (userId: string, mediaId: string, mediaType: string, title: string, texts: CodexFlavorText[]) => void;
  /**
   * Records a persistent notification for a Codex that could not be compiled.
   *
   * There is no automatic retry any more — a bad reply is a failure, not
   * something to fix by spending a second deep-search fee. A toast would have
   * been enough for someone watching the button they just clicked, but a
   * Codex is just as often compiled in the background (autotag's queue, a
   * world boss spawn) with nobody looking, so the failure needs to survive
   * until someone checks the bell — which is what this is for.
   */
  notify?: (userId: string, n: { type: "codex_failed"; title: string; body?: string; mediaId?: string; link?: string; dedupeKey: string }) => boolean;
}) {
  function publishFlavorTexts(userId: string, row: any) {
    if (!onFlavorTexts || !row?.mediaId || !row?.data) return;
    try {
      const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
      const texts = normalizeFlavorTexts(data?.flavorTexts);
      if (!texts.length) return;
      const media: any = db.prepare("SELECT title, mediaType FROM media WHERE id = ? AND userId = ?").get(row.mediaId, userId);
      if (!media) return;
      onFlavorTexts(userId, row.mediaId, media.mediaType, media.title, texts);
    } catch (e) {
      console.error("[codex] Could not publish flavor texts", e);
    }
  }
  // De-dupes concurrent generation of the same Codex: the Monday boss spawn and a
  // user hitting "Auto Tag" can land on the same title at the same moment.
  const inFlight = new Map<string, Promise<CodexRow | null>>();

  function getCodexRow(userId: string, opts: { mediaId?: string | null; title?: string; mediaType?: string; year?: number | null; season?: number | null }): CodexRow | null {
    if (opts.mediaId) {
      // Newest first, and explicitly so. Without an ORDER BY this returned
      // whichever row SQLite reached first, which is the oldest — so an entry
      // that had somehow acquired two Codexes would show the stale one forever
      // while the fresh one sat unread beside it. `generate` now keeps a single
      // row per entry, and this is the belt to that pair of braces.
      const byMedia = db
        .prepare("SELECT * FROM media_codex WHERE userId = ? AND mediaId = ? ORDER BY updatedAt DESC LIMIT 1")
        .get(userId, opts.mediaId);
      if (byMedia) return hydrate(byMedia);
    }
    if (opts.title && opts.mediaType) {
      const key = codexTitleKey(opts.title, opts.mediaType, opts.year, opts.season);
      const byTitle: any = db.prepare("SELECT * FROM media_codex WHERE userId = ? AND titleKey = ?").get(userId, key);
      if (byTitle) {
        // A Codex built before the entry was saved (or for a sibling re-run) gets
        // adopted by the first real media row that asks for it.
        if (opts.mediaId && !byTitle.mediaId) {
          db.prepare("UPDATE media_codex SET mediaId = ?, updatedAt = ? WHERE id = ?")
            .run(opts.mediaId, new Date().toISOString(), byTitle.id);
          byTitle.mediaId = opts.mediaId;
          // Its lines had nowhere to go until this moment.
          publishFlavorTexts(userId, byTitle);
        }
        return hydrate(byTitle);
      }
    }
    return null;
  }

  /** Resolves the media row a Codex request refers to, if it is a saved entry. */
  function resolveMedia(userId: string, mediaId?: string | null): any | null {
    if (!mediaId) return null;
    return db.prepare("SELECT * FROM media WHERE id = ? AND userId = ?").get(mediaId, userId) || null;
  }

  async function generate(
    userId: string,
    subject: CodexSubject & { mediaId?: string | null },
    /** Expand the dossier already on file instead of replacing it. */
    expand = false,
  ): Promise<CodexRow | null> {
    const aiConfig = getAiConfig(db, userId);
    if (!aiConfig) return null;

    const year = subjectYear(subject);
    const key = codexTitleKey(subject.title, subject.mediaType, year, subjectSeason(subject));
    const now = new Date().toISOString();

    /**
     * ONE CODEX PER ENTRY. The row an entry already has is the row it keeps.
     *
     * This used to key only on the title, and the title key carries the year:
     * `nukitashi::visual novel` before a year is known, `nukitashi::visual
     * novel::2019` after. So an entry whose year arrived later — a metadata
     * refresh, an edit — regenerated into a SECOND row, while the reader, which
     * looks up by `mediaId`, kept returning the first one. The result was a
     * Codex that visibly regenerated, was saved, was reported saved, and then
     * reverted to the old one the moment the card was reopened. Both rows were
     * real, both carried the same `mediaId`, and the writer and the reader were
     * simply not talking about the same one.
     *
     * So if this entry already has a Codex, that row is updated in place and its
     * title key is brought up to date. Any other row holding the key we are
     * moving onto, or any other row attached to this entry, is a duplicate of
     * the same work and goes.
     */
    let id: string | undefined;

    if (subject.mediaId) {
      const mine: any = db
        .prepare("SELECT id FROM media_codex WHERE userId = ? AND mediaId = ? ORDER BY updatedAt DESC LIMIT 1")
        .get(userId, subject.mediaId);
      if (mine) {
        db.prepare("DELETE FROM media_codex WHERE userId = ? AND id != ? AND (titleKey = ? OR mediaId = ?)")
          .run(userId, mine.id, key, subject.mediaId);
        db.prepare(
          `UPDATE media_codex
              SET titleKey = ?, title = ?, mediaType = ?, status = 'generating', error = NULL, updatedAt = ?
            WHERE id = ?`,
        ).run(key, subject.title, subject.mediaType, now, mine.id);
        id = mine.id;
      }
    }

    if (!id) {
      // No entry yet, or no Codex for it. Upsert on the title key, so two
      // requests that slip past the in-flight guard (a forced re-research racing
      // an implicit one) share a row instead of colliding on the unique index.
      db.prepare(
        `INSERT INTO media_codex (id, userId, mediaId, titleKey, title, mediaType, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, 'generating', ?, ?)
         ON CONFLICT(userId, titleKey) DO UPDATE SET
           status = 'generating',
           error = NULL,
           mediaId = COALESCE(media_codex.mediaId, excluded.mediaId),
           updatedAt = excluded.updatedAt`,
      ).run(uuidv4(), userId, subject.mediaId || null, key, subject.title, subject.mediaType, now, now);

      id = (db.prepare("SELECT id FROM media_codex WHERE userId = ? AND titleKey = ?").get(userId, key) as any).id;
    }

    try {
      /**
       * One PRIMARY call. An optional focused CLIProxy follow-up is handled below.
       *
       * What used to be here: an identify call, six facets each researched and
       * then separately structured, a self-assessment deciding which of them
       * could skip their search, and a gap-fill round afterwards. Fifteen calls,
       * three different search depths, and at any believable per-call success
       * rate a run that touches all of them fails about half the time. It did —
       * dossiers arriving with whole sections missing were routine.
       *
       * Collapsing it was tested before it was built: the same prompt, run once
       * by hand with deep retrieval against a game released that morning, came
       * back complete and accurate for $0.076 — against $0.0716 for the
       * fifteen-call version that kept losing sections. Deep retrieval runs its
       * own iterative queries, which is the thing the six separate searches were
       * being spent to imitate.
       *
       * A first cut of this kept a top-up round for the enumerable lists and a
       * shallower retry on timeout. Both are gone. They reintroduced exactly
       * what this replaced — extra calls, a second search depth, and a window
       * between a successful research pass and the dossier being saved in which
       * a network blip could still lose all of it. A slightly shorter list is
       * worth far more than another chance to fail.
       *
       * So: no second pass, no fallback depth, nothing between the answer and
       * the write. If this call fails, nothing is written and the previous
       * dossier (if any) is kept untouched.
       */
      /**
       * The dossier being expanded, read before anything is overwritten.
       *
       * Only meaningful when there is one: expanding an entry with no Codex is
       * simply generating it, which is what the button falls back to.
       */
      const priorRow: any = db.prepare("SELECT data FROM media_codex WHERE id = ?").get(id);
      let prior: CodexData | null = null;
      if (expand && priorRow?.data && priorRow.data !== "null") {
        try { prior = JSON.parse(priorRow.data); } catch { prior = null; }
      }
      const alreadyKnown = prior ? summariseForExpansion(prior) : null;

      const season = subjectSeason(subject);
      console.log(
        `[codex] ${alreadyKnown ? "Expanding" : "Compiling"} the Codex for "${subject.title}"` +
        `${season ? ` season ${season}` : ""} (${subject.mediaType})` +
        (aiConfig.backend === "cliProxy"
          ? ` — native Codex web search via CLIProxyAPI.`
          : ` — one NanoGPT deep-search pass, typically three to six minutes.`),
      );

      /**
       * The primary dossier research is one complete, bounded call. We do not
       * retry a failed primary call or silently fall back to a paid provider.
       * After a VALID primary result, CLIProxyAPI may run at most one focused
       * second native search to address an objectively thin subsection.
       * That optional search cannot erase the valid primary dossier.
       * NanoGPT retains the metered single-call path.
       */
      const useCliResearch = aiConfig.backend === "cliProxy";
      const useV2 = useCliResearch && aiConfig.cliProxyCodexPipeline === "v2";
      const useV3 = useCliResearch && aiConfig.cliProxyCodexPipeline === "v3";
      let v3Result: CodexV3Result | null = null;
      const primaryProvider = searchProviderById(aiConfig.searchProvider);
      let cliResearchResult: CliProxyResearchResult | null = null;
      let lastUsage: { injectedTokens?: number } | null = null;
      /**
       * `knownOverride` lets the same request builder serve a later, different
       * purpose: the automatic gap-fill pass below reuses this closure with a
       * fresh inventory of what THIS run found, rather than the `alreadyKnown`
       * a manual Expand started from.
       */
      const askForDossier = (search: { provider: string; depth: string }, knownOverride?: string | null) =>
        nanoGenerateText(aiConfig, buildDossierPrompt(subject, null, knownOverride !== undefined ? knownOverride : alreadyKnown), {
        temperature: 0.2,
        tier: "analytical",
        webSearch: true,
        search,
        json: true,
        scope: "codex",
        userId,
        onUsage: (u) => { lastUsage = u; },
        /**
         * Room to actually finish, with a lot to spare.
         *
         * Nothing was sent here originally, so the provider chose, and its choice
         * for this model was 15,000 tokens — a dossier stopped mid-array with a
         * 200 and no error. On a thinking model that budget is shared with the
         * model's own reasoning, so the visible answer got whatever was left.
         *
         * This is a ceiling, not a target, and an unused ceiling is billed
         * nothing at all — so the only thing a low number can do is truncate a
         * dossier that had more to say. Long dossiers are wanted here, so the
         * ceiling is set well clear of any of them rather than close to the
         * largest seen so far.
         *
         * It cannot be raised alone. At the ~100 tokens/second these runs
         * actually produce, this much output is around sixteen minutes of
         * generation, so the timeout below has to clear it or a truncation
         * failure is simply traded for a timeout.
         */
        maxTokens: 96_000,
        /**
         * Streamed so the connection is never silent.
         *
         * Nothing shows the stream to anyone. It is here because a non-streamed
         * request sends no bytes while the model works, and something between
         * this server and the model closes a silent connection at 340 seconds —
         * measured three times to the millisecond, against a successful run of
         * 319. This is the longest request the app makes and the only one
         * anywhere near that wall.
         */
        stream: true,
        // A deep search runs several queries before the model writes a word, and
        // then it writes the whole dossier. Twenty-five minutes is generous on
        // purpose and sized to the ceiling above: 96,000 tokens at the ~100
        // tokens/second these runs produce is about sixteen minutes of writing,
        // plus a deep search in front of it. This call IS the Codex, so letting
        // it finish slowly beats losing all of it to the clock — and nothing is
        // written unless it succeeds, so a long wait costs only the wait.
        timeoutMs: 1_500_000,
      });

      /**
       * What a usable answer looks like, and why it is checked twice.
       *
       * A reply that parses is not the same as a reply that is a dossier: the
       * lenient parser recovers a balanced fragment from a broken document, and
       * `{}` satisfies every structural check while containing nothing at all.
       */
      const asDossier = (text: string): any | null => {
        let doc: any = null;
        try { doc = parseJsonLoose<any>(text); } catch { return null; }
        if (!doc || typeof doc !== "object") return null;
        return DOSSIER_KEYS.some((k) => doc[k] != null) ? doc : null;
      };

      const finalSearchUsed = { provider: primaryProvider.provider, depth: primaryProvider.depth };
      let raw: string;
      if (useV3) {
        v3Result = await buildCodexV3({db, codexId:id, userId, config:aiConfig, subject, alreadyKnown});
        raw = JSON.stringify(v3Result.data);
        console.log(`[codex-v3] "${subject.title}" assembled from ${v3Result.researchedCount} detailed knowledge records.`);
      } else if (useV2) {
        const staged = await compileCodexV2({
          db, codexId: id, userId, config: aiConfig, subject, alreadyKnown,
        });
        raw = JSON.stringify(staged.data);
        console.log(`[codex-v2] "${subject.title}" compiled from ${staged.verifiedCount} independently reviewed claims and ${staged.sources.length} sources.`);
      } else if (useCliResearch) {
        const model = aiConfig.cliProxyCodexModel || aiConfig.model;
        const prompt = buildDossierPrompt(subject, null, alreadyKnown);
        const callId = nextCallId();
        const startedAt = Date.now();
        const shape = {
          callId, model, scope: "codex", tier: "analytical" as const,
          webSearch: true, searchProvider: "codex-native", searchDepth: "native",
          stream: true, json: true, attempt: 1, promptChars: prompt.length, userId,
        };
        recordAiCallStart(shape);
        recordPayload(callId, "codex", { prompt });
        try {
          const result = await cliProxyResearch({
            apiKey: aiConfig.apiKey, baseUrl: aiConfig.baseUrl, model,
          }, prompt);
          // Do not silently accept a memory-only response as researched material.
          if (!result.searched || !result.sources.length) {
            throw new Error(
              "CLIProxyAPI did not return a completed native web search with verifiable URLs. " +
              "Codex was not saved; check the model's Responses/web_search support.",
            );
          }
          cliResearchResult = result;
          raw = result.text;
          recordPayload(callId, "codex", { reply: raw });
          console.log(`[codex] CLIProxyAPI verified ${result.sources.length} native web sources for "${subject.title}".`);
          recordAiCall({
            ...shape, durationMs: Date.now() - startedAt, httpStatus: 200,
            promptTokens: result.promptTokens, completionTokens: result.completionTokens,
            injectedTokens: undefined, finishReason: "stop",
          });
        } catch (e: any) {
          recordAiCall({ ...shape, durationMs: Date.now() - startedAt, error: String(e?.message || e) });
          throw e;
        }
      } else {
        raw = await askForDossier(finalSearchUsed);
      }
      const parsed = asDossier(raw);
      // NanoGPT's "injectedTokens" measures retrieval; Responses has actual
      // web_search_call and source receipts instead, never use promptTokens as a proxy.
      const noRetrievalOnFinalAttempt = useCliResearch
        ? !useV2 && !useV3 && !cliResearchResult?.searched
        : !!lastUsage && (lastUsage.injectedTokens ?? 0) < NO_RETRIEVAL_THRESHOLD;

      if (!parsed) {
        // Logged in full because the reply itself is the only evidence of why.
        console.error(
          `[codex] "${subject.title}" came back unusable (${raw.length} chars, keys: ` +
          `${(() => { try { return Object.keys(parseJsonLoose<any>(raw)).join(", ") || "(none)"; } catch { return "unparseable"; } })()}).`,
        );
        throw new Error("The research did not come back as a usable dossier.");
      }

      /**
       * Cleaned before anything reads it. See `stripPlaceholders`: the research
       * writes "Not specified in the sources" into fields it could not fill, and
       * those strings end up in the prompt block every other feature is built
       * from.
       */
      let data: CodexData = stripPlaceholders({ ...parsed });

      /**
       * An expansion adds; it never replaces.
       *
       * The merge is what makes the button safe to press repeatedly: a pass that
       * comes back thinner than the dossier it was expanding cannot shrink it,
       * and a pass that renames something cannot rewrite what is already there.
       */
      if (prior) {
        const before = LIST_FIELDS.reduce((n, f) => n + list((prior as any)[f.key]).length, 0);
        data = mergeDossiers(prior, data);
        const after = LIST_FIELDS.reduce((n, f) => n + list((data as any)[f.key]).length, 0);
        console.log(`[codex] Expansion added ${after - before} entr${after - before === 1 ? "y" : "ies"} to "${subject.title}" (${before} -> ${after}).`);
      }

      const existingReferences = new Set((prior?.flavorTexts || [])
        .filter(memory => memory.kind === "reference").map(memory => memory.text));

      // Quality gates happen after the main dossier (and any manual expansion)
      // but before it is persisted. Only CLIProxyAPI can afford the bounded
      // extra native search; NanoGPT's metered deep-search behavior stays intact.
      data.flavorTexts = normalizeFlavorTexts(data.flavorTexts, {
        rejectPromptExamples: true, enforceDiversity: true, existingReferences,
      });
      const focus = useCliResearch ? chooseCodexFollowUp({
        mediaType: subject.mediaType,
        coverage: String(parsed?.identifiedAs?.coverage || prior?.identifiedAs?.coverage || ""),
        characters: data.characters,
        signatureMoments: data.signatureMoments,
        flavorTexts: data.flavorTexts,
      }) : null;
      if (focus && (focus === "memories" || cliResearchResult)) {
        const model = aiConfig.cliProxyCodexModel || aiConfig.model;
        const known = focus === "memories"
          ? JSON.stringify(data.flavorTexts.map(m => m.text)) : summariseForExpansion(data);
        const prompt = buildCodexFollowUpPrompt(subject, focus, known);
        const callId = nextCallId();
        const startedAt = Date.now();
        const shape = {
          callId, model, scope: "codex" as const, tier: "analytical" as const,
          webSearch: true, searchProvider: "codex-native", searchDepth: "focused",
          stream: true, json: true, attempt: 2, promptChars: prompt.length, userId,
        };
        recordAiCallStart(shape);
        recordPayload(callId, "codex", { prompt });
        try {
          const extra = await cliProxyResearch({
            apiKey: aiConfig.apiKey, baseUrl: aiConfig.baseUrl, model,
          }, prompt, 600_000);
          if (!extra.searched || !extra.sources.length) {
            throw new Error("Focused Codex search completed without native web-source receipts.");
          }
          const result: any = parseJsonLoose<any>(extra.text);
          if (!result || typeof result !== "object") throw new Error("Focused Codex reply was not valid JSON.");
          let accepted = 0;
          if (focus === "memories") {
            const before = data.flavorTexts || [];
            const next = supplementMemories(before,result.flavorTexts,extra.sources,v3Result?.knowledge);
            accepted = Math.max(0, next.length - before.length);
            data.flavorTexts = next;
          } else {
            const candidate = String(result.structure || "").trim();
            if (isGenericStructure(data.structure) && !isGenericStructure(candidate) &&
                candidate.length >= 55 &&
                verifiedResearchSource(result.structureSourceUrl, extra.sources)) {
              data.structure = candidate;
              accepted++;
            }
            const newScenes = (Array.isArray(result.signatureMoments) ? result.signatureMoments : []);
            const known = [...(data.signatureMoments || [])];
            for (const row of newScenes) {
              const scene = String(row?.text || "").trim();
              if (verifiedResearchSource(row?.sourceUrl, extra.sources) && distinctScene(scene, known)) {
                known.push(scene);
                accepted++;
              }
            }
            data.signatureMoments = known;
            const distinctive = String(result.distinctive || "").trim();
            if (String(data.distinctive || "").length < 90 && distinctive.length > 90 &&
                verifiedResearchSource(result.distinctiveSourceUrl, extra.sources)) {
              data.distinctive = distinctive;
              accepted++;
            }
          }
          if (cliResearchResult) {
            cliResearchResult.sources = [...new Set([...cliResearchResult.sources, ...extra.sources])];
          } else if (accepted) {
            parsed.sources = [...new Set([...(Array.isArray(parsed.sources) ? parsed.sources : []), ...extra.sources])];
          }
          recordPayload(callId, "codex", { reply: extra.text });
          recordAiCall({
            ...shape, durationMs: Date.now() - startedAt, httpStatus: 200,
            promptTokens: extra.promptTokens, completionTokens: extra.completionTokens,
            finishReason: "stop",
          });
          console.log(`[codex] Focused ${focus} pass for "${subject.title}": ${accepted} grounded additions.`);
        } catch (e: any) {
          // The optional pass must not destroy a valid primary dossier.
          const error = String(e?.message || e);
          recordAiCall({ ...shape, durationMs: Date.now() - startedAt, error });
          console.warn(`[codex] Optional focused ${focus} research for "${subject.title}" failed: ${error}`);
        }
      }

      const identity: CodexIdentity = {
        ...(parsed.identifiedAs && typeof parsed.identifiedAs === "object" ? parsed.identifiedAs : {}),
        sources: cliResearchResult
          ? cliResearchResult.sources
          : Array.isArray(parsed.sources) ? parsed.sources : undefined,
      };
      if (!identity.title) identity.title = subject.title;

      const problem = identificationProblem(identity, subject);
      if (problem) console.warn(`Codex may have identified the wrong work for "${subject.title}": ${problem}`);

      /**
       * What the dossier says about its own sourcing.
       *
       * Section confidence begins with the model's assessment. Objective
       * checks downgrade obvious weaknesses (e.g. bibliographic metadata
       * disguised as a book's narrative structure). A single optional
       * evidence-backed focused search may have added grounded material.
       */
      const sectionConfidence: CodexSectionConfidence = {
        identity: identity.confidence,
        ...(parsed.sectionConfidence && typeof parsed.sectionConfidence === "object" ? parsed.sectionConfidence : {}),
      };
      // Model self-assessment is not enough. If the Codex literally reports
      // only an edition's page count as narrative structure, mark craft weak.
      if (subject.mediaType === "Book" && isGenericStructure(data.structure)) {
        sectionConfidence.craft = "low";
      }
      if (identity.coverage === "abundant" && (data.flavorTexts || []).length < 3) {
        sectionConfidence.lore = "low";
      }
      const sectionSourcing: CodexSectionSourcing = {};
      for (const facet of FACETS) sectionSourcing[facet] = "searched";

      // The one field shown to the user word for word, so the count and quality
      // rules are enforced here rather than left to the prompt's good manners.
      // The only place the prompt-example guard applies: this IS the model's
      // fresh output, so an example coming back is leakage rather than library.
      if (data.flavorTexts) data.flavorTexts = normalizeFlavorTexts(data.flavorTexts, {
        rejectPromptExamples: true, enforceDiversity: true, existingReferences,
      });

      data.identifiedAs = identity;
      data.sources = identity.sources || [];
      data.creators = identity.creator || data.creators;
      data.releaseYear = Number(identity.year) || subjectYear(subject) || undefined;
      data.sectionConfidence = sectionConfidence;
      data.sectionSourcing = sectionSourcing;
      /**
       * Whether the research actually reached the web.
       *
       * A dossier written from the entry's own description looks exactly like a
       * researched one, only shorter — and the only tell was buried in the
       * sources, which listed "Entry text supplied with the research request"
       * and "Background knowledge". That is a materially different document and
       * it should say so on its face, because the answer to it is to try again
       * or to wait until the work has been written about, and neither happens
       * if nobody notices.
       */
      const cited = (data.sources || []).filter((s) => /^https?:\/\//i.test(String(s).trim()));
      const ungrounded = cited.length === 0;

      /**
       * Whether the research ever reached the people, or only the publisher.
       *
       * The Grand Tour's 2026 season came back with five sources — two Amazon
       * newsrooms, the Prime Video store page, an Amazon MGM press release and
       * one launch article — and no memories at all. That is not a season nobody
       * is talking about; it released that morning and the subreddit was already
       * arguing. The search went to the announcement and stopped.
       *
       * Neither signal is worth much alone. A work can legitimately have no
       * community, and a dossier can legitimately have no memories. Together
       * they say the half of the research where memories live never happened,
       * which is a thing worth being told.
       */
      const COMMUNITY = /(reddit|fandom\.com|\.wiki|wiki\.|wikia|forum|neogaf|resetera|gamefaqs|steamcommunity|tvtropes|letterboxd|myanimelist|vndb|goodreads|youtube|tumblr|bsky|twitter|x\.com|discord|quora)/i;
      const OFFICIAL = /(press\.|newsroom|aboutamazon|prnewswire|businesswire|\.press|primevideo\.com|store\.|press-release)/i;
      const community = cited.filter((s) => COMMUNITY.test(String(s)));
      const pressOnly = cited.length > 0 && community.length === 0 &&
        cited.some((s) => OFFICIAL.test(String(s)));
      const noMemories = !(data.flavorTexts || []).length;

      if (pressOnly && noMemories) {
        console.warn(
          `[codex] "${subject.title}" has no memories and no community sources — the research reached the ` +
          `announcement but never the audience. Sources: ${cited.map((s) => String(s).replace(/^https?:\/\//, "").split("/")[0]).join(", ")}`,
        );
      }
      if (ungrounded) {
        console.warn(
          `[codex] "${subject.title}" was written without any web sources — the search returned nothing usable. ` +
          `Sources given: ${(data.sources || []).map((s) => String(s).slice(0, 60)).join(" · ") || "(none)"}`,
        );
      }
      if (noRetrievalOnFinalAttempt && !ungrounded) {
        // Distinct from `ungrounded`: this dossier DOES cite real URLs, which
        // means they came from the model's own memory rather than from anything
        // the search actually returned to it — the search itself measured at
        // zero. Worth telling apart from `pressOnly`, which assumes retrieval
        // happened and simply favoured official sources; here there is no
        // evidence retrieval happened at all.
        console.warn(
          `[codex] "${subject.title}" — even the retry's search injected no material (see NO_RETRIEVAL_THRESHOLD); ` +
          `its sources are recalled rather than retrieved.`,
        );
      }

      data.notes = [
        identity.notes,
        problem ? `Could not confirm this is the right work: ${problem}` : "",
        ungrounded
          ? "The search returned no usable sources, so this was written from the entry's own description and general knowledge. Expanding or redoing it later — once more has been published about the work — is likely to do better."
          : "",
        noRetrievalOnFinalAttempt && !ungrounded
          ? "The web search itself did not inject any material into this research, even though it names sources — those came from what the model already knew rather than from anything it looked up. If this keeps happening on recent titles, a different search backend in Settings may fare better."
          : "",
        pressOnly && noMemories && !noRetrievalOnFinalAttempt
          ? "Every source here is official or press coverage, and no memories were found. Expanding may turn some up: the quotes and jokes live in community discussion rather than in an announcement."
          : "",
        subject.mediaType === "Book" && isGenericStructure(data.structure)
          ? "Quality warning: publicly sourced information did not establish the narrative structure beyond format or bibliographic metadata. Do not treat the structure section as a description of the storytelling."
          : "",
        identity.coverage === "abundant" && (data.flavorTexts || []).length < 3
          ? "Quality warning: too few distinct, independently recognizable memories for a well-documented work; review or expand this section."
          : "",
      ].filter(Boolean).join(" ") || undefined;

      /**
       * The overall grade is what most of the dossier is, not its worst corner.
       *
       * It used to be the minimum, and with six sections that meant one weak one
       * decided everything: across eleven real dossiers, nine came out "low",
       * and in six of them the single dragging section was `things` — a list of
       * objects being thin is not a reason to distrust the cast, the plot and
       * the art style. A field that says "low" about everything says nothing,
       * and `sectionConfidence` is right there to name the actual weak spot.
       *
       * So it is the majority now: "low" only when most of the dossier is, and
       * a wrong identification still overrides everything, because if it is the
       * wrong work then nothing else in here is about anything.
       */
      const grades = Object.values(sectionConfidence).filter(Boolean) as string[];
      const tally = (g: string) => grades.filter((x) => x === g).length;
      data.confidence = problem || ungrounded || noRetrievalOnFinalAttempt
        ? "low"
        : tally("low") > grades.length / 2 ? "low"
        : tally("high") >= grades.length / 2 ? "high"
        : "medium";

      // A research editor's medium/low scope verdict must never be promoted
      // to "high" by the final compiler's optimistic section self-ratings.
      if (useV2 && identity.confidence && identity.confidence !== "high" &&
          data.confidence === "high") {
        data.confidence = identity.confidence;
      }

      // Reported rather than acted on. A short list is what the sources
      // supported, and chasing it costs another call and another chance to lose
      // the dossier that already arrived.
      const thin = depthGaps(data);
      if (thin.length) {
        console.log(`[codex] "${subject.title}" is light on ${thin.map((g) => `${g.key} ${g.have}/${g.want}`).join(", ")}.`);
      }

      // Publish the dossier and the extended knowledge atomically. A failed
      // generator never publishes half-researched material. Switching to
      // V2/Legacy also clears stale V3 knowledge, so consumers never read
      // an old world under a new dossier.
      db.transaction(() => {
        db.prepare(
          `UPDATE media_codex SET data = ?, status = 'ready', error = NULL, model = ?, mediaId = COALESCE(mediaId, ?), updatedAt = ? WHERE id = ?`,
        ).run(JSON.stringify(data), useCliResearch ? (aiConfig.cliProxyCodexModel || aiConfig.model) : aiConfig.webModel,
          subject.mediaId || null, new Date().toISOString(), id);
        if (useV3 && v3Result) persistCodexV3(db,id,userId,v3Result.knowledge);
        else db.prepare("DELETE FROM codex_knowledge WHERE codexId=? AND userId=?").run(id,userId);
      })();
      if (useV2) clearCodexV2Checkpoint(db, id, userId);
      console.log(`[codex] Saved the Codex for "${subject.title}" (confidence: ${data.confidence}).`);
    } catch (e: any) {
      console.error(`Codex generation failed for "${subject.title}"`, e);
      const message = String(e?.message || e).slice(0, 500);

      // A failed refresh must not cost a dossier that already worked.
      //
      // The row is flipped to 'generating' at the start, so a failure used to
      // leave it 'failed' — and the existing research, still sitting in `data`,
      // stopped being shown. Re-researching a good Codex on a bad afternoon
      // destroyed it. The previous document is kept and served as before; only
      // the error is recorded, so the panel can say the last refresh did not
      // take without pretending there is nothing on file.
      const existing: any = db.prepare("SELECT data FROM media_codex WHERE id = ?").get(id);
      const hasPrevious = !!existing?.data && existing.data !== "null";

      db.prepare("UPDATE media_codex SET status = ?, error = ?, updatedAt = ? WHERE id = ?")
        .run(hasPrevious ? "ready" : "failed", message, new Date().toISOString(), id);

      if (hasPrevious) {
        console.warn(`Kept the previous Codex for "${subject.title}"; the refresh failed and changed nothing.`);
      }

      // No automatic retry exists to recover from this on its own any more, so
      // it has to reach the person who can decide to press the button again —
      // and a toast is not enough, since this fires just as often from a
      // background queue (autotag, a boss spawn) as from someone watching the
      // panel. Deduped by day so a background job that keeps retrying the same
      // broken entry does not fill the bell with copies of the same failure.
      notify?.(userId, {
        type: "codex_failed",
        title: `Codex failed for "${subject.title}"`,
        body: hasPrevious
          ? `A refresh attempt failed and the previous Codex was kept as-is. ${message}`
          : `${message} Run it again manually from the entry's Codex panel when ready.`,
        mediaId: subject.mediaId || undefined,
        link: subject.mediaId ? `/library/${encodeURIComponent(subject.mediaType)}` : undefined,
        dedupeKey: `codex_failed:${id}:${new Date().toISOString().slice(0, 10)}`,
      });
    }

    const finished: any = db.prepare("SELECT * FROM media_codex WHERE id = ?").get(id);
    // Re-research replaces the entry's lines rather than adding to them, which is
    // handled on the other side of this callback.
    publishFlavorTexts(userId, finished);
    return hydrate(finished);
  }

  /**
   * The entry point for every AI feature: returns this media's Codex, researching
   * it first if it does not have one yet. Returns null when AI is unconfigured, so
   * callers can fall back to their old, Codex-less behaviour.
   */
  async function ensureCodex(
    userId: string,
    subject: {
      mediaId?: string | null; title?: string; mediaType?: string; year?: number | null;
      force?: boolean;
      /** Research again and ADD to what is on file, rather than replacing it. */
      expand?: boolean;
    },
  ): Promise<CodexRow | null> {
    const mediaRow = resolveMedia(userId, subject.mediaId);
    const title = (subject.title || mediaRow?.title || "").trim();
    const mediaType = (subject.mediaType || mediaRow?.mediaType || "").trim();
    if (!title || !mediaType) return null;

    // Everything the entry knows goes to the research, because identifying the
    // right work is the part that goes wrong: year and format separate a remake
    // from its original, and the synopsis catches the rest.
    const full: CodexSubject & { mediaId?: string | null } = {
      mediaId: subject.mediaId,
      title,
      mediaType,
      season: mediaRow?.season ?? null,
      subtitle: mediaRow?.subtitle || undefined,
      creator: mediaRow?.creator || undefined,
      publisher: mediaRow?.publisher || undefined,
      year: subject.year ?? mediaRow?.year ?? null,
      expectedReleaseDate: mediaRow?.expectedReleaseDate || null,
      releaseStatus: mediaRow?.releaseStatus || null,
      description: mediaRow?.description || undefined,
      franchises: safeList(mediaRow?.franchises),
      platforms: safeList(mediaRow?.platforms),
      language: mediaRow?.language || null,
    };
    const year = subjectYear(full);
    const season = subjectSeason(full);

    const existing = getCodexRow(userId, { mediaId: subject.mediaId, title, mediaType, year, season });
    if (existing && existing.status === "ready" && existing.data && !subject.force && !subject.expand) return existing;

    /**
     * Nothing unreleased is ever researched. This is the guarantee, not a
     * preference.
     *
     * Adding an entry already parked one that had not come out, on the grounds
     * that a Codex compiled from a marketing page is written once and read for
     * the life of the entry. But the panel's own button went straight past that,
     * so the rule held only until somebody pressed it.
     *
     * Making it absolute is what lets the brief tell the research the work IS
     * out. Half the hedging in a recent dossier — "not documented in the
     * available record", "announced", "per the entry text" — comes from a model
     * unsure whether the thing exists yet, and that uncertainty is now ours to
     * remove rather than its to carry.
     */
    if (String(mediaRow?.status || "").toLowerCase() === "unreleased") {
      const err: any = new Error(
        `"${title}" has not been released yet. A Codex is compiled on release, so that the research ` +
        `describes the work rather than its marketing.`,
      );
      err.notYetReleased = true;
      throw err;
    }

    const key = `${userId}:${codexTitleKey(title, mediaType, year, season)}`;
    const pending = inFlight.get(key);
    if (pending && !subject.force && !subject.expand) return pending;

    const run = generate(userId, full, !!subject.expand).finally(() => {
      if (inFlight.get(key) === run) inFlight.delete(key);
    });
    inFlight.set(key, run);
    return run;
  }

  /**
   * Best-effort Codex for a background job: never throws and never blocks the
   * feature that asked for it. A failed lookup just means a Codex-less prompt.
   */
  async function tryEnsureCodex(userId: string, subject: { mediaId?: string | null; title?: string; mediaType?: string }): Promise<CodexRow | null> {
    try {
      return await ensureCodex(userId, subject);
    } catch (e: any) {
      // An unreleased entry is a rule being enforced, not a fault. Everything
      // downstream simply carries on without a Codex, which is what it does for
      // any entry that has none.
      if (e?.notYetReleased) {
        console.log(`[codex] Skipped "${subject.title || subject.mediaId}" — it has not been released yet.`);
        return null;
      }
      console.error("Codex lookup failed", e);
      return null;
    }
  }

  return { getCodexRow, ensureCodex, tryEnsureCodex };
}

export type CodexService = ReturnType<typeof createCodexService>;
