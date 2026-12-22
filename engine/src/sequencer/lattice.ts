// THE FORMATION LATTICE: the declared finite state space of the FSM-as-authority plan.
//
// Asked for as: "Make a plan that makes the FSM the heart of the engine, defining what moves are valid ... resolve the
// dancers to their home position ... suggest calls and the user should be asked whether end formation is valid (if it
// doesn't already exist)", with the state space settled on the all8.com article's finite construction: the symmetric
// 2x4 formations.
//
// A FORMATION STATE is an assignment of the eight HOME-LABELLED dancers to the eight spots of a declared spot set (a
// "family") under the SYMMETRY RULE: each dancer's mirror opposite stands on the antipodal spot and faces the opposite
// way. With the four mirror-opposite pairs (1-5, 2-6, 3-7, 4-8 - derived from `HOME_DANCERS`, never a second list), a
// spot set with four antipodal pairs has 4! pair placements x 2^4 orientations x 4^4 cardinal facings = 98,304 states.
// The article's 196,608 is two 2x4 spot sets; the census (`engine/test/tools/formation-lattice-census.mjs`) reproduces
// both by enumeration, and measures the corpus's own families (41 eight-spot sets, all four-antipodal-pair capable).
//
// WHY LABELLED. "Resolve the dancers to their HOME position" is a question about WHICH dancer is where, and the current
// FSM (`buildFsmTable`) dedupes states by GEOMETRY alone - so it cannot express it. The labels here are the engine's own
// home identities: dancer id, couple and gender are `HOME_DANCERS`, and a board is a state only when each id's gender
// is its home gender and the id's mirror opposite is its antipodal pair. The identical unlabelled geometry with other
// dancers on it is a DIFFERENT state - as it must be, because it is a different position for the dancers who have to
// get home.
//
// WHAT THIS MODULE IS NOT. It is the STATE and the QUANTISER only - `latticeStateOf(board)` turns a board the engine
// carries into the state it is, or null. The transition function (calls -> end states), the resolve search to home and
// the validity score are the next phases and live elsewhere, on top of this. Nothing here enumerates the families'
// states: `latticeStateOf` recognises a state from the construction, so the 4,030,464 measured states cost no memory
// until a map is built.

import { HOME_DANCERS } from './identity.js';
import type { Board, SeqDancer } from './types.js';
import type { Matchable } from './match.js';

/** A dancer of a state: home identity (id, couple, gender) plus where the state puts it. */
export interface LatticeDancer {
  readonly id: number;
  readonly couple: number;
  readonly gender: 'boy' | 'girl';
  readonly x: number;
  readonly y: number;
  readonly heading: number;
}

/** A formation state: its canonical key, the spot-set family it belongs to, and the labelled board. */
export interface LatticeState {
  /**
   * `id@x,y@deg` per dancer, sorted by id. Positions in the engine's units rounded to millimetres (`round3`), headings as
   * degrees in [0, 360). Orientation IS in the key: the 2x4 grid and its 90-degree turn are different spot sets, and a
   * board turned 45 degrees is not a lattice state at all (the construction admits only the four cardinal facings).
   */
  readonly key: string;
  /** The spot-set family: the eight positions sorted, `x,y` each. Two states of one family share it. */
  readonly family: string;
  /** The labelled board, in dancer-id order. */
  readonly dancers: readonly LatticeDancer[];
}

/** How many states one spot-set family has: 384 labelled assignments x 256 facing patterns. */
export const LATTICE_STATES_PER_FAMILY = 384 * 256;

const QUARTER = Math.PI / 2;
/** Position tolerance for the antipodal test. Boards come from the engine at exact coordinates; this absorbs ulps. */
const EPS = 1e-6;

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const degrees = (heading: number): number => {
  const d = ((heading * 180) / Math.PI) % 360;
  return round3(d < 0 ? d + 360 : d);
};

