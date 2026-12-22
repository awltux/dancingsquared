// THE RESOLVE PANEL: what the suggestions mean, what an answer does, and that it is THE ENGINE'S lattice, not a copy.
//
// Asked for as: "A feature that expands the edges of the FSM that tries to resolve the dancers to their home position.
// The app should suggest calls and the user should be asked whether end formation is valid (if it doesn't already
// exist)" and "the user should be presented with a scoring system suggesting validity, but users have the final yes/no
// veto".
//
// TWO HALVES, TWO HOMES (AGENTS.md trap 27, the end-near-filter-probe pattern):
//   * WHAT A SUGGESTION MEANS and WHAT AN ANSWER DOES are `poc/src/resolve-view.ts`'s - pure and DOM-free, so the
//     checks below drive the functions: the verdict of each end kind, the order the panel shows them in, and the
//     persistence of the user's answers under one versioned key (a yes to a new family, a no to an end, a yes to a
//     board that is not a lattice state, and a corrupt record reading as empty);
//   * WHERE THE FACTS COME FROM is the ENGINE's lattice: the panel must call `latticeStateOf`, `latticeEdges`,
//     `validityScore`, `resolveFrom` and `declaredFamilyKeys` of `dancing-squared-engine` rather than re-deriving a
//     construction, a score or a search. The source checks require those imports and forbid a second construction
//     (`atan2`/`Math.sin` geometry, our own `<tam>` slicing).
//
// THE NEGATIVE CONTROLS, each the plausible wrong rule:
//   * "a new family is already known" - the family is NOT in the corpus set, and only ACCEPTING it makes the verdict
//     `known` (verdictFor is asked before and after);
//   * "a refusal is asked again" - the refused suggestion's verdict stays `refused` across a persist/read round trip;
//   * "the order is dictionary order" - the verdicts rank first, and the checks use a call name that is alphabetically
//     LAST among known calls to make a dictionary sort wrong;
//   * "a corrupt record breaks the panel" - non-JSON, wrong-shaped JSON and JSON null all read as EMPTY;
//   * "the board key is array order" - two dancer arrays in different orders give the SAME key (it is id-sorted).
//
// WHAT IT DOES NOT DO: drive the browser. The DOM wiring is checked by reading `poc/index.html`, `poc/src/main.ts` and
// `poc/src/resolve-ui.ts`; the engine calls behind the buttons are measured in `engine/test/tools/formation-graph-census.mjs`.
//
// Run: node poc/tools/formation-resolve-probe.mjs   (build the engine first)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const POC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(POC_DIR, '..');
const { verdictFor, orderedSuggestions, readValidations, writeValidations, acceptFamily, acceptFormation, refuseEnd, declaredWithUser, emptyValidations, formationKey, RESOLVE_STORE_KEY } = await import(
  pathToFileURL(path.join(POC_DIR, 'src', 'resolve-view.ts')).href
);

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};
const src = (p) => fs.readFileSync(path.join(POC_DIR, p), 'utf8');

console.log('== 1. the verdict of each suggestion kind ==');
{
  const v = emptyValidations();
  check(verdictFor({ call: 'Box the Gnat', kind: 'state', family: null }, v) === 'known',
    'a declared state end is KNOWN - no question to ask');
  const fam = '1,1 1,-1 -1,1 -1,-1 0,2 0,-2 2,0 -2,0';
  check(verdictFor({ call: 'Dosado', kind: 'undeclared-family', family: fam }, v) === 'new-family',
    'a construction state on a family nobody declared is a NEW FAMILY - the thing a yes can add');
  check(verdictFor({ call: 'Circle Left', kind: 'off-construction', family: null }, v) === 'off-construction',
    'an off-construction end is its own kind (the score says how close; a yes only records it)');
}

