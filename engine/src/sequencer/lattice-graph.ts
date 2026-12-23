// THE LATTICE GRAPH: what a call does from a state, the validity score of an end board, and a bounded resolve search.
//
// Built on `lattice.ts` (the state, its key, the quantiser and the HOME states) and the engine's own vocabulary: a
// call is a transition only when the applicator accepts it (`Sequencer.legalCalls` / `applyToBoard`), so the graph is
// DEFINED by the engine's legality rule and never re-derives one. The plan's own caveat applies and is why this module
// has no bulk built map yet: expanding ONE state costs seconds of `legalCalls` over the Mainstream catalogue - measured
// 1.5-7.7 s per state in the census - so the map is discovered lazily, a few states per query, with the search bounded.
//
// THE THREE ANSWERS AN END HAS (`latticeEnd`): the board IS a declared lattice state (`state`); it is a state of the
// construction but on a spot set nobody declared yet (`undeclared-family` - a new family the app may ask the user about);
// or it is not even a construction state (`off-construction` - e.g. a 45-degree facing, a dancer off its antipode).
//
// THE VALIDITY SCORE (`validityScore`) is the "scoring system suggesting validity" asked for: "the user should be
// presented with a scoring system suggesting validity, but users have the final yes/no veto". It is a transparent SUM of
// named, checkable components - eight dancers with home ids, home genders, cardinal facings, mirror-opposite pairs on
// antipodal spots facing opposite, a four-antipodal-pair spot set, distinct spots, and membership of a declared family -
// out of 100. It GATES NOTHING: the app shows it with its reasons and the user decides. Every component is a fact about
// the board, so the score is reproducible and its sentence can be audited one line at a time.

import { boardOfLattice, homeStates, latticeStateOf, LATTICE_OPPOSITE_PAIRS, type LatticeState } from './lattice.js';
import { HOME_DANCERS } from './identity.js';
import type { Board } from './types.js';
import type { Sequencer } from './sequencer.js';

/** What an end board is, relative to a set of declared spot-set families. */
export type LatticeEndKind = 'state' | 'undeclared-family' | 'off-construction';

export interface LatticeEnd {
  readonly kind: LatticeEndKind;
  /** The declared lattice state, when `kind === 'state'`; otherwise null. */
  readonly state: LatticeState | null;
  /** The construction state's family, when the board is a construction state at all; otherwise null. */
  readonly family: string | null;
}

/** Classify an end board: declared state, a symmetric state on an undeclared family, or off the construction. */
export function latticeEnd(board: Board, families: ReadonlySet<string>): LatticeEnd {
  const constructed = latticeStateOf(board);
  if (!constructed) return { kind: 'off-construction', state: null, family: null };
  if (!families.has(constructed.family)) return { kind: 'undeclared-family', state: null, family: constructed.family };
  return { kind: 'state', state: constructed, family: constructed.family };
}

/** One outgoing edge of a state: a legal call and where its end board classifies. */
export interface LatticeEdge {
  readonly call: string;
  readonly end: LatticeEnd;
  /** The board the call actually ends on, for the app to show when it asks about an unknown end. */
  readonly endBoard: Board;
}

/**
 * Every call the engine OFFERS from `state`, each with its classified end.
 *
 * THE LIST IS `legalNext` - the picker's own whole-board list: the catalogue's legal calls PLUS the coded moves that
 * apply (`Face Left` and the other derived calls the catalogue does not carry), filtered by the LEVEL'S PERMISSION
 * RULES (`mayOffer` with the Sequencer's active level - the project's "some calls are restricted to some start
 * formations in MS"). A caller that wants the raw catalogue list without the coded moves or the permission filter is
 * asking a different question; the app's suggestion list is this one.
 *
 * The end of each edge is the Sequencer's own `applyToBoard`: since the scoped-name adjudication (`tryCodedMove`)
 * serves a selection-scoped name from its authored tam wherever the tam admits the board, the admission and the end
 * come from the SAME application for every name the catalogue admits; the coded rule serves only what no tam covers.
 */
