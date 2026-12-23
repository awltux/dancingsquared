// CODED-FIRST vs CATALOGUE: the two applications the engine has of ONE call name, and where they disagree.
//
// THE RECORDED OPEN ITEM (PLAN.md, Phase G): "the coded-first dispatch and the catalogue disagree on where a call
// lands - 61 edges land somewhere `knownFormation` cannot name, 12 of them coded calls and the rest names like
// `Boys Trade` / `Girls Run` / `Centers Run` that exist in BOTH vocabularies." The FSM table deliberately used the
// application that ADMITTED each edge (`applicator.applyToBoard` for a catalogue call, the coded rule for a coded one)
// rather than the sequencer's coded-first dispatch. This tool diagnoses the divergence on its own, and PINS THE
// ADJUDICATION that followed from it.
//
// THE ADJUDICATION, measured first on this same tool (64-board sample): 513 selection-scoped coded calls admitted by
// `legalCalls`; catalogue and play path agreed on 439, DISAGREED on 62 (Girls Run x15, Boys Run x12, Centers Trade x9,
// Boys Trade x9, Girls Trade x8, Couples Trade x7, Centers Run x2), one side refused on 12. The corpus's own marker
// separates them: of the 15 catalogue titles that are a selection + a coded base, NINE have only `sequencer="no"` demo
// authorings (the Run, Trade and Fold families the reference implements in code) and SIX have eligible authorings.
// A demo matched by geometry can move the wrong group - `Boys Trade` from Ocean Waves matched the demo
// `from="Waves, Boys in Center"` and moved the four GIRLS - so a demo-only scoped name keeps the coded rule, while a
// scoped name WITH an eligible authoring is choreography and is served by its authored tam where the tam admits the
// board. `tryCodedMove` implements exactly that (`Couples Trade`'s 7 divergences close; the demo-only nine do not).
// Whole-board coded names the catalogue also admits keep the recorded agreement gate (`apply-source.ts`: the tam wins
// where the two agree; the rule keeps the rest, because the rule was shipped to fix tam defects) - printed, NOT closed.
//
// WHAT THE FSM TABLE DOES ABOUT IT. The table's `enumerable()` now applies a call through the SEQUENCER's own
// `applyToBoard` (the play path) instead of `applicator.applyToBoard`, so the table records the application the
// sequencer performs: the eligible-tam ends, the coded ends for the demo-only names, and the rule's ends for the
// whole-board disagreements - one authority, the play path, for the edges the app shows and the edges it plays.
//
// WHY THE LATTICE CARES. `latticeEdges` offers the engine's `legalNext` list (the catalogue's legal calls + the coded
// moves that apply, filtered by the level's permission rules) and ends each edge through `Sequencer.applyToBoard`;
// with the adjudication the admission and the end come from the SAME application for every name the catalogue admits.
//
// WHAT THIS MEASURES, on a fixed board sample (the home square and the declared states one call from home):
//   1. for every legal call that is a SELECTION of a coded move: the catalogue end (`applicator.applyToBoard`) and the
//      play end (`Sequencer.applyToBoard`) - both legal? same board (1e-6)? and what each board is (a named formation,
//      a lattice state, named by the lattice's family key); the scoped divergence must be ZERO;
//   2. the same for WHOLE-BOARD coded names the catalogue also admits - printed, the recorded gate keeps them;
//   3. the coded-only admission gap: selection calls the play path accepts that `legalCalls` never admits - the
//      extension, not a divergence.
//
// Run: node engine/test/tools/coded-catalogue-divergence.mjs   (engine must be built; ~1.5 min)
// TIER: tools (non-light) - the measurement of the adjudication.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';

import * as engine from '../../dist/index.js';
import { CallLibrary } from '../../dist/sequencer/library.js';
import { FormationMatcher } from '../../dist/sequencer/matcher.js';
import { CallApplicator } from '../../dist/sequencer/applicator.js';
import { Grouping } from '../../dist/sequencer/grouping.js';
import { SequencerConfig } from '../../dist/sequencer/config.js';
import { buildCatalog, makeSequencer, CATALOG_MATCH_MARGIN } from '../../../poc-teacher/src/catalog.ts';
import { corpusRoot, filesRecord } from 'dancing-squared-corpus';

engine.setParser(DOMParser);
const assets = corpusRoot();
const read = (p) => readFileSync(path.join(assets, p), 'utf8');
const moves = read('moves.xml');
const formations = read('formations.xml');
const catalog = buildCatalog(filesRecord('ms'));
const seq = makeSequencer(moves, formations, catalog);

