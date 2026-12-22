// THE RESOLVE PANEL'S PURE HALF: the order of the suggestions and the user's verdicts, remembered.
//
// Asked for as: "The app should suggest calls and the user should be asked whether end formation is valid (if it doesn't
// already exist)", and from answer 3: "the user should be presented with a scoring system suggesting validity, but users
// have the final yes/no veto."
//
// DOM-FREE AND IMPORT-FREE (the `scrub-keep.ts` pattern), so `poc/tools/formation-resolve-probe.mjs` loads this module
// through node's type stripping and measures the rules themselves rather than a copy of them.
//
// WHAT A VERDICT IS. Every suggested call has an END, classified by the engine (`latticeEnd`):
//   - `state`            the end is already a declared lattice state - no question to ask;
//   - `undeclared-family` the end is a symmetric construction state on a spot set nobody declared - A NEW FAMILY, and
//                         the one thing a "yes" can add to the lattice (the family is the spot set);
//   - `off-construction` the end is not even a construction state (a 45-degree facing, a collision, ...) - the score
//                         says how close, but a "yes" cannot make it a lattice state; it can only be refused;
//   - anything the user already said NO to is `refused` and is not asked again.
//
// WHAT THE USER'S ANSWER PERSISTS under one versioned localStorage key: the families accepted (`families`, by spot-set
// key, with the score shown when they said yes) and the ends refused (`refused`, by call + kind + family). A missing or
// unreadable record reads as EMPTY rather than throwing - a corrupted answer must not take the panel down.

export type SuggestionKind = 'state' | 'undeclared-family' | 'off-construction';

/** The part of a `LatticeEdge` this module needs - structural, so no engine import. */
export interface Suggestion {
  readonly call: string;
  readonly kind: SuggestionKind;
  readonly family: string | null;
}

/** One family the user accepted as a valid formation (a "yes" whose state is a construction state). */
export interface AcceptedFamily {
  readonly family: string;
  /** The validity score shown when the question was asked. */
  readonly score: number;
  /** When the answer was given (ISO string). */
  readonly at: string;
}

/** One end the user said is NOT valid, so the same suggestion is not asked about again. */
export interface RefusedEnd {
  readonly call: string;
  readonly kind: SuggestionKind;
  readonly family: string | null;
  readonly at: string;
}

/**
 * One board the user said IS valid although it is not a lattice state (an off-construction end, or a named formation
 * with non-cardinal facings). Recorded, never silently promoted: the lattice's construction is the engine's, and a
 * user's yes cannot add a family to it - it can only record the claim for the next phase (a family derived from it).
 */
export interface AcceptedFormation {
  readonly key: string;
  readonly call: string;
  readonly score: number;
  readonly at: string;
}

export interface Validations {
  readonly families: readonly AcceptedFamily[];
  readonly refused: readonly RefusedEnd[];
  readonly formations: readonly AcceptedFormation[];
}

/** The localStorage key: versioned, so a future shape can be told apart rather than misread. */
export const RESOLVE_STORE_KEY = 'dsq-resolve-validations-v1';

export function emptyValidations(): Validations {
  return { families: [], refused: [], formations: [] };
}

/**
 * READ THE STORED VALIDATIONS. Anything that is not the current shape reads as EMPTY: a missing key, a non-JSON string,
 * a JSON of the wrong shape, a version that is not this one. The panel then works as a fresh browser rather than
 * refusing to open.
 */