export function latticeEdges(sequencer: Sequencer, state: LatticeState, families: ReadonlySet<string>): LatticeEdge[] {
  const board = boardOfLattice(state);
  const out: LatticeEdge[] = [];
  for (const call of sequencer.legalNext(board)) {
    const applied = sequencer.applyToBoard(board, call);
    if (!applied.legal) continue;
    out.push({ call, end: latticeEnd(applied.board, families), endBoard: applied.board });
  }
  return out;
}

/** One component of the validity score: the fact checked, the points it earned and the reason. */
export interface ValidityComponent {
  readonly name: string;
  readonly points: number;
  readonly max: number;
  readonly note: string;
}

export interface ValidityReport {
  /** 0..100: the sum of the components. */
  readonly score: number;
  /** What the board is: an already-valid state, a construction state on an undeclared family, or off the construction. */
  readonly kind: LatticeEndKind;
  readonly components: readonly ValidityComponent[];
}

const EPS = 1e-6;
const cardinals = (heading: number): boolean => {
  const q = Math.PI / 2;
  const r = Math.abs(heading % q);
  return Math.min(r, Math.abs(q - r)) < EPS;
};

/**
 * HOW VALID AN END BOARD IS, 0..100, as named facts - the score the app shows when it asks "is this end formation
 * valid?". The user's yes/no is the decision; this only says how much the board looks like a formation state.
 *
 * The components add up to 100: eight dancers with home ids (20), home genders (10), cardinal facings (10), the four
 * mirror-opposite pairs on antipodal spots facing opposite (25, pro rata per pair), a spot set with four antipodal
 * pairs (10), eight distinct spots (10), and a DECLARED spot-set family (15). A full state scores 100; a construction
 * state on a new family 85; a board that breaks a pair loses that pair's share.
 */