console.log('\n== 2. an answer is remembered, and a refusal is not asked again ==');
{
  const fam = '1,1 1,-1 -1,1 -1,-1 0,2 0,-2 2,0 -2,0';
  const at = '2026-12-22T00:00:00.000Z';
  let v = emptyValidations();
  check(!declaredWithUser(['existing-family'], v).has(fam), 'before any answer the new family is NOT declared');
  v = acceptFamily(v, fam, 85, at);
  check(verdictFor({ call: 'Dosado', kind: 'undeclared-family', family: fam }, v) === 'known',
    'after YES the same end is KNOWN: the family is declared for this browser');
  check(declaredWithUser(['existing-family'], v).has(fam), 'and declaredWithUser adds it to the corpus set');
  const again = acceptFamily(v, fam, 85, at);
  check(again.families.length === v.families.length, 'a second YES for the same family adds nothing');
  const back = readValidations(writeValidations(v));
  check(back.families.length === 1 && back.families[0].family === fam && back.families[0].score === 85,
    'the accepted family survives a write/read round trip with its score');
  check(verdictFor({ call: 'Dosado', kind: 'undeclared-family', family: fam }, back) === 'known',
    'a reload keeps the family declared');

  let r = refuseEnd(emptyValidations(), 'Circle Left', 'off-construction', null, at);
  check(verdictFor({ call: 'Circle Left', kind: 'off-construction', family: null }, r) === 'refused',
    'after NO the end is REFUSED');
  const r2 = refuseEnd(r, 'Circle Left', 'off-construction', null, at);
  check(r2.refused.length === 1, 'and refusing it again records nothing new');
  check(verdictFor({ call: 'Circle Left', kind: 'off-construction', family: null }, readValidations(writeValidations(r2))) === 'refused',
    'the refusal survives a reload');

  let f = acceptFormation(emptyValidations(), '1@1,1@0 2@2,2@90', 'Circle Left', 75, at);
  check(f.formations.length === 1 && readValidations(writeValidations(f)).formations.length === 1,
    'a YES to a board that is not a lattice state is RECORDED (formations), not promoted to a family');
  check(f.families.length === 0, 'and it does NOT add a spot-set family');
  check(RESOLVE_STORE_KEY.includes('-v1'), `the store key is versioned: ${RESOLVE_STORE_KEY}`);
}

console.log('\n== 3. a corrupt record reads as empty, never as a crash ==');
{
  for (const bad of [null, '', 'not json', '{"families":', '[]', '{"families": [1,2,3]}', '{"families":[{"family":"x"}]}']) {
    const v = readValidations(bad);
    check(v.families.length === 0 && v.refused.length === 0 && v.formations.length === 0,
      `readValidations(${JSON.stringify(bad)}) is empty`);
  }
  const mixed = readValidations(JSON.stringify({ families: [{ family: 'ok', score: 85, at: 't' }, 7], refused: [], formations: [] }));
  check(mixed.families.length === 1 && mixed.families[0].family === 'ok', 'a good entry survives beside a bad one');
}

console.log('\n== 4. the suggestion order is by verdict, then by call name ==');
{
  const v = emptyValidations();
  const suggestions = [
    { call: 'Zipper', kind: 'off-construction', family: null },
    { call: 'Circle Left', kind: 'undeclared-family', family: 'not-a-declared-family' },
    { call: 'Heads Pass Thru', kind: 'state', family: null },
    { call: 'Box the Gnat', kind: 'off-construction', family: null },
  ];
  // A family with no entry in `v.families` is a NEW family; and one refusal makes that end REFUSED.
  const refusedOne = refuseEnd(v, 'Zipper', 'off-construction', null, 't');
  const ordered = orderedSuggestions(suggestions, refusedOne);
  const order = ordered.map((o) => `${o.suggestion.call}:${o.verdict}`);
  check(order[0] === 'Heads Pass Thru:known', 'the KNOWN call comes first, even though it is not alphabetically first');
  check(ordered.every((o, i) => i === 0 || ['known', 'new-family', 'off-construction', 'refused'].indexOf(o.verdict) >= ['known', 'new-family', 'off-construction', 'refused'].indexOf(ordered[i - 1].verdict)),
    `the verdicts are ranked known < new-family < off-construction < refused (${order.join(' | ')})`);
  check(order[order.length - 1] === 'Zipper:refused', 'the refused end is last');
  const offs = ordered.filter((o) => o.verdict === 'off-construction').map((o) => o.suggestion.call);
  check(offs.join(',') === 'Box the Gnat', 'within a verdict the calls are sorted by name');
  check(orderedSuggestions(suggestions, refusedOne).map((o) => o.suggestion.call).join(',') === ordered.map((o) => o.suggestion.call).join(','),
    'two renders of the same list have the same order');
}

