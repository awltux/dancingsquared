// ============================================================================================
// THE LATTICE GRAPH CENSUS: the edges from a state, the validity score's separation, and a resolve search.
//
// Phase 2-3 of the FSM-as-authority plan, measured on the engine's own Mainstream vocabulary:
//
//   1. THE EDGES FROM HOME (`latticeEdges`): every call the engine OFFERS from the home square (`legalNext`: the
//      catalogue's legal calls plus the coded moves that apply, filtered by the level's permission rules), classified
//      by its end board - a declared lattice state, a symmetric state on a spot set nobody declared (a NEW family the
//      app may ask the user about), or off the construction. This is the first row of the lazy map. MEASURED after the
//      scoped-name adjudication (`coded-catalogue-divergence.mjs`): 122 offered calls - 68 declared states, 5 new
//      family, 49 off the construction (before it, from `legalCalls` alone: 128 - 62 / 5 / 61).
//   2. THE VALIDITY SCORE (`validityScore`): the "scoring system suggesting validity, but users have the final
//      yes/no veto" asked for. The score must SEPARATE the three kinds, or it is decoration: a declared state scores
//      100, a new-family construction state 85, and an off-construction end must score below both. The per-kind ranges
//      are printed and the separation is a check.
//   3. THE RESOLVE SEARCH (`resolveFrom`): from a state one call away from home, a bounded breadth-first search over
//      declared states finds a path back; it must record, not follow, the ends that are not declared.
//
// COST IS THE POINT OF A BOUND. Expanding one state is `Sequencer.legalNext`/`legalCalls` over the Mainstream
// catalogue; MEASURED 1.5-7.7 s per state under load (~0.7 s warm after the memoisation), so the map is discovered
// lazily, a few states per query, never bulk-built here.
//
// The reachable counts are measurements of THIS corpus snapshot: the harness prints them and pins the relationships
// (kinds sum to the edges; the separation; a path exists), never a count that a corpus change should move silently.
//
// Run: node engine/test/tools/formation-graph-census.mjs
// ============================================================================================

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