// THE CATALOGUE-ONLY STACK: the same library registration and margin, without the Sequencer's coded interception.
const lib = new CallLibrary(moves, formations);
for (const c of catalog) lib.register(c.title, c.xml);
const cfg = new SequencerConfig();
cfg.matchMargin = CATALOG_MATCH_MARGIN;
const matcher = new FormationMatcher(lib, cfg);
const applicator = new CallApplicator(lib, matcher, cfg);
const grouping = new Grouping(applicator);
applicator.setSelectionResolver((board, selection) => grouping.resolveSelection(board, selection));

let failures = 0;
const check = (cond, msg) => {
  console.log(cond ? '  ok   ' + msg : '  FAIL ' + msg);
  if (!cond) failures++;
};
const describe = (board) => {
  const named = seq.knownFormation(board) ?? null;
  const st = engine.latticeStateOf(board);
  return `${named ?? '(unnamed)'} [${st ? `lattice state, family ${st.family.split(' ').length} spots` : 'off the construction'}]`;
};

console.log('== the board sample ==');
const families = engine.declaredFamilyKeys([
  ...seq.getUniqueFormations(),
  ...seq.allVariantSetups().map((dancers, i) => ({ name: `@embed#${i}`, dancers })),
]);
const home = engine.latticeStateOf(engine.makeSquaredSet(), families);
if (!home) throw new Error('the home square is not a lattice state');
const edges = engine.latticeEdges(seq, home, families);
const boards = [{ label: 'home', board: engine.boardOfLattice(home) }];
for (const e of edges) {
  if (e.end.kind === 'state' && e.end.state !== null) boards.push({ label: `after ${e.call}`, board: engine.boardOfLattice(e.end.state) });
}
console.log(`  ${boards.length} boards: home + ${boards.length - 1} declared states one call from home`);