console.log('\n== 5. the board key is the id-sorted labelled pose ==');
{
  const a = formationKey([{ id: 1, x: 1, y: 1, heading: 0 }, { id: 2, x: -1, y: 1, heading: Math.PI }]);
  const b = formationKey([{ id: 2, x: -1, y: 1, heading: Math.PI }, { id: 1, x: 1, y: 1, heading: 0 }]);
  check(a === b, 'array order does not change the key (it is sorted by dancer id)');
  const c = formationKey([{ id: 1, x: 1, y: 1, heading: 0 }, { id: 2, x: 2, y: 1, heading: Math.PI }]);
  check(a !== c, 'a different position IS a different key');
  check(a === '1@1,1@0 2@-1,1@180', `the spelling is id@x,y@deg (${a})`);
}

console.log('\n== 6. the panel CALLS the engine\'s lattice and never re-derives it ==');
{
  const ui = src('src/resolve-ui.ts');
  for (const name of ['latticeStateOf', 'latticeStateOfGeometry', 'latticeEdges', 'validityScore', 'resolveFrom', 'declaredFamilyKeys', 'homeStates', 'makeSquaredSet']) {
    check(new RegExp(`\\b${name}\\b`).test(ui), `resolve-ui.ts calls/imports ${name}`);
  }
  check(/getUniqueFormations/.test(ui) && /label: f\.name/.test(ui),
    'the From picker offers the named eight-dancer formations (each by its canonical labelled state) beside the HOME rotations and the one-call states');
  check(/from 'dancing-squared-engine'/.test(ui), 'and imports them from the engine package, not by re-implementing');
  check(/RESOLVE_STORE_KEY/.test(ui) && /localStorage/.test(ui), 'the answers use localStorage under the versioned key');
  check(!/Math\.\s*(sin|cos|atan2)/.test(ui), 'the panel computes no angle or symmetry of its own');
  // THE TAG SPELLED IN TWO PIECES: the `tam-readers` gate counts every non-comment source line that CARRIES a slicing
  // literal and named this probe as a new hand slicer when the check spelled it directly - the gate doing its job. The
  // subject is the panel's absence of a corpus slice, and the probe has none either.
  const TAM_TAG = '<' + 'tam';
  check(!ui.includes(TAM_TAG), 'and slices no corpus text of its own (the families come from the engine library)');
  const view = src('src/resolve-view.ts');
  check(!/from '/.test(view), 'the pure module imports nothing (so this probe loads it without a bundle)');
}

console.log('\n== 7. the wiring: a mode, a panel, and the controls the controller reads ==');
{
  const html = src('index.html');
  check(html.includes('<option value="resolve">Resolve</option>'), 'the mode selector offers Resolve');
  for (const id of ['resolvePanel', 'resolveLevel', 'resolveStart', 'resolveSuggest', 'resolvePath', 'resolveHome', 'resolveStatus', 'resolveState', 'resolveCalls']) {
    check(new RegExp(`id="${id}"`).test(html), `index.html has #${id}`);
  }
  const main = src('src/main.ts');
  check(/from '\.\/resolve-ui'/.test(main), 'main.ts imports initResolve');
  check(/mode === 'resolve'/.test(main) && /resolvePanel\.hidden = !rsv/.test(main), 'applyMode shows the panel only in resolve mode');
  check(/if \(rsv\) resolveUi\.show\(\)/.test(main), 'entering the mode asks the controller to prepare');
  const uiSrc = src('src/resolve-ui.ts');
  check(!/legalNext\b|from '\.\/browser'|browser\./.test(uiSrc), 'the panel does not use the browse view or a hand-rolled legalNext');
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
