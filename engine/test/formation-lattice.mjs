// THE FORMATION LATTICE: the state, its key, the HOME states, the quantiser and the declared families.
//
// THE GATE FOR PHASE 1 OF THE FSM-AS-AUTHORITY PLAN (`engine/src/sequencer/lattice.ts`). What it pins:
//   1. the construction's fixed facts: the four mirror-opposite pairs (derived from HOME_DANCERS) and the
//      98,304 states a spot-set family has (384 labelled assignments x 256 facings);
//   2. the four HOME states - the labelled squared set in its four rotations, partners rotated with it,
//      facing the centre - are four distinct states of the squared-set family, and the engine's own start
//      board is the unrotated one;
//   3. the quantiser `latticeStateOf(board)`: it recognises a board by the construction (eight dancers with
//      their home ids, home genders, four cardinal facings, each mirror-opposite pair on antipodal spots
//      facing opposite ways) and returns null for each way a board can fail it; the `families` argument is
//      the finite boundary - a symmetric board on a spot set nobody declared is a state by the construction
//      and NOT a declared state;
//   4. the quantiser on the engine's own vocabulary: the declared families (44 for the Mainstream call set).
//      The first-edge sweep - legal Mainstream calls from home and where they end - is in the non-light
//      `engine/test/tools/formation-lattice-census.mjs`, because `legalCalls` there costs seconds;
//   5. `latticeStateOfGeometry`: an unlabelled named formation gets ONE canonical labelled state (the home
//      geometry is the home state; every other symmetric cardinal geometry pairs its two boy and two girl
//      antipodal dimers onto (1,5)/(3,7) and (2,6)/(4,8) by the smaller spot), measured over the whole
//      named library, with the negative controls (a 45-degree facing, a mixed-gender antipodal pair, a
//      dancer off its antipode).
//
// THE SPECIFICALLY WRONG ANSWERS the negative controls rule out: state = geometry (an unlabelled set of
// spots), which cannot express "home"; state = the board turned 45 degrees (the construction admits only
// the cardinal facings - the census's 4^4); an off-spot-set symmetric board counted as declared.
//
// Run: node engine/test/formation-lattice.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

import {
  Sequencer,
  setParser,
  makeSquaredSet,
  latticeStateOf,
  latticeStateOfGeometry,
  homeStates,
  boardOfLattice,
  declaredFamilyKeys,
  parseFormations,
  completedFormation,
  spotSetKey,
  HOME_DANCERS,
  LATTICE_OPPOSITE_PAIRS,
  LATTICE_STATES_PER_FAMILY,
  normAngle,
} from '../dist/index.js';
import { corpusRoot, filesOf, tamsOf } from 'dancing-squared-corpus';

setParser(DOMParser);
const assets = corpusRoot();
const read = (p) => readFileSync(path.join(assets, p), 'utf8');

let failures = 0;
const check = (cond, msg) => {
  console.log(cond ? '  ok   ' + msg : '  FAIL ' + msg);
  if (!cond) failures++;
};

// The Mainstream catalogue the engine itself would load (`ms` tams, hidden ones skipped - the slicing is the corpus
// package's, as `tam-readers` requires).
const entries = [];
for (const f of filesOf('ms').filter((x) => x.endsWith('.xml'))) {
  const byTitle = new Map();
  for (const site of tamsOf('ms', f)) {
    const display = (site.attrs.display ?? '').trim();
    if (display === 'no' || display === 'none') continue;
    const title = site.title || '?';
    byTitle.set(title, [...(byTitle.get(title) ?? []), site.xml]);
  }
  for (const [title, blocks] of byTitle) entries.push({ name: title, xml: `<calls>\n${blocks.join('\n')}\n</calls>` });
}
const seq = new Sequencer(read('moves.xml'), read('formations.xml'), entries);

console.log('== 1. the construction\'s fixed facts ==');
check(LATTICE_OPPOSITE_PAIRS.map((p) => p.join('-')).join(', ') === '1-5, 2-6, 3-7, 4-8',
  `the mirror-opposite pairs are derived from HOME_DANCERS: ${LATTICE_OPPOSITE_PAIRS.map((p) => p.join('-')).join(', ')}`);
check(LATTICE_STATES_PER_FAMILY === 384 * 256 && LATTICE_STATES_PER_FAMILY === 98304,
  `a spot-set family is 384 x 256 = ${LATTICE_STATES_PER_FAMILY} states`);