/**
 * THE FOUR MIRROR-OPPOSITE DANCER PAIRS, derived from the home spots: id a's partner is the dancer whose home spot is
 * the antipode of a's. On the squared set that is the diagonal same-gender dancer - 1-5, 2-6, 3-7, 4-8 - and the
 * census reads the same four from the same list. Derived rather than spelled so the home set has one source.
 */
export const LATTICE_OPPOSITE_PAIRS: readonly (readonly [number, number])[] = (() => {
  const pairs: (readonly [number, number])[] = [];
  const used = new Set<number>();
  for (const d of HOME_DANCERS) {
    if (used.has(d.id)) continue;
    const opposite = HOME_DANCERS.find((h) => Math.abs(h.x + d.x) < EPS && Math.abs(h.y + d.y) < EPS);
    if (!opposite) throw new Error(`lattice: home dancer ${d.id} has no antipodal home dancer`);
    used.add(d.id);
    used.add(opposite.id);
    pairs.push([d.id, opposite.id] as const);
  }
  return pairs;
})();

/** The canonical key of a spot set: its positions, rounded and sorted. */
export function spotSetKey(spots: readonly { x: number; y: number }[]): string {
  return spots
    .map((p) => `${round3(p.x)},${round3(p.y)}`)
    .sort()
    .join(' ');
}