console.log('\n== 1. selection-scoped coded calls the catalogue admits: catalogue end vs play end ==');
{
  // TWO CLASSES, measured by the corpus's own marker: a scoped name with an ELIGIBLE (non-demo) authoring - the six
  // `sequencer` families - is choreography, and the adjudication serves it from the authored tam where it admits the
  // board; a scoped name whose authorings are ALL demos (`sequencer="no"`: the Run, Trade and Fold families the
  // reference implements in code) keeps the coded rule. The classes are counted apart because their expected
  // answers are OPPOSITE.
  const eligibleOf = (call) => (seq.sequencerVariants(call)?.length ?? 0) > 0;
  const tally = () => ({ considered: 0, agreed: 0, diverged: 0, refusal: 0 });
  const eligible = tally();
  const demoOnly = tally();
  const eligibleByCall = new Map();
  const demoByCall = new Map();
  const examples = [];
  for (const { label, board } of boards) {
    for (const call of seq.legalCalls(board)) {
      const sel = engine.splitSelection(call);
      if (!sel.selection) continue;
      if (!engine.findCodedMove(sel.call)) continue;
      const t = eligibleOf(call) ? eligible : demoOnly;
      const byCall = eligibleOf(call) ? eligibleByCall : demoByCall;
      t.considered++;
      const a = applicator.applyToBoard(board, call);
      const b = seq.applyToBoard(board, call);
      if (!a.legal || !b.legal) {
        t.refusal++;
        continue;
      }
      if (engine.sameBoardById(a.board, b.board, 1e-6)) {
        t.agreed++;
        continue;
      }
      t.diverged++;
      byCall.set(call, (byCall.get(call) ?? 0) + 1);
      if (examples.length < 8) {
        examples.push(`  ${call} (${eligibleOf(call) ? 'eligible authorings' : 'demo-only'})\n      board: ${label} (${describe(board)})\n      catalogue: ${describe(a.board)}\n      play path: ${describe(b.board)}`);
      }
    }
  }
  const byCalls = (m) => [...m].sort((x, y) => y[1] - x[1]).map(([c, n]) => `${c} x${n}`).join(', ') || 'none';
  console.log(`  ELIGIBLE scoped names (choreography): ${eligible.considered} calls - agree ${eligible.agreed}, disagree ${eligible.diverged}, one side refused ${eligible.refusal}`);
  console.log(`    disagreeing: ${byCalls(eligibleByCall)}`);
  console.log(`  DEMO-ONLY scoped names (illustrations): ${demoOnly.considered} calls - agree ${demoOnly.agreed}, disagree ${demoOnly.diverged}, one side refused ${demoOnly.refusal}`);
  console.log(`    the coded rule differs from the demo application on: ${byCalls(demoByCall)}`);
  console.log(examples.length ? '  examples (a disagreement is the EXPECTED state for a demo-only name):\n' + examples.join('\n') : '  no example to show');

  // WHOLE-BOARD coded names the catalogue also admits: the same comparison. The existing rule (`authoredStepWins`:
  // the authored tam wins where the two AGREE) deliberately keeps the rule where they disagree; this counts them.
  let wbConsidered = 0;
  let wbAgreed = 0;
  let wbDiverged = 0;
  let wbRefusal = 0;
  for (const { board } of boards) {
    for (const call of seq.legalCalls(board)) {
      if (engine.splitSelection(call).selection) continue;
      if (!engine.findCodedMove(call)) continue;
      wbConsidered++;
      const a = applicator.applyToBoard(board, call);
      const b = seq.applyToBoard(board, call);
      if (!a.legal || !b.legal) {
        wbRefusal++;
        continue;
      }
      if (engine.sameBoardById(a.board, b.board, 1e-6)) wbAgreed++;
      else wbDiverged++;
    }
  }
  console.log(`  whole-board coded names the catalogue also admits: ${wbConsidered} - agree ${wbAgreed}, disagree ${wbDiverged}, one side refused ${wbRefusal}`);
  check(eligible.considered + demoOnly.considered + wbConsidered > 0, 'the sample contains coded-vs-catalogue pairs (eligible scoped, demo-only scoped, whole-board)');
  check(eligible.considered > 0, `the sample contains eligible scoped names (${eligible.considered} calls)`);
  check(eligible.diverged === 0 && eligible.refusal === 0,
    `THE ELIGIBLE SCOPED NAMES ARE SERVED BY THEIR AUTHORED TAM: every call agrees with the catalogue (${eligible.agreed} of ${eligible.considered})`);
  check(demoOnly.considered > 0, `the sample contains demo-only scoped names (${demoOnly.considered} calls)`);
  check(demoOnly.diverged > 0,
    `THE DEMO-ONLY SCOPED NAMES KEEP THE CODED RULE: the demo application differs on ${demoOnly.diverged} of ${demoOnly.considered} calls - the tams are illustrations (a geometric match can move the wrong group)`);
  check(eligible.agreed + eligible.diverged + eligible.refusal === eligible.considered
    && demoOnly.agreed + demoOnly.diverged + demoOnly.refusal === demoOnly.considered
    && wbAgreed + wbDiverged + wbRefusal === wbConsidered, 'every considered call is agreed, diverged or refused');
  // THE WHOLE-BOARD DISAGREEMENTS ARE KEPT BY THE RECORDED GATE (`authoredStepWins`: the tam wins only where the two
  // AGREE; the rule keeps the rest, because the rule was shipped to fix tam defects - Fan the Top, the Tidal Wave
  // Swing Thru since fixed). They are printed, not closed: pinning them at zero would re-pin a decision nobody took.
  check(wbDiverged > 0,
    `the whole-board rule-vs-tam disagreements remain open as recorded (${wbDiverged} of ${wbConsidered}) - re-measure when they are adjudicated`);
}

console.log('\n== 2. the coded-only admission gap: calls the play path accepts that legalCalls never admits ==');
{
  const groups = ['Heads', 'Sides', 'Boys', 'Girls', 'Centers', 'Ends'];
  const coded = engine.CODED_MOVES.map((m) => m.name);
  let playable = 0;
  let admitted = 0;
  const missing = new Map();
  for (const { board } of boards) {
    const legal = new Set(seq.legalCalls(board));
    for (const base of coded) {
      for (const group of groups) {
        const name = `${group} ${base}`;
        if (seq.hasCall(name)) continue;
        const r = seq.applyToBoard(board, name);
        if (!r.legal) continue;
        playable++;
        if (legal.has(name)) {
          admitted++;
        } else {
          missing.set(name, (missing.get(name) ?? 0) + 1);
        }
      }
    }
  }
  console.log(`  play path accepts "group codedMove" pairs: ${playable}; legalCalls admits ${admitted}; NOT ADMITTED: ${playable - admitted}`);
  console.log(`  the missing names (count of boards): ${[...missing].sort((x, y) => y[1] - x[1]).slice(0, 20).map(([c, n]) => `${c} x${n}`).join(', ') || 'none'}`);
  check(playable >= admitted, 'the admission gap is one-sided (play path >= legalCalls)');
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall checks passed');
process.exit(failures ? 1 : 0);
