// ============================================================================================
// THE FORMATION-LATTICE CENSUS: the finite state space the FSM-as-authority plan is declared over,
// reproduced from the engine's own coordinate convention, and where the corpus's formations sit in it.
//
// Asked for as: "I saw the 300,000 figure outside this project in an online maths paper" - then,
// after the all8.com article ("How 'Unresolved' Can a Square Be?", Rich Reel, 2004) was read: "Your
// discovery of 196,608 symmetric 2x4 formations is what I was thinking of. Make a plan that makes
// the FSM the heart of the engine ... resolve the dancers to their home position ... suggest calls
// and ask the user whether an end formation is valid (if it doesn't already exist)."
//
// WHAT THIS HARNESS IS. Phase 0 of that plan: a measurement, no product change. The 196,608 is an
// EXTERNAL number - the count of SYMMETRIC 2x4 formations in the article's own construction - so it
// is reproduced here from the engine's coordinates before anything is built on it:
//
//   A FORMATION STATE = an assignment of the eight LABELLED dancers to the eight spots of a declared
//   spot set, under the symmetry rule: each dancer's mirror opposite (the diagonal same-gender
//   dancer at home) stands on the opposite spot, facing the opposite way. On any 8-spot set with
//   four antipodal pairs that is 4! pair placements x 2^4 ways to put each pair on its two spots =
//   384 labelled assignments; each pair's first dancer faces one of 4 cardinal directions (the other
//   faces the opposite) = 4^4 = 256 facing patterns. So:
//
//     2x4 family       2 spot sets (2 wide x 4 high and its 90-degree turn) x 384 x 256 = 196,608
//     squared-set      1 spot set  x 384 x 256 = 98,304, of which the 4 rotated home squares = HOME
//
// THE LABELLING IS THE POINT. The article's 384 is over labelled dancers (which dancer is where),
// which is what "resolve the dancers to their HOME position" needs and what the current FSM does not
// carry: `buildFsmTable` dedupes states by GEOMETRY alone. The home labelling is the engine's own
// (`HOME_DANCERS`, identity.ts), not a second copy of the eight home spots.
//
// WHAT IS MEASURED AND PRINTED (recorded after the run):
//   1. the two family counts, reproduced by enumeration, and the 4 HOME states (all rotations of the
//      home square, partners rotated with it), each facing the centre;
//   2. where the CORPUS'S NAMED FORMATIONS sit - 2x4, squared set, or another spot set - and how
//      many of the ones on a symmetric set are actually symmetric;
//   3. where the ENGINE'S DECLARED LATTICE and its Mainstream STATE SET sit (the same classification);
//   4. the gap: home is NOT a 2x4 state, so a map that could only resolve within the 2x4 family could
//      never finish.
//
// THE PINS ARE THE CONSTRUCTION FACTS (196,608, 98,304, 4 HOME states, the 384x256 factors). Corpus
// counts are printed as measurements rather than pinned, because a corpus change that moves them is
// not a regression in this construction.
//
// RECORDED, the first run (2026-12-22, this clone):
//   mirror-opposite pairs from HOME_DANCERS: 1-5, 2-6, 3-7, 4-8
//   the 2x4 family (2 spot sets)           : 196,608  (= 2 x 384 x 256)  - reproduced
//   the squared-set family (1 spot set)    :  98,304  (= 1 x 384 x 256)  - and 4 HOME states
//   formations.xml                         : 293 names: 2:10, 4:52, 6:1, 8:219, 12:11
//     on the article's two spot sets        : 26 (2x4) + 13 (squared set) = 39 of the 219 eight-dancer
//                                             names, all symmetric; 180 on other spot sets
//     distinct 8-spot sets declared         : 41, ALL four-antipodal-pair capable
//     symmetric states over all 41 families : 41 x 98,304 = 4,030,464
//   engine declared geometries              : 170 (143 at eight dancers, all symmetric)
//   Mainstream state set (scoped)           :  83 ( 56 at eight dancers, all symmetric)
//   shipped FSM asset states                :  68
//   first edges from the home square        : 122 calls the engine OFFERS (legalNext: catalogue + coded moves,
//                                             permission-filtered); 68 end on a declared state, 5 on a symmetric
//                                             spot set nobody declared (a NEW family), 49 off the construction;
//                                             44 declared families. (Before the scoped-name adjudication and the
//                                             legalCalls->legalNext change: 128 legal, 62 / 5 / 61.)
//
// THE CORPUS IS LARGER THAN THE PLAN'S OLDER FIGURES (293 names against 273; 170 geometries against
// 155; 68 asset states against 65) - those came from earlier snapshots, so the pins here are the
// construction's facts and the relationships, never a stale corpus number.
//
// Run: node engine/test/tools/formation-lattice-census.mjs
// ============================================================================================

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