/** The canonical key of a labelled board. */
function stateKey(dancers: readonly LatticeDancer[]): string {
  return [...dancers]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}@${round3(d.x)},${round3(d.y)}@${degrees(d.heading)}`)
    .join(' ');
}

/** The home gender of a dancer id, or null when the id is not one of the eight. */
function homeOf(id: number) {
  return HOME_DANCERS.find((h) => h.id === id) ?? null;
}

/**
 * THE STATE A BOARD IS, or null when it is not a lattice state.
 *
 * The construction is the test, in this order - each is the reason the rejected board fails:
 *   1. eight physical (non-ghost) dancers, one per home id 1..8;
 *   2. each dancer's gender is its home gender (the arrangement is part of the labelled state);
 *   3. each dancer faces one of the four cardinal directions (the article's 4 facings, no 45-degree facings);
 *   4. every mirror-opposite pair stands on antipodal spots and faces opposite ways - which is also what makes the spot
 *      set four-antipodal-pair capable, the article's symmetry rule;
 *   5. the eight spots are DISTINCT. Not implied by 4: two mirror pairs can each be antipodal on the SAME two spots, and
 *      that is two dancers on one spot and two empty spots - not a formation. (MEASURED: `Box the Gnat` from the home
 *      square ends that way, and it was the case that made the collision a check of its own.)
 *
 * `families`, when given, is the set of DECLARED spot-set family keys (`declaredFamilyKeys`): a board that satisfies
 * the construction on a spot set nobody declared is not in the declared finite state space. Omitted, the construction is
 * the whole test - which is what a caller measuring the boundary between declared and novel wants.
 */
export function latticeStateOf(board: Board, families?: ReadonlySet<string>): LatticeState | null {
  const physical = board.dancers.filter((d) => !d.isGhost);
  if (physical.length !== 8) return null;
  const byId = new Map<number, SeqDancer>();
  for (const d of physical) {
    if (d.id < 1 || d.id > 8 || byId.has(d.id)) return null;
    byId.set(d.id, d);
  }
  for (let id = 1; id <= 8; id++) if (!byId.has(id)) return null;
  for (const d of physical) {
    const home = homeOf(d.id);
    if (!home || d.gender !== home.gender) return null;
    const remainder = Math.abs(d.heading % QUARTER);
    if (Math.min(remainder, Math.abs(QUARTER - remainder)) > EPS) return null;
  }
  for (const [a, b] of LATTICE_OPPOSITE_PAIRS) {
    const da = byId.get(a)!;
    const db = byId.get(b)!;
    if (Math.abs(da.x + db.x) > EPS || Math.abs(da.y + db.y) > EPS) return null;
    // Opposite facings: the heading vectors are negatives, i.e. cos of the difference is -1.
    if (Math.abs(Math.cos(da.heading - db.heading) + 1) > EPS) return null;
  }
  // THE EIGHT SPOTS ARE DISTINCT (check 5): two pairs may each be antipodal on the same two spots, which is two dancers
  // on one spot.
  const spots = new Set(physical.map((d) => `${round3(d.x)},${round3(d.y)}`));
  if (spots.size !== 8) return null;
  const dancers: LatticeDancer[] = [];
  for (let id = 1; id <= 8; id++) {
    const d = byId.get(id)!;
    dancers.push({ id: d.id, couple: d.couple, gender: d.gender as 'boy' | 'girl', x: d.x, y: d.y, heading: d.heading });
  }
  const family = spotSetKey(dancers);
  if (families && !families.has(family)) return null;
  return { key: stateKey(dancers), family, dancers };
}

/**
 * THE HOME STATES: the squared set with every dancer on its home spot, in each of its four rotations, partners rotated
 * with the set, facing the centre. Asked for as: "any rotation and with partners rotated so each sequence starts with a
 * mix." All four are accepted targets of a resolve, and all four are states of the squared-set family.
 */
export function homeStates(): readonly LatticeState[] {
  const out: LatticeState[] = [];
  for (let rotations = 0; rotations < 4; rotations++) {
    const dancers: LatticeDancer[] = HOME_DANCERS.map((h) => {
      let { x, y } = h;
      let heading = h.heading;
      for (let k = 0; k < rotations; k++) {
        [x, y] = [-y, x];
        heading += QUARTER;
      }
      return { id: h.id, couple: h.couple, gender: h.gender, x, y, heading };
    });
    out.push({ key: stateKey(dancers), family: spotSetKey(dancers), dancers });
  }
  return out;
}

/** A state as a Board the engine's applicator, matcher and legality accept. */
export function boardOfLattice(state: LatticeState): Board {
  return { dancers: state.dancers.map((d) => ({ ...d })) };
}

/**
 * THE DECLARED SPOT-SET FAMILIES of a vocabulary: the spot sets its eight-dancer geometries stand on, keeping only
 * those with four antipodal pairs (the construction's precondition - the census measured that every declared 8-spot set
 * the corpus has is capable). Pass the engine's own declaration: `Sequencer.getUniqueFormations()` and
 * `allVariantSetups()`, the same two sources `buildFsmTable` and `buildCellLattice` draw from.
 */
export function declaredFamilyKeys(geometries: readonly { dancers: readonly Pick<Matchable, 'x' | 'y'>[] }[]): Set<string> {
  const families = new Set<string>();
  for (const g of geometries) {
    if (g.dancers.length !== 8) continue;
    const spots = g.dancers.map((d) => ({ x: d.x, y: d.y }));
    const antipodal = spots.every((p) => spots.some((q) => Math.abs(q.x + p.x) < EPS && Math.abs(q.y + p.y) < EPS));
    if (antipodal) families.add(spotSetKey(spots));
  }
  return families;
}

/**
 * THE CANONICAL LATTICE STATE OF AN UNLABELLED GEOMETRY - "use arbitrary calls within a level to suggest possible call
 * sequences FROM ANY FORMATION": a named formation is geometry (eight positions, facings and genders), while a lattice
 * state is LABELLED. This gives every symmetric geometry ONE labelling, so a formation picked by name becomes a state the
 * resolve search can start from.
 *
 * THE RULE, and it is a canonical choice rather than a recovered identity:
 *   1. THE HOME GEOMETRY IS THE HOME STATE. The engine's own identity rule (`assignHomeIdentity`) reads home labels off
 *      a squared set and nothing else, so a geometry equal to the home square's - the eight home spots, each dancer
 *      facing the centre - is the unrotated home state (`homeStates()[0]`). (All four home states are the same
 *      geometry; the unrotated one is the same tie-break `assignHomeIdentity` makes.)
 *   2. EVERY OTHER SYMMETRIC GEOMETRY: eight distinct spots in four antipodal pairs, each pair's two dancers facing
 *      opposite ways and carrying the same gender, two boy pairs and two girl pairs. The two boy pairs take the
 *      mirror-opposite pairs (1,5) and (3,7), the two girl pairs take (2,6) and (4,8); pairs are ordered by the
 *      lexicographically smaller spot of each pair (x, then y), and within a pair the dancer on the smaller spot gets
 *      the lower id. Ids then carry their home couple and gender from `HOME_DANCERS`.
 *   3. A geometry that fails 2 (not symmetric, mixed-gender antipodes, a phantom, non-cardinal facings) is not a state
 *      and returns null.
 *
 * WHY A CHOICE IS UNAVOIDABLE, measured: the squared-set geometry is unchanged by a quarter turn, so NO geometry-only
 * rule can tell which pair is "ids 1 and 5" - the home labels are data (the engine reads them off the Static Square
 * geometry the same way, deterministically). The rule above is documented so every reader gets the same state for the
 * same name; the four HOME rotations stay in the Resolve panel's start picker as themselves.
 */
export function latticeStateOfGeometry(geometry: readonly Matchable[]): LatticeState | null {
  if (geometry.length !== 8) return null;
  const home = homeStates()[0];
  const sameSet = home.dancers.every((h) => geometry.some((d) =>
    Math.abs(d.x - h.x) < EPS && Math.abs(d.y - h.y) < EPS && Math.abs(Math.cos(d.heading - h.heading) - 1) < EPS));
  if (sameSet) return home;
  const used = new Set<number>();
  interface Pair {
    readonly low: number;
    readonly high: number;
    readonly gender: 'boy' | 'girl';
  }
  const pairs: Pair[] = [];
  for (let i = 0; i < geometry.length; i++) {
    if (used.has(i)) continue;
    const a = geometry[i];
    let j = -1;
    for (let k = 0; k < geometry.length; k++) {
      if (k === i || used.has(k)) continue;
      if (Math.abs(geometry[k].x + a.x) < EPS && Math.abs(geometry[k].y + a.y) < EPS) {
        j = k;
        break;
      }
    }
    if (j < 0) return null;
    const b = geometry[j];
    if (Math.abs(Math.cos(a.heading - b.heading) + 1) > EPS) return null;
    if (a.gender !== b.gender || (a.gender !== 'boy' && a.gender !== 'girl')) return null;
    used.add(i);
    used.add(j);
    const low = Math.abs(a.x - b.x) > EPS ? (a.x < b.x ? i : j) : (a.y < b.y ? i : j);
    pairs.push({ low, high: low === i ? j : i, gender: a.gender });
  }
  const byLow = (a: Pair, b: Pair): number =>
    round3(geometry[a.low].x) - round3(geometry[b.low].x) || round3(geometry[a.low].y) - round3(geometry[b.low].y);
  const boys = pairs.filter((p) => p.gender === 'boy').sort(byLow);
  const girls = pairs.filter((p) => p.gender === 'girl').sort(byLow);
  if (boys.length !== 2 || girls.length !== 2) return null;
  const assign: [Pair, number, number][] = [[boys[0], 1, 5], [girls[0], 2, 6], [boys[1], 3, 7], [girls[1], 4, 8]];
  const dancers: LatticeDancer[] = [];
  for (const [pair, lowId, highId] of assign) {
    for (const [spot, id] of [[geometry[pair.low], lowId], [geometry[pair.high], highId]] as const) {
      const homeDancer = homeOf(id)!;
      dancers.push({ id, couple: homeDancer.couple, gender: homeDancer.gender, x: spot.x, y: spot.y, heading: spot.heading });
    }
  }
  return latticeStateOf({ dancers });
}