console.log('\n== 2. the four HOME states ==');
const homes = homeStates();
check(homes.length === 4, `four home states (${homes.length})`);
check(new Set(homes.map((h) => h.key)).size === 4, 'four DISTINCT keys');
check(new Set(homes.map((h) => h.family)).size === 1 && homes[0].family === spotSetKey(HOME_DANCERS),
  'all four are states of the squared-set family (the home spot set)');
for (let q = 0; q < 4; q++) {
  const back = latticeStateOf(boardOfLattice(homes[q]));
  check(back !== null && back.key === homes[q].key && back.family === homes[q].family,
    `rotation ${q * 90} deg round-trips through boardOfLattice -> latticeStateOf`);
}
check(homes.every((h) => h.dancers.every((d) => Math.cos(d.heading) * -d.x + Math.sin(d.heading) * -d.y > 0)),
  'every dancer in every home state faces the centre');
// "any rotation and with partners rotated": each rotation quarter-turns every home POSE (position AND heading).
const quarter = { x: (x, y) => [-y, x], heading: (h) => h + Math.PI / 2 };
const rotatedOk = homes.every((h, q) => h.dancers.every((d) => {
  let x = HOME_DANCERS.find((u) => u.id === d.id).x;
  let y = HOME_DANCERS.find((u) => u.id === d.id).y;
  let heading = HOME_DANCERS.find((u) => u.id === d.id).heading;
  for (let k = 0; k < q; k++) {
    [x, y] = quarter.x(x, y);
    heading = quarter.heading(heading);
  }
  return Math.abs(d.x - x) < 1e-9 && Math.abs(d.y - y) < 1e-9 && Math.abs(normAngle(d.heading - heading)) < 1e-9;
}));
check(rotatedOk, 'each home state is the home square rotated a quarter turn, partners and facings rotating with it');
const start = latticeStateOf(makeSquaredSet());
check(start !== null && start.key === homes[0].key, 'the engine\'s own start board IS the unrotated home state');

console.log('\n== 3. the quantiser ==');
const families = declaredFamilyKeys([
  ...seq.getUniqueFormations(),
  ...seq.allVariantSetups().map((dancers, i) => ({ name: `@embed#${i}`, dancers })),
]);
console.log(`  declared spot-set families (Mainstream vocabulary): ${families.size}`);
check(families.size > 2, `the corpus declares more than two families (${families.size})`);
check(families.has(homes[0].family), 'the squared-set family is one of the declared families');
const viaFamilies = latticeStateOf(makeSquaredSet(), families);
check(viaFamilies !== null && viaFamilies.key === homes[0].key, 'the start board is a DECLARED state');

// A SYMMETRIC BOARD ON A SPOT SET NOBODY DECLARED: scaled to half size the construction still holds (pairs antipodal,
// facings opposite) but the family is not declared. Without `families` it is a state; with them it is not.
const scaled = { dancers: makeSquaredSet().dancers.map((d) => ({ ...d, x: d.x * 0.5, y: d.y * 0.5 })) };
check(latticeStateOf(scaled) !== null && latticeStateOf(scaled, families) === null,
  'a symmetric board on an undeclared spot set is a state by the construction and NOT a declared family state - `families` is the finite boundary');

const mutate = (fn) => {
  const b = { dancers: makeSquaredSet().dancers.map((d) => ({ ...d })) };
  fn(b);
  return latticeStateOf(b);
};
check(mutate((b) => { b.dancers[0].heading += Math.PI / 4; }) === null,
  'NEGATIVE CONTROL: a 45-degree facing is NOT a lattice state (only the four cardinal facings are in the construction)');
check(mutate((b) => { b.dancers[0].x += 0.5; }) === null,
  'NEGATIVE CONTROL: a dancer off its mirror-opposite spot is NOT a state');
check(mutate((b) => { b.dancers[0].gender = 'girl'; }) === null,
  'NEGATIVE CONTROL: a dancer with the wrong home gender is NOT a state (the arrangement is part of the labelled state)');
check(mutate((b) => { b.dancers[1].id = 1; }) === null,
  'NEGATIVE CONTROL: a duplicate id is NOT a state');
check(mutate((b) => { b.dancers.pop(); }) === null,
  'NEGATIVE CONTROL: seven dancers are NOT a state');