import {
  Sequencer,
  setParser,
  makeSquaredSet,
  declaredFamilyKeys,
  latticeStateOf,
  latticeEdges,
  validityScore,
  resolveFrom,
  homeStates,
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
const families = declaredFamilyKeys([
  ...seq.getUniqueFormations(),
  ...seq.allVariantSetups().map((dancers, i) => ({ name: `@embed#${i}`, dancers })),
]);
const home = latticeStateOf(makeSquaredSet(), families);
check(home !== null, 'the start board is a declared lattice state');

console.log('\n== 1. the edges from the home square ==');
const edges = latticeEdges(seq, home, families);
const kinds = { state: 0, 'undeclared-family': 0, 'off-construction': 0 };
for (const e of edges) kinds[e.end.kind]++;
console.log(`  declared families (Mainstream): ${families.size}`);
console.log(`  legal edges from home         : ${edges.length}`);
console.log(`    end on a declared state     : ${kinds.state}`);
console.log(`    a NEW family (construction) : ${kinds['undeclared-family']}`);
console.log(`    off the construction        : ${kinds['off-construction']}`);
check(kinds.state + kinds['undeclared-family'] + kinds['off-construction'] === edges.length,
  'every edge is one of the three kinds');
check(kinds.state > 0 && kinds['undeclared-family'] > 0 && kinds['off-construction'] > 0,
  'all three kinds occur from home: declared edges exist, and there are ends the app will have to ask about');

console.log('\n== 2. the validity score separates the three kinds ==');
const scores = { state: [], 'undeclared-family': [], 'off-construction': [] };
const losses = { state: new Set(), 'undeclared-family': new Set(), 'off-construction': new Set() };
for (const e of edges) {
  const report = validityScore(e.endBoard, families);
  scores[e.end.kind].push(report.score);
  for (const c of report.components) if (c.points < c.max) losses[e.end.kind].add(c.name);
}
for (const kind of Object.keys(scores)) {
  const list = scores[kind];
  console.log(`  ${kind.padEnd(17)} n=${String(list.length).padStart(3)}  score ${Math.min(...list)}..${Math.max(...list)}  loses: ${[...losses[kind]].join(', ') || '(nothing)'}`);
}
const minOf = (k) => Math.min(...scores[k]);
const maxOf = (k) => Math.max(...scores[k]);
check(minOf('state') === 100 && maxOf('state') === 100, 'a declared state scores 100 (nothing it lacks)');
check(minOf('undeclared-family') === 85 && maxOf('undeclared-family') === 85,
  'a new-family construction state scores 85 (only the declared-family component is lost)');
check(maxOf('off-construction') < minOf('undeclared-family') && maxOf('undeclared-family') < minOf('state'),
  `the score SEPARATES the kinds: state ${minOf('state')} > new family ${maxOf('undeclared-family')} > off-construction ${maxOf('off-construction')}`);
check(edges.filter((e) => e.end.kind === 'off-construction').every((e) => validityScore(e.endBoard, families).components
  .some((c) => c.points < c.max && c.name !== 'declared family')),
  'an off-construction end loses a STRUCTURAL component (facings, a mirror pair, the spot set or distinct spots), not merely the family bonus');

console.log('\n== 3. a bounded resolve search from a state one call away from home ==');
// The witness is a declared end that is NOT itself one of the four home states: `Circle Left 1/4 Home` ends ON the
// rotated home square, so it would be a zero-call path. Chosen by call name so the harness is deterministic.
const homeKeys = new Set(homeStates().map((h) => h.key));
const nonHome = edges
  .filter((e) => e.end.kind === 'state' && !homeKeys.has(e.end.state.key))
  .sort((a, b) => a.call.localeCompare(b.call));
console.log(`  declared state ends from home that are NOT home: ${nonHome.length}`);
const near = nonHome[0];
check(near !== undefined, `a non-home declared witness exists${near ? ` (${near.call})` : ''}`);
if (near !== undefined) {
  const t0 = Date.now();
  const result = resolveFrom(seq, near.end.state, families, { maxCalls: 2, maxStates: 4 });
  console.log(`  from "${near.call}": found=${result.found} calls=[${result.calls.join(', ')}] visited=${result.visited} expanded=${result.expanded} pending=${result.pending.length} (${Date.now() - t0} ms)`);
  check(result.found && result.calls.length > 0 && result.calls.length <= 2,
    `a path back to a HOME state was found in ${result.calls.length} call(s): ${result.calls.join(', ')}`);
  check(result.states.length === result.calls.length + 1, 'the path names every state it passes through');
  check(homeKeys.has(result.states[result.states.length - 1].key),
    'and lands on one of the four HOME states');
  check(result.pending.length > 0 && result.pending.every((p) => p.kind !== 'state'),
    `the search recorded ${result.pending.length} undeclared end(s) instead of following them (the "is this valid?" list)`);
  const instant = resolveFrom(seq, home, families, { maxCalls: 2, maxStates: 4 });
  check(instant.found && instant.calls.length === 0 && instant.expanded === 0,
    'and starting AT home is a zero-call path, with no state expanded');
}

console.log('\n== 4. the matcher\'s memoised signature changes no answer ==');
{
  // The legality sweep was profiled on this census (see `match.ts`'s `distanceSignature`): memoising the sorted pairwise
  // distances on the exact positions and the call-name suggestions made `legalCalls` cheaper. These two checks are the
  // contract of that memo: a repeated sweep over the same board is identical, and a board whose ARRAY ORDER changed -
  // same positions - gives the same calls. A wrong key or a leaky cache fails the second before the first.
  const names = edges.map((e) => e.call).sort().join('|');
  const repeated = seq.legalNext(home).map((c) => c).sort().join('|');
  check(repeated === names, `a repeated sweep over the same board offers the same calls (${edges.length} names)`);
  const reversed = { dancers: [...home.dancers].reverse() };
  const shuffled = seq.legalNext(reversed).map((c) => c).sort().join('|');
  check(shuffled === names, 'the same board in reversed dancer order offers the same calls (the signature memo is order-independent)');
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
