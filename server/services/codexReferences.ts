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
Seek variety where supported. Omit weak candidates even if none remain.`;

export function hasReferenceContext(row: { referenceType?: unknown; why?: unknown }) {
  return (row.referenceType === 'insider' || row.referenceType === 'background' ||
    row.referenceType === 'fandom') && typeof row.why === 'string' && !!row.why.trim();
}