import {
  Sequencer,
  setParser,
  parseFormations,
  completedFormation,
  buildCellLattice,
  HOME_DANCERS,
  LATTICE_OPPOSITE_PAIRS,
  declaredFamilyKeys,
  latticeStateOf,
  latticeEdges,
  makeSquaredSet,
} from '../../dist/index.js';
import { corpusRoot, filesOf, tamsOf } from 'dancing-squared-corpus';

setParser(DOMParser);
const assets = corpusRoot();
const read = (p) => readFileSync(path.join(assets, p), 'utf8');

let failures = 0;
const check = (cond, msg) => {
  console.log(cond ? '  ok   ' + msg : '  FAIL ' + msg);
  if (!cond) failures++;
};

const DEG = Math.PI / 180;
const at = (v) => Math.round(v * 1000) / 1000;
const positionKey = (x, y) => `${at(x)},${at(y)}`;
const degrees = (heading) => at((((heading / DEG) % 360) + 360) % 360);

// ----------------------------------------------------------------------------------------------------
// The spot sets, in the engine's coordinate units. They are the corpus's own: `Ocean Waves RH BGGB`
// sits on the first (formations.xml), `Static Square` / the HOME_DANCERS on the squared set.
// ----------------------------------------------------------------------------------------------------
const SPOTS_2X4_A = [[-2, -3], [-2, -1], [-2, 1], [-2, 3], [2, -3], [2, -1], [2, 1], [2, 3]];
const SPOTS_2X4_B = [[-3, -2], [-1, -2], [1, -2], [3, -2], [-3, 2], [-1, 2], [1, 2], [3, 2]];
const SPOTS_SQUARED = HOME_DANCERS.map((d) => [d.x, d.y]);
const sortedSpots = (spots) => spots.map(([x, y]) => positionKey(x, y)).sort().join(' ');
const FAMILY_SPOTS = new Map([
  [sortedSpots(SPOTS_2X4_A), '2x4 (columns x = +-2)'],
  [sortedSpots(SPOTS_2X4_B), '2x4 (rows y = +-2)'],
  [sortedSpots(SPOTS_SQUARED), 'squared set'],
]);

// ----------------------------------------------------------------------------------------------------
// The construction: labelled dancers, mirror-opposite pairs, four facings, the symmetry rule.
// ----------------------------------------------------------------------------------------------------

/**
 * The four mirror-opposite dancer pairs. THE RULE IS THE LATTICE MODULE'S (`LATTICE_OPPOSITE_PAIRS`, derived there
 * from `HOME_DANCERS`), not a second copy of the derivation - the census and the quantiser have to agree about which
 * dancer is whose mirror opposite or a state recognised by one would not be enumerated by the other.
 */
const oppositePairs = LATTICE_OPPOSITE_PAIRS;

/** The antipodal spot pairs of a spot set (index pairs, in spot order). */
const antipodalSpots = (spots) => {
  const pairs = [];
  const used = new Set();
  for (let i = 0; i < spots.length; i++) {
    if (used.has(i)) continue;
    const j = spots.findIndex(([x, y]) => at(x) === at(-spots[i][0]) && at(y) === at(-spots[i][1]));
    if (j < 0) throw new Error(`spot ${spots[i]} has no antipodal spot in the set`);
    used.add(i);
    used.add(j);
    pairs.push([i, j]);
  }
  return pairs;
};

