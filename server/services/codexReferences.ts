export const MEMORY_SEARCH = `Search independently for three pools before selecting memories.
1. Find exact, short dialogue in transcripts, subtitle archives, dialogue databases,
or sourced quote collections. Search several speakers, classes, companions and
routes where applicable. Cite the speaker and the page that shows the exact wording.
2. Seek actual recurring community jokes in different fan threads. Preserve their wording.
3. Look for specific real-world connections, fan shorthand and genuine debates.
For a well-documented work gather 10-15 candidates to aim for 6-9 strong,
varied memories after filtering. Prioritize several authentic quotes. Each pool
stands on its own. If references are weak, keep the quotes and jokes. Never
invent or paraphrase material to reach a count. Only references need referenceType.`;

export const REFERENCE_RULES = `MEMORY SELECTION
Keep exact, attested in-work words as quote. Reserve joke for an established
running gag or meme. Search for references across three distinct sources:
- insider: shorthand people actually use in passing to signal shared knowledge.
  Find independent fan usage. A scene title or a prop name alone fails.
- background: a specific Easter egg, hidden allusion, cultural origin, cut idea
  or production decision. Identify both sides of the connection in the line.
  Check credits, creator commentary, making-of material and cultural sources.
- fandom: a recurring fan debate, reading, theory or community verdict. State
  the actual disputed idea. Label theories as theories and avoid fake consensus.
For each reference set referenceType to insider, background or fandom. Supply
why with the specific evidence for that connection or usage. The displayed
line itself must carry the insight. Cite a page supporting that extra meaning.
Reject plot retellings, isolated visual gags, scene labels, paraphrased dialogue
and explanations of why a scene is funny or moving. Adding "fans remember",
a rhetorical question or a catchy caption cannot rescue a synopsis. Put story
beats in events. Never promote marketing or review quotes to references.
Read the printed text WITHOUT why, attribution or topic. A character
doing something, speaking indirectly, or a player having an option is an
event. Even a widely quoted exchange must be omitted if its wording cannot
be verified. For insider use the actual short expression (up to nine words)
and identify its use as shorthand, nickname, slang or catchphrase in why.
Background should explicitly say what inspired the design, what it echoes,
who voiced it or what changed during production. For fandom state what fans
debate, disagree over, call something, or label a fan theory. A popularity
claim about a scene adds nothing. Search beyond best-line compilations.
Seek variety where supported. Omit weak candidates even if none remain.`;

export function hasReferenceContext(row: { referenceType?: unknown; why?: unknown }) {
  return (row.referenceType === 'insider' || row.referenceType === 'background' ||
    row.referenceType === 'fandom') && typeof row.why === 'string' && !!row.why.trim();
}

// The library prints just the line. A fan reaction in "why" must never turn
// reported dialogue or a quest walkthrough into a reference.
const background = /\b(?:inspired by|based on|modeled (?:on|after)|modelled (?:on|after)|draws? (?:from|on)|borrows? (?:[\w-]+ ){0,4}from|pays? homage to|nod to|tribute to|alludes? to|echo(?:es)?|references?|named after|parody of|easter egg|originally planned|early (?:draft|concept|design)|cut (?:content|from|during)|deleted scene|voice actors?|voiced by|shares? (?:a |the same )?voice|developers?|designers?|filmmakers?|concept art|folk art|folklore|mythology|locali[sz]ation)\b/i;
const fandom = /\b(?:fan theor(?:y|ies)|headcanon|(?:fans|players|readers|viewers|community) (?:still |often |remain )?(?:debate|argue|disagree|dispute|split|divided|theori[sz]e|believe|consider|call|dub|nickname)|divides? (?:the )?fan(?:s|dom)|controversy over|debate (?:over|about)|should have been|deserved better)\b/i;
const reported = /\b(?:asks?|asked|tells?|told|says?|said|questions?|jokes?|compliments?|orders?|instructs?|warns?|threatens?|explains?|reveals?|admits?|refuses?|demands?|offers?|promises?|loses?|lost|wins?|joins?|breaks?|leaves?|returns? to|can (?:make|choose|force|kill|save|spare|recruit|convince)|attacks?|turns? into|fights?|defeats?|kills?|meets?|finds?|rescues?|escapes?|discovers?|betrays?|confronts?|travels? to)\b/i;

export function isSceneReference(text: string) {
  return !background.test(text) && !fandom.test(text) && reported.test(text);
}

export function acceptsReference(text: string, row: {referenceType?: unknown; why?: unknown}) {
  if (!hasReferenceContext(row)) return false;
  if (row.referenceType === 'background') return background.test(text);
  if (row.referenceType === 'fandom') return fandom.test(text);
  // Insider shorthand must itself be concise, with evidence of use beyond
  // reactions to the original scene. Never use a character as the source.
  return text.split(/\s+/).length <= 9 && !reported.test(text) &&
    /\b(?:shorthand|nickname|slang|catchphrase|rallying cry|greeting|callout|in[- ]joke|meme|password|used (?:as|by|in))\b/i.test(String(row.why));
}