export function readValidations(raw: string | null): Validations {
  if (!raw) return emptyValidations();
  try {
    const parsed = JSON.parse(raw) as { families?: unknown; refused?: unknown; formations?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return emptyValidations();
    const families = Array.isArray(parsed.families)
      ? parsed.families
        .filter((f): f is { family: string; score: number; at: string } =>
          !!f && typeof f === 'object' && typeof (f as { family?: unknown }).family === 'string'
          && typeof (f as { score?: unknown }).score === 'number' && typeof (f as { at?: unknown }).at === 'string')
        .map((f) => ({ family: f.family, score: f.score, at: f.at }))
      : [];
    const refused = Array.isArray(parsed.refused)
      ? parsed.refused
        .filter((r): r is RefusedEnd =>
          !!r && typeof r === 'object' && typeof (r as { call?: unknown }).call === 'string'
          && typeof (r as { kind?: unknown }).kind === 'string' && typeof (r as { at?: unknown }).at === 'string')
        .map((r) => ({ call: r.call, kind: r.kind as SuggestionKind, family: typeof r.family === 'string' ? r.family : null, at: r.at }))
      : [];
    const formations = Array.isArray(parsed.formations)
      ? parsed.formations
        .filter((f): f is AcceptedFormation =>
          !!f && typeof f === 'object' && typeof (f as { key?: unknown }).key === 'string'
          && typeof (f as { call?: unknown }).call === 'string' && typeof (f as { score?: unknown }).score === 'number'
          && typeof (f as { at?: unknown }).at === 'string')
        .map((f) => ({ key: f.key, call: f.call, score: f.score, at: f.at }))
      : [];
    return { families, refused, formations };
  } catch {
    return emptyValidations();
  }
}

/** The string to store. One writer of the format. */
export function writeValidations(v: Validations): string {
  return JSON.stringify({ families: v.families, refused: v.refused, formations: v.formations });
}

/** A canonical key for a board no lattice state describes: `id@x,y@deg` per dancer, sorted (same spelling as a state's). */
export function formationKey(dancers: readonly { id: number; x: number; y: number; heading: number }[]): string {
  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  const degrees = (heading: number): number => {
    const d = ((heading * 180) / Math.PI) % 360;
    return round3(d < 0 ? d + 360 : d);
  };
  return [...dancers]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}@${round3(d.x)},${round3(d.y)}@${degrees(d.heading)}`)
    .join(' ');
}

/** The user said YES to a new family: it joins the declared spot-set families for this browser. */
export function acceptFamily(v: Validations, family: string, score: number, at: string): Validations {
  if (v.families.some((f) => f.family === family)) return v;
  return { ...v, families: [...v.families, { family, score, at }] };
}

/** The user said YES to a board that is not a lattice state: recorded, not promoted. */
export function acceptFormation(v: Validations, key: string, call: string, score: number, at: string): Validations {
  if (v.formations.some((f) => f.key === key)) return v;
  return { ...v, formations: [...v.formations, { key, call, score, at }] };
}

/** The user said NO to an end: remember it so the same suggestion is a REFUSAL next time. */
export function refuseEnd(v: Validations, call: string, kind: SuggestionKind, family: string | null, at: string): Validations {
  if (v.refused.some((r) => r.call === call && r.kind === kind && r.family === family)) return v;
  return { ...v, refused: [...v.refused, { call, kind, family, at }] };
}

/** THE DECLARED FAMILIES the panel works with: the corpus's own plus the ones the user accepted. */
export function declaredWithUser(declared: Iterable<string>, v: Validations): Set<string> {
  const out = new Set<string>(declared);
  for (const f of v.families) out.add(f.family);
  return out;
}

/** The verdict for one suggestion, given what the user has already said. */
export type Verdict = 'known' | 'new-family' | 'off-construction' | 'refused';

export function verdictFor(s: Suggestion, v: Validations): Verdict {
  if (s.kind === 'state') return 'known';
  const refused = v.refused.some((r) => r.call === s.call && r.kind === s.kind && r.family === s.family);
  if (refused) return 'refused';
  if (s.kind === 'undeclared-family') {
    return s.family !== null && v.families.some((f) => f.family === s.family) ? 'known' : 'new-family';
  }
  return 'off-construction';
}

/**
 * THE SUGGESTIONS IN THE ORDER THE PANEL SHOWS THEM: the KNOWN calls first (they can be taken without a question), then
 * the NEW FAMILIES (a yes adds a family), then the OFF-CONSTRUCTION ends (a no is the only lattice answer), then the
 * REFUSED ones last, greyed. Ties break on the call name, so the order cannot change between two renders of the same
 * list.
 */
export function orderedSuggestions(suggestions: readonly Suggestion[], v: Validations): { suggestion: Suggestion; verdict: Verdict }[] {
  const rank: Record<Verdict, number> = { known: 0, 'new-family': 1, 'off-construction': 2, refused: 3 };
  return suggestions
    .map((suggestion) => ({ suggestion, verdict: verdictFor(suggestion, v) }))
    .sort((a, b) => rank[a.verdict] - rank[b.verdict] || a.suggestion.call.localeCompare(b.suggestion.call));
}