const permutations4 = [[0, 1, 2, 3], [0, 1, 3, 2], [0, 2, 1, 3], [0, 2, 3, 1], [0, 3, 1, 2], [0, 3, 2, 1],
  [1, 0, 2, 3], [1, 0, 3, 2], [1, 2, 0, 3], [1, 2, 3, 0], [1, 3, 0, 2], [1, 3, 2, 0],
  [2, 0, 1, 3], [2, 0, 3, 1], [2, 1, 0, 3], [2, 1, 3, 0], [2, 3, 0, 1], [2, 3, 1, 0],
  [3, 0, 1, 2], [3, 0, 2, 1], [3, 1, 0, 2], [3, 1, 2, 0], [3, 2, 0, 1], [3, 2, 1, 0]];

/** The canonical key of a labelled board: `id@x,y@deg` per dancer, sorted. Spacing-free on purpose. */
const boardKey = (dancers) => dancers
  .map((d) => `${d.id}@${positionKey(d.x, d.y)}@${degrees(d.heading)}`)
  .sort()
  .join(' ');

/**
 * Every labelled, symmetric state of the given spot sets. A Set, so the count is a uniqueness check
 * rather than an arithmetic claim: 2 spot sets x 4! pair placements x 2^4 orientations x 4^4 facings.
 */
function enumerateFamily(spotSets) {
  const keys = new Set();
  for (const spots of spotSets) {
    const antipodal = antipodalSpots(spots);
    for (const pairToSpot of permutations4) {
      for (let bits = 0; bits < 16; bits++) {
        const spotsOf = oppositePairs.map((_, k) => {
          const [a, b] = antipodal[pairToSpot[k]];
          return bits & (1 << k) ? [spots[b], spots[a]] : [spots[a], spots[b]];
        });
        for (let facing = 0; facing < 256; facing++) {
          const board = [];
          oppositePairs.forEach(([first, second], k) => {
            const heading = ((facing >> (2 * k)) & 3) * 90;
            const [sFirst, sSecond] = spotsOf[k];
            board.push({ id: first, x: sFirst[0], y: sFirst[1], heading: heading * DEG });
            board.push({ id: second, x: sSecond[0], y: sSecond[1], heading: ((heading + 180) % 360) * DEG });
          });
          keys.add(boardKey(board));
        }
      }
    }
  }
  return keys;
}

console.log('== 1. the symmetric-state construction, reproduced ==');
const twoByFour = enumerateFamily([SPOTS_2X4_A, SPOTS_2X4_B]);
const squaredSet = enumerateFamily([SPOTS_SQUARED]);
console.log(`  mirror-opposite dancer pairs (from HOME_DANCERS): ${oppositePairs.map((p) => p.join('-')).join(', ')}`);
console.log(`  labelled assignments per spot set: ${24 * 16} (4! pair placements x 2^4 orientations)`);
console.log(`  facing patterns per spot set     : ${4 ** 4} (4 cardinal facings per pair, the opposite faces the other way)`);
console.log(`  the 2x4 family (2 spot sets)     : ${twoByFour.size}`);
console.log(`  the squared-set family (1 set)   : ${squaredSet.size}`);
check(oppositePairs.length === 4,
  `the home labelling gives four mirror-opposite dancer pairs (${oppositePairs.map((p) => p.join('-')).join(', ')})`);
check(twoByFour.size === 196608,
  `the symmetric 2x4 family is 196,608 states: 2 spot sets x 384 x 256 = ${twoByFour.size}`);
check(squaredSet.size === 98304,
  `the squared-set family is 98,304 states: 1 spot set x 384 x 256 = ${squaredSet.size}`);
check(twoByFour.size === 2 * 384 * 256 && squaredSet.size === 384 * 256,
  'and both counts are exactly the construction\'s factors (nothing dropped, nothing doubled)');