// TWO PAIRS ON THE SAME TWO SPOTS: pair 2-6 moved onto pair 1-5's spots, still antipodal and opposite-facing. That is
// two dancers on one spot and two empty spots - the case `Box the Gnat` from home was measured to end in.
check(mutate((b) => {
  const one = b.dancers.find((d) => d.id === 1);
  const five = b.dancers.find((d) => d.id === 5);
  const two = b.dancers.find((d) => d.id === 2);
  const six = b.dancers.find((d) => d.id === 6);
  [two.x, two.y, two.heading] = [one.x, one.y, one.heading];
  [six.x, six.y, six.heading] = [five.x, five.y, five.heading];
}) === null, 'NEGATIVE CONTROL: two mirror pairs on the SAME antipodal spots are NOT a state (the eight spots must be distinct)');
const swapped = { dancers: makeSquaredSet().dancers.map((d) => ({ ...d })) };
{
  const a = swapped.dancers.find((d) => d.id === 1);
  const b = swapped.dancers.find((d) => d.id === 5);
  [a.x, a.y, a.heading, b.x, b.y, b.heading] = [b.x, b.y, b.heading, a.x, a.y, a.heading];
}
const swapState = latticeStateOf(swapped);
check(swapState !== null && swapState.key !== homes[0].key,
  'and swapping the two dancers of a mirror-opposite pair is another VALID state, with another key - the state is LABELLED, not the geometry');

console.log('\n== 4. a named formation becomes a canonical labelled state (the "any formation" start) ==');
{
  const asGeometry = (dancers) => dancers.map((d) => ({ x: d.x, y: d.y, heading: d.heading, gender: d.gender }));
  // THE HOME GEOMETRY IS THE HOME STATE - the engine's own identity rule reads home labels off a squared set.
  const homeGeometry = latticeStateOfGeometry(asGeometry(homes[0].dancers));
  check(homeGeometry !== null && homeGeometry.key === homes[0].key,
    'the home geometry labels to the unrotated HOME state');
  // A NAMED CORPUS FORMATION: Ocean Waves RH BGGB is a symmetric 2x4 board with cardinal facings.
  const named = [...parseFormations(read('formations.xml'))];
  const wave = named.find(([name]) => name === 'Ocean Waves RH BGGB');
  check(wave !== undefined, 'the corpus still names Ocean Waves RH BGGB');
  if (wave !== undefined) {
    const full = completedFormation(wave[1].map((d) => ({ x: d.x, y: d.y, heading: (d.angleDeg * Math.PI) / 180, gender: d.gender })));
    const s1 = latticeStateOfGeometry(full);
    const s2 = latticeStateOfGeometry([...full].reverse());
    check(s1 !== null && s2 !== null && s1.key === s2.key,
      'the same named geometry labels to the same state whatever the array order');
    check(s1 !== null && latticeStateOf(boardOfLattice(s1))?.key === s1.key,
      'and the canonical labelling is a state the quantiser takes back to the same key');
    // NEGATIVE CONTROLS on the labelling rule.
    const turned = full.map((d) => ({ ...d, heading: d.heading + Math.PI / 4 }));
    check(latticeStateOfGeometry(turned) === null,
      'NEGATIVE CONTROL: a 45-degree facing gives no state - a diagonal-facing formation is outside the construction');
    const mixed = full.map((d, i) => (i === 0 ? { ...d, gender: 'girl' } : d));
    check(latticeStateOfGeometry(mixed) === null,
      'NEGATIVE CONTROL: an antipodal pair of mixed genders gives no state');
    const off = full.map((d, i) => (i === 0 ? { ...d, x: d.x + 0.5 } : d));
    check(latticeStateOfGeometry(off) === null,
      'NEGATIVE CONTROL: a dancer off its antipodal spot gives no state');
  }
  // THE WHOLE NAMED LIBRARY: how many eight-dancer names the corpus carries and how many label. The two numbers are
  // printed; the check is the partitioning, not a corpus count that growth would move silently.
  let eight = 0;
  let labelled = 0;
  let unlabelled = 0;
  for (const [, ds] of named) {
    const full = completedFormation(ds.map((d) => ({ x: d.x, y: d.y, heading: (d.angleDeg * Math.PI) / 180, gender: d.gender })));
    if (full.length !== 8) continue;
    eight++;
    if (latticeStateOfGeometry(full) !== null) labelled++;
    else unlabelled++;
  }
  console.log(`  ${eight} named eight-dancer formations: ${labelled} label to a lattice state, ${unlabelled} do not`);
  check(eight > 0 && labelled > 0 && unlabelled > 0 && labelled + unlabelled === eight,
    `every named eight-dancer formation is classified: ${labelled} labelled, ${unlabelled} outside the cardinal-facings construction`);
}

// The first-edge sweep (legal Mainstream calls from the home square and where they end) lives in the non-light
// `engine/test/tools/formation-lattice-census.mjs`: `legalCalls` over the 291-tam Mainstream catalogue costs seconds,
// and this gate is in the light tier.

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