export function validityScore(board: Board, families: ReadonlySet<string>): ValidityReport {
  const kind = latticeEnd(board, families).kind;
  const physical = board.dancers.filter((d) => !d.isGhost);
  const byId = new Map<number, (typeof physical)[number]>();
  for (const d of physical) if (d.id >= 1 && d.id <= 8 && !byId.has(d.id)) byId.set(d.id, d);
  const components: ValidityComponent[] = [];

  const idsOk = physical.length === 8 && byId.size === 8;
  components.push({
    name: 'eight home dancers',
    points: idsOk ? 20 : 0,
    max: 20,
    note: idsOk ? 'eight physical dancers with the home ids 1..8, each once' : `${physical.length} physical dancer(s), ${byId.size} distinct home id(s) of 1..8`,
  });

  const gendersOk = idsOk && [...byId.values()].every((d) => {
    const home = HOME_DANCERS.find((h) => h.id === d.id);
    return home !== undefined && d.gender === home.gender;
  });
  components.push({
    name: 'home genders',
    points: gendersOk ? 10 : 0,
    max: 10,
    note: gendersOk ? 'every dancer carries its home gender' : 'a dancer does not carry the gender of its home id',
  });

  const facingsOk = physical.length > 0 && physical.every((d) => cardinals(d.heading));
  components.push({
    name: 'cardinal facings',
    points: facingsOk ? 10 : 0,
    max: 10,
    note: facingsOk ? 'every dancer faces one of the four cardinal directions' : 'a dancer faces a non-cardinal direction (e.g. 45 degrees)',
  });

  const pairOk = (a: number, b: number): boolean => {
    const da = byId.get(a);
    const db = byId.get(b);
    if (!da || !db) return false;
    return Math.abs(da.x + db.x) < EPS && Math.abs(da.y + db.y) < EPS && Math.abs(Math.cos(da.heading - db.heading) + 1) < EPS;
  };
  const pairsOk = LATTICE_OPPOSITE_PAIRS.filter(([a, b]) => pairOk(a, b)).length;
  components.push({
    name: 'mirror-opposite pairs',
    points: Math.round((25 * pairsOk) / LATTICE_OPPOSITE_PAIRS.length),
    max: 25,
    note: `${pairsOk} of ${LATTICE_OPPOSITE_PAIRS.length} pairs on antipodal spots facing opposite ways`,
  });

  const spots = physical.map((d) => ({ x: d.x, y: d.y }));
  const antipodalSpots = spots.length === 8 && spots.every((p) => spots.some((q) => Math.abs(q.x + p.x) < EPS && Math.abs(q.y + p.y) < EPS));
  components.push({
    name: 'symmetry-capable spot set',
    points: antipodalSpots ? 10 : 0,
    max: 10,
    note: antipodalSpots ? 'the eight spots pair antipodally' : 'the spot set is not four antipodal pairs',
  });

  const distinctSpots = new Set(spots.map((p) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`)).size === spots.length;
  components.push({
    name: 'distinct spots',
    points: distinctSpots && spots.length > 0 ? 10 : 0,
    max: 10,
    note: distinctSpots ? 'no two dancers share a spot' : 'two dancers share a spot',
  });

  const constructed = latticeStateOf(board);
  const declared = constructed !== null && families.has(constructed.family);
  components.push({
    name: 'declared family',
    points: declared ? 15 : 0,
    max: 15,
    note: declared ? 'the spot set is one of the declared families' : constructed !== null ? 'a new spot set: not one of the declared families' : 'not a construction state',
  });

  const score = components.reduce((sum, c) => sum + c.points, 0);
  return { score, kind, components };
}

/** What a bounded resolve search found: the first path to a HOME state, and the unknown ends it had to skip. */
export interface ResolveResult {
  /** True when a path to one of the four HOME states was found. */
  readonly found: boolean;
  /** The calls of the shortest path found (empty when the start IS home). */
  readonly calls: readonly string[];
  /** The states along that path, from the start to the home state. */
  readonly states: readonly LatticeState[];
  /** How many states the search looked at, and how many it expanded (each expansion is one `legalCalls`). */
  readonly visited: number;
  readonly expanded: number;
  /** Ends that were NOT followed because they are not declared states - candidates for "is this valid?". */
  readonly pending: readonly { readonly call: string; readonly kind: LatticeEndKind; readonly family: string | null }[];
}

/**
 * FIND A PATH FROM `from` TO A HOME STATE, breadth-first, EXPANDING LAZILY.
 *
 * Only declared states are traversed: an end that is not a declared state is recorded in `pending` for the app to ask
 * about, never silently followed - the graph grows by a user's yes or a declared family, not by the search. The bounds
 * (`maxCalls` path length, `maxStates` expansions) exist because expanding a state costs seconds of `legalCalls`; a
 * caller that wants more sets a bigger bound and pays for it.
 */
export function resolveFrom(
  sequencer: Sequencer,
  from: LatticeState,
  families: ReadonlySet<string>,
  opts: { maxCalls?: number; maxStates?: number } = {},
): ResolveResult {
  const maxCalls = opts.maxCalls ?? 4;
  const maxStates = opts.maxStates ?? 24;
  const homeKeys = new Set(homeStates().map((s) => s.key));
  const pending: { call: string; kind: LatticeEndKind; family: string | null }[] = [];
  const pendingSeen = new Set<string>();
  if (homeKeys.has(from.key)) {
    return { found: true, calls: [], states: [from], visited: 1, expanded: 0, pending };
  }
  const seen = new Set<string>([from.key]);
  const queue: { state: LatticeState; calls: string[]; states: LatticeState[] }[] = [{ state: from, calls: [], states: [from] }];
  let visited = 1;
  let expanded = 0;
  while (queue.length > 0 && expanded < maxStates) {
    const node = queue.shift()!;
    if (node.calls.length >= maxCalls) continue;
    expanded++;
    for (const edge of latticeEdges(sequencer, node.state, families)) {
      if (edge.end.kind !== 'state' || edge.end.state === null) {
        const id = `${edge.call}|${edge.end.kind}|${edge.end.family ?? ''}`;
        if (!pendingSeen.has(id)) {
          pendingSeen.add(id);
          pending.push({ call: edge.call, kind: edge.end.kind, family: edge.end.family });
        }
        continue;
      }
      const next = edge.end.state;
      if (seen.has(next.key)) continue;
      seen.add(next.key);
      visited++;
      const calls = [...node.calls, edge.call];
      const states = [...node.states, next];
      if (homeKeys.has(next.key)) {
        return { found: true, calls, states, visited, expanded, pending };
      }
      queue.push({ state: next, calls, states });
    }
  }
  return { found: false, calls: [], states: [], visited, expanded, pending };
}