// ----------------------------------------------------------------------------------------------------
// The HOME states: the home square in each of its rotations, partners rotated with it, facing centre.
// ----------------------------------------------------------------------------------------------------
const rotate = (d, quarters) => {
  let { x, y } = d;
  let heading = d.heading;
  for (let k = 0; k < quarters; k++) {
    [x, y] = [-y, x];
    heading += Math.PI / 2;
  }
  return { ...d, x, y, heading };
};
const homeStates = [0, 1, 2, 3].map((q) => HOME_DANCERS.map((d) => rotate(d, q)));
const homeKeys = homeStates.map((dancers) => boardKey(dancers));
const facesCentre = (d) => {
  const radius = Math.hypot(d.x, d.y);
  // The heading vector points toward the origin: dot(heading, -position) > 0 and the angle is cardinal.
  return radius > 0 && Math.cos(d.heading) * -d.x + Math.sin(d.heading) * -d.y > 0
    && (d.heading / DEG) % 90 === 0;
};
console.log('\n== 2. the HOME states: the squared set, any rotation, partners rotated with it ==');
console.log(`  home states: ${homeKeys.length} (${homeStates.map((_, q) => `${q * 90}deg`).join(', ')})`);
check(new Set(homeKeys).size === 4, 'four distinct home states (the four rotations of the labelled home square)');
check(homeStates.every((dancers) => dancers.every(facesCentre)),
  'every dancer in every home state faces the centre, along a cardinal direction');
check(homeStates.every((dancers) => squaredSet.has(boardKey(dancers))),
  'and all four are states of the squared-set family (partners rotate with their dancers)');

// ----------------------------------------------------------------------------------------------------
// Where the corpus's named formations sit.
// ----------------------------------------------------------------------------------------------------
console.log('\n== 3. where the corpus\'s named formations sit ==');
const named = [...parseFormations(read('formations.xml'))];
const formationRows = named.map(([name, ds]) => {
  const full = completedFormation(ds.map((d) => ({
    x: d.x, y: d.y, heading: d.angleDeg * DEG, gender: d.gender,
  })));
  return { name, full };
});
const familyOf = (dancers) => {
  if (dancers.length !== 8) return 'not eight dancers';
  return FAMILY_SPOTS.get(sortedSpots(dancers.map((d) => [d.x, d.y]))) ?? 'an undeclared spot set';
};
const isSymmetric = (dancers) => dancers.every((d) => dancers.some((e) =>
  at(e.x) === at(-d.x) && at(e.y) === at(-d.y) && Math.abs(degrees(e.heading - d.heading) - 180) < 0.5));
const sizeCounts = new Map();
const familyCounts = new Map();
let symmetricOnFamily = 0;
let namedOnFamily = 0;
for (const { full } of formationRows) {
  sizeCounts.set(full.length, (sizeCounts.get(full.length) ?? 0) + 1);
  const kind = familyOf(full);
  familyCounts.set(kind, (familyCounts.get(kind) ?? 0) + 1);
  if (kind !== 'an undeclared spot set' && kind !== 'not eight dancers') {
    namedOnFamily++;
    if (isSymmetric(full)) symmetricOnFamily++;
  }
}
console.log(`  named formations in formations.xml : ${formationRows.length}, by dancer count: ${[...sizeCounts].sort((a, b) => a[0] - b[0]).map(([n, c]) => `${n}:${c}`).join(', ')}`);
console.log('  classified against the article\'s two spot sets:');
for (const [kind, n] of [...familyCounts].sort((a, b) => b[1] - a[1])) {
  console.log(`    ${String(n).padStart(3)}  ${kind}`);
}
console.log(`  on the two article spot sets: ${namedOnFamily}, of which symmetric (mirror-opposite dancers face opposite): ${symmetricOnFamily}`);
check((familyCounts.get('2x4 (columns x = +-2)') ?? 0) > 0 && (familyCounts.get('squared set') ?? 0) > 0,
  'both spot-set families are real in the corpus (some named formation sits on each)');
check((familyCounts.get('an undeclared spot set') ?? 0) > 0,
  'and the corpus declares 8-dancer formations OUTSIDE the two article spot sets - the lattice is a UNION of spot-set families, not the 2x4 one');

// EVERY DISTINCT 8-SPOT SET the named formations declare, and whether it admits the symmetric construction.
// The article's arithmetic does not depend on which eight spots were chosen ("for any specific 8 spots you
// chose ... the same math would hold"), so any set with four antipodal spot pairs is a family of 98,304.
const spotSetRows = new Map();
for (const { name, full } of formationRows) {
  if (full.length !== 8) continue;
  const key = sortedSpots(full.map((d) => [d.x, d.y]));
  if (!spotSetRows.has(key)) {
    spotSetRows.set(key, {
      spots: full.map((d) => [d.x, d.y]),
      names: [],
      symmetricNames: 0,
    });
  }
  const row = spotSetRows.get(key);
  row.names.push(name);
  if (isSymmetric(full)) row.symmetricNames++;
}
let capableSets = 0;
for (const row of spotSetRows.values()) {
  let pairs = 0;
  try {
    pairs = antipodalSpots(row.spots).length;
  } catch {
    pairs = 0;
  }
  row.capable = pairs === 4;
  if (row.capable) capableSets++;
}
console.log(`  distinct 8-spot sets declared      : ${spotSetRows.size}, of which four-antipodal-pair capable: ${capableSets}`);
const symmetricNamed8 = [...spotSetRows.values()].reduce((sum, row) => sum + row.symmetricNames, 0);
const totalNamed8 = [...spotSetRows.values()].reduce((sum, row) => sum + row.names.length, 0);
console.log(`  named 8-dancer formations that are symmetric (mirror-opposite dancers face opposite): ${symmetricNamed8} of ${totalNamed8}`);
console.log(`  symmetric states if every capable set were a family: ${capableSets} x 98,304 = ${capableSets * 98304}`);
check(symmetricNamed8 === totalNamed8,
  `ALL ${totalNamed8} named 8-dancer formations are symmetric boards - the construction's premise holds for the corpus, not only the 2x4`);
const topSets = [...spotSetRows.values()].sort((a, b) => b.names.length - a.names.length).slice(0, 8);
for (const row of topSets) {
  console.log(`    ${String(row.names.length).padStart(3)} names  capable=${row.capable}  symmetric=${row.symmetricNames}  e.g. ${row.names.slice(0, 2).join(', ')}`);
}
check(capableSets > 2,
  `the corpus alone declares ${capableSets} symmetric-capable 8-spot sets - the 2x4 is one family among many, not the whole state space`);

// ----------------------------------------------------------------------------------------------------
// Where the engine's declared lattice and its Mainstream STATE SET sit.
// ----------------------------------------------------------------------------------------------------
console.log('\n== 4. where the engine\'s own lattice and state set sit ==');
const msFiles = filesOf('ms').filter((f) => f.endsWith('.xml'));
// THE SLICE IS THE CORPUS PACKAGE'S (`tamsOf`), not a hand-written `<tam>` regex: `engine/test/tam-readers.mjs`
// fails when a new file starts slicing the raw text (AGENTS §11.2.12 - one reader, `packages/corpus/blocks.ts`).
const entries = [];
for (const f of msFiles) {
  const byTitle = new Map();
  for (const site of tamsOf('ms', f)) {
    const display = (site.attrs.display ?? '').trim();
    if (display === 'no' || display === 'none') continue;
    const t = site.title || '?';
    byTitle.set(t, [...(byTitle.get(t) ?? []), site.xml]);
  }
  for (const [title, blocks] of byTitle) entries.push({ name: title, xml: `<calls>\n${blocks.join('\n')}\n</calls>` });
}
const seq = new Sequencer(read('moves.xml'), read('formations.xml'), entries);
const declared = buildCellLattice([
  ...seq.library.getUniqueFormations().map((f) => ({ name: f.name, dancers: f.dancers })),
  ...seq.library.allVariantSetups().map((s, i) => ({ name: `@embed#${i}`, dancers: s })),
]);
const scoped = buildCellLattice([
  ...seq.library.referencedFormations().map((f) => ({ name: f.name, dancers: f.dancers })),
  ...seq.library.allVariantSetups().map((s, i) => ({ name: `@embed#${i}`, dancers: s })),
]);
const classify = (geometries) => {
  const counts = new Map();
  let eight = 0;
  let symmetric = 0;
  for (const g of geometries) {
    const kind = familyOf(g.dancers);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (g.dancers.length === 8) {
      eight++;
      if (isSymmetric(g.dancers)) symmetric++;
    }
  }
  return { counts, eight, symmetric };
};
const declaredClass = classify(declared.geometries);
const scopedClass = classify(scoped.geometries);
const asset = JSON.parse(read('fsm-ms.json'));
console.log(`  declared geometries (named + start setups): ${declared.geometries.length} (${declaredClass.eight} at eight dancers, ${declaredClass.symmetric} of those symmetric)`);
for (const [kind, n] of [...declaredClass.counts].sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(3)}  ${kind}`);
console.log(`  Mainstream state set (scoped)            : ${scoped.geometries.length} (${scopedClass.eight} at eight dancers, ${scopedClass.symmetric} of those symmetric)`);
for (const [kind, n] of [...scopedClass.counts].sort((a, b) => b[1] - a[1])) console.log(`    ${String(n).padStart(3)}  ${kind}`);
console.log(`  shipped FSM asset states                 : ${asset.table.states.length}`);
check(declared.geometries.length >= scoped.geometries.length,
  `the declared lattice covers the state set (${declared.geometries.length} >= ${scoped.geometries.length})`);
check(scoped.geometries.length >= asset.table.states.length,
  `the scoped lattice covers the shipped FSM asset (${scoped.geometries.length} >= ${asset.table.states.length})`);
check(Object.keys(asset.table.edges).length === asset.table.states.length,
  'the FSM asset keys one edge list per state');

console.log('\n== 5. the first edges: the calls the engine offers from the home square ==');
{
  // THE QUANTISER on the engine's own boards, through the LATTICE GRAPH's own rule (`latticeEdges` - the engine's
  // `legalNext`: the catalogue's legal calls plus the coded moves that apply, filtered by the level's permission rules)
  // rather than a second enumeration here. Measured in this non-light census because the sweep over the Mainstream
  // catalogue costs seconds.
  const families = declaredFamilyKeys([
    ...seq.library.getUniqueFormations().map((f) => ({ dancers: f.dancers })),
    ...seq.library.allVariantSetups().map((dancers) => ({ dancers })),
  ]);
  const home = makeSquaredSet();
  const startState = latticeStateOf(home, families);
  if (startState === null) throw new Error('the home square is not a lattice state');
  const edges = latticeEdges(seq, startState, families);
  const kinds = { state: 0, 'undeclared-family': 0, 'off-construction': 0 };
  const examples = [];
  for (const edge of edges) {
    kinds[edge.end.kind]++;
    if (edge.end.kind === 'state' && examples.length < 3) {
      examples.push(`${edge.call} -> ${edge.end.state.key.split(' ').slice(0, 2).join(' ')}...`);
    }
  }
  console.log(`  declared spot-set families (Mainstream)  : ${families.size}`);
  console.log(`  the start board is a declared state      : ${startState !== null}`);
  console.log(`  calls the engine offers from home        : ${edges.length}`);
  console.log(`    end on a declared state                : ${kinds.state}`);
  console.log(`    a symmetric state on a NEW family      : ${kinds['undeclared-family']}`);
  console.log(`    off the construction                   : ${kinds['off-construction']}`);
  console.log(`  e.g. ${examples.join(' | ')}`);
  check(startState !== null, 'the engine\'s start board is a declared lattice state (the unrotated home state)');
  check(edges.length > 0 && kinds.state > 0 && kinds['undeclared-family'] + kinds['off-construction'] > 0,
    `the first edges exist: ${kinds.state} of ${edges.length} offered calls from home end on a declared lattice state, ` +
    `${kinds['undeclared-family']} on a new family and ${kinds['off-construction']} off the construction`);
}

console.log('\n== 6. the gap the plan has to cross ==');
console.log('  home (the squared set) is NOT on the 2x4 spot sets, so a map over the 2x4 family alone can never finish a resolve;');
console.log('  the squared-set family (98,304) is the home family, and the 4 rotated home squares are its HOME states.');

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
