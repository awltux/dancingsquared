// Sequencer facade: wires the collaborators (CallLibrary, FormationMatcher,
// CallApplicator, LegalityChecker, SequenceAnalyzer, HomeSolver, Grouping) and
// owns the current board + shared config. Each public method delegates to the
// collaborator that owns that responsibility, so the heavy logic lives in small,
// focused classes instead of one god-class.

import { SequencerConfig, emptySearchStats, type ApplyAsk, type PermissionMode, type SearchStats } from './config.js';
import { CallLibrary } from './library.js';
import { FormationMatcher } from './matcher.js';
import { CallApplicator, type ApplyResult } from './applicator.js';
import { LegalityChecker } from './legality.js';
import { SequenceAnalyzer, type SequenceStop } from './sequence.js';
import { HomeSolver } from './solver.js';
import { Grouping } from './grouping.js';
import { COMBINED_GROUP_NAMES, SUBSET_GROUP_NAMES, splitSelection } from './selection.js';
import { FsmStore, type FsmAmendment } from './fsm-store.js';
import { EXACT_TOL } from '../tolerances.js';
import { type FsmExport } from './fsm-export.js';
import {
  FsmTable,
  type FsmTableEdge,
  type FsmTableData,
  type FsmEndKind,
  type FsmReading,
  type FsmStateInfo,
  FSM_TABLE_SCHEMA_VERSION,
} from './fsm-table.js';
import { makeSquaredSet, cloneBoard } from './board.js';
import { normAngle } from '../moves.js';
import { poseFor } from '../core.js';
import { bodyGap, worstBodyGap, BODY_OVERLAP_EPS, type BodyPair } from './bodies.js';
import {
  evaluatePermissions,
  PERMISSION_RULES,
  type PermissionLevel,
  type PermissionRequest,
  type PermissionResult,
  type PermissionRule,
} from './permissions.js';
import { HOME_DANCERS } from './identity.js';
import { identifyByAssignment } from './identity.js';
import { matchFormations } from './match.js';
import { mul5, dancerMatrix, type Mat5 } from '../matrix.js';
import { DEFAULT_MATCH_MAX, SAME_BOARD_TOL } from './constants.js';
import type { Going } from '../going.js';
import { applyMoveToBoard, applyFaceInOutToBoard, FaceLeft, FaceRight, FaceHalf } from '../moves.js';
import { CODED_MOVE_NAMES, applyCodedMove, applyCodedToSelection, codedMoveApplies, findCodedMove } from './coded-moves.js';
import { authoredStepWins } from './apply-source.js';
import { formationId } from './formation-id.js';
import { setupId } from './setup-id.js';
import type { VirtualOutcome } from './virtual-call.js';
import { composeModuleCall } from './module-call.js';
import type { ModuleCallOutcome } from './module-call.js';
import { analyzeFasr } from './fasr.js';
import { normalisedState, ORIENTATION_STEP } from './fsm.js';
import { STANDARD_FORMATIONS, UNKNOWN_COUPLE, canonicalName } from './constants.js';
import { boardForFasrCode, setupForFormation, FORMATION_LETTER, FORMATIONS_FOR_LETTER } from './alignment.js';
import type { Matchable } from './match.js';
import type { Board, CallStep, Fasr, Module, ModuleStep, RecognizedFormation, SeqDancer, SeqStep, VariantMatch } from './types.js';
import { groupCalls, isGroupStep, stepCall, stepLabel } from './types.js';
import type { LaneRun } from './types.js';
import type { CallBundle } from '../types.js';

export { assignHomeIdentity } from './identity.js';

/**
 * HOW FAR A COMPOSED MODULE'S TRACK MAY LAND FROM THE REPLAY'S BOARD, dancer for dancer.
 *
 * 0.02 IS NOT INVENTED HERE: it is the tolerance `engine/test/anim-convergence.mjs` already accepts between the last
 * frame it draws and the board it is drawn against (`CONVERGE_TOL`), and the reason is the same one — a continuous track
 * against boards the engine SNAPS after every call. MEASURED over the 294-module corpus (`poc/tools/module-call-probe.mjs`):
 * 58 compose, and the worst residue among them is 1.64e-3, so the bound has 12x of headroom over what composes. SEVEN
 * modules land beyond it (the least at 4.2e-2) and are refused — the same snap accumulating further, not a wrong chain —
 * and that is the safe direction: a refused module still plays call by call, where a composition placed 0.04 away from
 * the replay would move the board the next call starts from.
 */
const MODULE_CONVERGE_TOL = 0.02;

export class Sequencer {
  board: Board;

  private readonly config = new SequencerConfig();
  private readonly library: CallLibrary;
  /** Calls the SEQUENCER could not hand to the library at all (unparseable XML). The library's own
   * per-tam failures are separate; `registrationFailures()` merges the two. */
  private readonly registrationErrors: { call: string; reason: string }[] = [];
  private readonly matcher: FormationMatcher;
  private readonly applicator: CallApplicator;
  private readonly legality: LegalityChecker;
  private readonly analyzer: SequenceAnalyzer;
  private readonly solver: HomeSolver;
  private readonly grouping: Grouping;
  private readonly fsmStore: FsmStore;
  private fsmTable: FsmTable | null = null;
  /** `boardIdentity`'s memo, keyed on the board OBJECT. See that method for why it is needed. */
  private readonly boardIdentityCache = new WeakMap<Board, { name: string | null; id: string }>();

  /**
   * A board of identity-tracked dancers, and the calls it can dance.
   *
   * `calls` IS A TITLE -> DOCUMENT LIST, and each entry is registered with `register` — the WHOLE DOCUMENT under that
   * name. That is right when a document IS the call (the POC's pooled per-title blocks, one title per document) and
   * wrong for a catalogue, where a document is a FAMILY of calls: MEASURED, `circle.xml` under one name gave that name
   * **124 tams**, so `Boys Trade` matched `Partner Trade`'s authorings. A catalogue passes whole FILES and must
   * register by title explicitly (`registerByTitle`); `library.ts` sizes the difference at 62 file-keyed names legal
   * 1791 times against 322 title-keyed names legal 4960, with no formation losing one.
   *
   * WHY THIS DEFAULT IS NOT FLIPPED TO `registerByTitle`. MEASURED over the 197 constructions in this tree: 124 pass
   * `callsByTitle(...)`, 17 pass `[]`, 9 pass two arguments, and the rest are literals or variables — and several of
   * the variables are DELIBERATELY file-keyed (`alignment.mjs`, `alignment-boards.mjs`, `all8-formation-map.mjs`,
   * `gender-audit.mjs` register the engine's own templates under their basenames). Under `registerByTitle` those
   * documents would register nothing (no tam's title is a basename), so the flip is a migration with no gain for the
   * callers that are right today. The hazard is stated here, at the point of use, instead: a catalogue registers by
   * title.
   */
  constructor(movesXml: string, formationsXml: string, calls: { name: string; xml: string }[] = []) {
    this.library = new CallLibrary(movesXml, formationsXml);
    this.matcher = new FormationMatcher(this.library, this.config);
    this.applicator = new CallApplicator(this.library, this.matcher, this.config);
    this.grouping = new Grouping(this.applicator);
    this.applicator.setSelectionResolver((board, selection) => this.grouping.resolveSelection(board, selection));
    // THE PERMISSION GATE'S WIRING, the same injection shape and for the same reason. The applicator asks; this
    // class answers with the SAME predicate the picker uses (`permissionFor`), so "the app will not suggest this"
    // and "the engine refuses this" cannot become two different opinions about one call.
    this.applicator.setPermissionResolver((board, ask) => this.permissionAnswer(board, ask));
    // …and the MATCHER asks too, because the candidate filter has to run BEFORE the tie-break: a body the rules refuse
    // must never be the best fit that gets chosen and then replaced. Same predicate, same answer.
    this.matcher.setPermissionResolver((board, ask) => this.permissionAnswer(board, ask));
    this.legality = new LegalityChecker(this.library, this.matcher, this.applicator, this.config);
    this.analyzer = new SequenceAnalyzer(this.library, this.matcher, this.applicator, this.config);
    // The analyzer resolves a SCOPED step against its own subset (see `matchingVariantInfo`), and the
    // Grouping that answers it is built from the applicator - hence the injection rather than a
    // direct reference, the same shape as `setSelectionResolver` above.
    this.analyzer.setSelectionResolver((board, selection) => this.grouping.resolveSelection(board, selection));
    this.solver = new HomeSolver(this.library, this.matcher, this.applicator, this.legality, this.config);
    this.fsmStore = new FsmStore(this.applicator, this.matcher, this.solver);
    this.board = makeSquaredSet();
    for (const c of calls) {
      try {
        this.register(c.name, c.xml);
      } catch (e) {
        // A call whose XML cannot even be PARSED is still skipped rather than crashing the
        // Sequencer, but it is no longer skipped SILENTLY: the reason is recorded so the loss can
        // be seen and asserted. See `CallLibrary.registrationFailures`.
        this.registrationErrors.push({ call: c.name, reason: e instanceof Error ? e.message : String(e) });
      }
    }
    // The body-relative coded calls (pure pivots / re-facings) come from the
    // shared registry, so the analyzer replays and animates them identically.
  }

  /** If `name` is one of the registered geometry-derived calls (the body-relative
   * coded pivots, or a whole-set resolve such as Promenade), return its result:
   * the transformed board when it applies, or the board unchanged plus the reason
   * when it carries a precondition that this board does not meet. Returns null
   * when `name` is not a coded move at all, so the catalogue can handle it. */
  /**
   * THE AUTHORED TAM'S END BOARD for this call and board, or null when no catalog variant applies.
   *
   * The applicator is asked directly, and it is catalogue-only: the coded interception lives in this class, so
   * there is no path from here back into `tryCodedMove`. That is what makes the comparison between the two
   * sources a comparison of two real results rather than of one result and an assumption.
   */
  private authoredEnd(board: Board, call: string): Board | null {
    const r = this.applicator.applyToBoard(board, call);
    return r.legal ? r.board : null;
  }

  /**
   * WHICH SOURCE SERVES THIS STEP - the rule in `apply-source.ts`, asked with both results in hand.
   *
   * TRUE means the authored tam is used, and the only thing that changes is the ROUTE (and the tam's own
   * beats): the two reach the same board, which is the gate. FALSE means the coded rule keeps the step -
   * either it is the only source that reads this board, or the two disagree, which is the `Fan the Top` case
   * the derivation was written to fix.
   *
   * SELECTIONS ARE NOT ASKED. `Heads Swing Thru` is a different question - a scoped variant moves only the
   * named dancers - so the whole-board gate would compare two different motions and answer nonsense. A
   * designator'd step keeps the rule until its own scoped comparison is measured.
   */
  private authoredWins(board: Board, call: string): boolean {
    return authoredStepWins(board, call, () => this.authoredEnd(board, call));
  }

  private tryCodedMove(board: Board, name: string): { board: Board; legal: boolean; reason?: string } | null {
    const sel = splitSelection(name);
    // THE AUTHORED TAM WINS WHERE IT AGREES WITH THE RULE - see `apply-source.ts` for the measurement, the
    // reported "dancers spin" bug it fixes, and the `Fan the Top` case that keeps the gate.
    if (!sel.selection && this.authoredWins(board, sel.call)) return null;
    // SCOPED NAMES: THE AUTHORED TAM IS THE AUTHORITY WHERE THE CATALOGUE HAS AN ELIGIBLE (NON-DEMO) AUTHORING FOR THE
    // NAME AND IT ADMITS THE BOARD - the adjudication of the recorded coded-vs-catalogue divergence, measured by
    // `engine/test/tools/coded-catalogue-divergence.mjs`.
    //
    // MEASURED: 15 catalogue titles are a selection + a coded base. NINE have NO eligible authoring at all - the whole
    // `sequencer="no"` demo families `Boys/Girls/Centers Run`, `Boys/Girls/Centers Trade`, `Boys/Girls Fold` and
    // `Ends Run` (the reference implements Run, Trade and Fold in code). Their tams are ILLUSTRATIONS, and a demo matched
    // by geometry can move the wrong group: `Boys Trade` from Ocean Waves matched the demo `from="Waves, Boys in
    // Center"` and moved the four GIRLS. Those nine keep the coded selection path. The other SIX have eligible
    // authorings (`Couples Trade` 10/10, `Ends Cross Fold` 6/6, `Ends Fold` 6/6, `Ends Trade` 5/6, `Centers Arm Turn
    // 3/4` 1/1, `Heads Forward and Back` 1/1) and they are choreography: the authored tam serves where it admits the
    // board - `Couples Trade`'s 7 divergences on the tool's sample are closed this way.
    //
    // The coded selection path stays as the extension for every board no eligible tam covers (`Heads Step Forward`,
    // `Girls U-Turn Back`, the demo-only nine).
    if (sel.selection && this.library.sequencerVariants(name).length > 0 && this.authoredEnd(board, name) !== null) return null;
    // A MULTIPLE OF A CATALOGUE CALL: "Circulate 2" IS the same call applied twice.
    //
    // All8's own key (abbrlist.htm, read in round 19) defines the notation exactly that way -
    // "Cir2  {designated} Circulate 2 spots (Circulate Twice)" - and CALLERLAB's Circulate Family says
    // "Fractions are proper and occasionally used with calls in the Circulate family". Circulate is
    // authored as TAMS in this catalogue (Box/Centers/Ends/All 8/Split Circulate), not as a rule, so
    // "twice" cannot be composed from geometry - but it CAN be composed from the engine's own reading
    // of the base call, which is what this does, and it is the only reading that keeps the two in step.
    //
    // Guarded exactly like the applicator's scoped path: only when the FULL name is NOT itself a
    // registered call (so `Eight Chain 2`, `Square Thru 2`, `Circulate 1 1/2` and every other real
    // title keep their own authoring) and the base IS one. The selection is carried through both
    // applications, which is what makes `Girls Circulate 2` work: the girls move two positions.
    const multiple = /^(.+) 2$/.exec(sel.call);
    if (multiple && !this.library.hasCall(sel.call) && this.library.hasCall(multiple[1])) {
      const step: string | CallStep = sel.selection ? { selection: sel.selection, call: multiple[1] } : multiple[1];
      let cur = board;
      for (let i = 0; i < 2; i++) {
        const r = this.applicator.applyStep(cur, step);
        if (!r.legal) {
          return { board, legal: false, reason: r.reason ?? `${sel.call} needs two applications of ${multiple[1]}, and the ${i === 0 ? 'first' : 'second'} does not apply` };
        }
        cur = r.board;
      }
      return { board: cur, legal: true };
    }
    // A BOXED call is handled first and on its own, because it is not a whole-board transform and not
    // a selection either: it acts on each box of a named 4-dancer setup, so its `precondition` and
    // `apply` are per BOX and the whole-board reading below must not run. See `CodedMove.boxedBy`.
    const boxed = findCodedMove(sel.call);
    if (boxed?.boxedBy) {
      // A named group is the SUBJECT: `Centers Sweep 1/4` sweeps the box the centres form, and the
      // rest of the board is not part of a box at all. So the tiling runs over the DESIGNATED dancers
      // and the non-designated ones simply do not move - which is also why no "the selection must be
      // whole boxes" test is needed here.
      const ids = sel.selection ? this.grouping.resolveSelection(board, sel.selection) : null;
      const picked = ids ? new Set(ids) : null;
      const subject: Board = picked ? { dancers: board.dancers.filter((d) => picked.has(d.id)) } : board;
      const groups = this.applicator.boxGroups(subject, DEFAULT_MATCH_MAX + this.config.matchMargin);
      if (!groups) {
        return {
          board,
          legal: false,
          reason: `${boxed.name} needs ${picked ? 'the named group' : 'the board'} to divide into facing-couple boxes, and it does not`,
        };
      }
      const moved = new Map<number, typeof board.dancers[number]>();
      for (const g of groups) {
        const box: Board = { dancers: g.map((d) => ({ ...d })) };
        const problem = boxed.precondition?.(box) ?? null;
        if (problem) return { board, legal: false, reason: problem };
        for (const d of boxed.apply(box).dancers) moved.set(d.id, d);
      }
      if (moved.size === 0) {
        return { board, legal: false, reason: `${boxed.name} has no box to act on` };
      }
      const swept: Board = { dancers: board.dancers.map((d) => moved.get(d.id) ?? d) };
      // A BOXED call must leave a BOARD. Neighbouring boxes can overlap once each rotates about its
      // own centre, and this is the only place that can see it - see `sweepCollision`.
      if (boxed.collisionCheck) {
        const problem = boxed.collisionCheck(swept);
        if (problem) return { board, legal: false, reason: problem };
      }
      return { board: swept, legal: true };
    }
    const whole = applyCodedMove(board, name);
    if (whole) {
      // A move that does not apply may DECLINE and let the catalogue try, which is how a call being
      // ported in pieces avoids refusing boards the catalogue still handles correctly (see
      // `CodedMove.catalogueFallback`). Without the flag a refusal is final, as it was before.
      if (!whole.legal && findCodedMove(splitSelection(name).call)?.catalogueFallback) return null;
      return whole;
    }
    // A coded move with a dancer selection, e.g. "Girls U-Turn Back": the selected
    // dancers pivot and everyone else stays put. This has to be handled HERE rather
    // than in the applicator's selection path, because coded moves are per-dancer
    // transforms applied straight from geometry - the applicator matches catalog
    // setups, and the coded table lives in this class. Left to the applicator it
    // fails with "not legal for selected dancers" even though the pivot is trivially
    // well defined for any subset, which is how every "Girls U-Turn Back" line in the
    // published get-out corpus was stopping.
    const sel2 = splitSelection(name);
    if (!sel2.selection) return null;
    const base = findCodedMove(sel2.call);
    if (!base) return null;
    const ids = this.grouping.resolveSelection(board, sel2.selection);
    if (!ids || ids.length === 0) return null;
    // A move that moves NON-designated dancers as well (a Run's walker, a Trade's intervening
    // dancers) has to compute the whole board itself — the whole-board-transform-then-filter
    // trick below would discard the walker's motion and leave two dancers on one spot.
    //
    // THE READING IS `applyCodedToSelection` RATHER THAN WRITTEN OUT HERE, because the applicator's
    // "while" path needs exactly the same three cases for a group whose call is coded, and two copies of
    // "what a coded call means for a named group" would be a way for `Heads Step Forward` to work as a
    // step and not as a group. See there for the three readings.
    return applyCodedToSelection(board, sel2.call, ids);
  }

  // ---- registration & modules ----

  register(name: string, xml: string): void {
    this.library.register(name, xml);
  }

  /** Register `name` from `xml`, taking only the tams that carry it as their title. See `registerByTitle` in
   * `library.ts` for why the grouping lives there and why it is a second entry point rather than the default. */
  registerByTitle(name: string, xml: string): void {
    this.library.registerByTitle(name, xml);
  }

  /** Every call variant the catalogue failed to build, as `{ call, reason }`.
   *
   * The shipped catalogue is NOT clean: some tams name formations that `formations.xml` does not
   * ship (upstream does not ship them either), so this list is non-empty by design. It exists so
   * that the loss is VISIBLE - before, one bad `from=` attribute erased an entire call inside a
   * bare `catch`, and the only symptom was `Unknown call: Ferris Wheel` much later. `verify.mjs`
   * pins the known set, so a NEW loss fails the build. */
  registrationFailures(): { call: string; reason: string }[] {
    return [...this.library.registrationFailures(), ...this.registrationErrors];
  }

  /** Register a user module. THROWS if the name is already a CALL - a module resolves before a call in
   *  `flatten`, so the name would be taken over and the call left unappliable. See
   *  `CallLibrary.registerModule` for the measurement, and for what a declared `start`/`end` does. */
  registerModule(name: string, calls: ModuleStep[], boards: { start?: readonly Matchable[]; end?: readonly Matchable[] } = {}): void {
    this.library.registerModule(name, calls, boards);
  }

  /** The board a module declared as its start, or null when it declared none (which is NOT "home" - see
   *  `CallLibrary.moduleStart`). */
  moduleStart(name: string): Matchable[] | null {
    return this.library.moduleStart(name);
  }

  /** The board a module declared as its end, or null. The replay stays authoritative; this is what a consumer asks
   *  "what may follow this module" from. */
  moduleEnd(name: string): Matchable[] | null {
    return this.library.moduleEnd(name);
  }

  /** Drop a USER module again, so the picker stops offering it. See `CallLibrary.unregisterModule` for
   *  why this is a `delete` rather than a library rebuild - a rebuild clears the caller's sequence. */
  unregisterModule(name: string): void {
    this.library.unregisterModule(name);
  }

  listModules(): string[] {
    return this.library.listModules();
  }

  isModule(name: string): boolean {
    return this.library.isModule(name);
  }

  getModules(): Module[] {
    return this.library.getModules();
  }

  flatten(sequence: ModuleStep[]): ModuleStep[] {
    return this.library.flatten(sequence);
  }

  // ---- tuning (delegates to the shared config) ----

  setMatchMargin(margin: number): void {
    this.config.matchMargin = margin;
  }

  setRebaseFactor(factor: number): void {
    this.config.rebaseFactor = Math.max(0, Math.min(1, factor));
  }

  setSnapMaxError(error: number): void {
    this.config.snapMaxError = Math.max(0, error);
  }

  setSelectionMode(mode: 'best' | 'probabilistic'): void {
    this.config.selectionMode = mode;
  }

  setRandomSource(fn: () => number): void {
    this.config.rand = fn;
  }

  setUseEquivalents(on: boolean): void {
    this.config.useEquivalents = on;
  }

  setUseCollapsedModules(on: boolean): void {
    this.config.useCollapsedModules = on;
  }

  /**
   * How the engine treats a call whose motion walks two dancers' bodies through each other.
   *
   * `'report'` (the default) detects it and records `bodyCollision` on the apply result without
   * refusing; `'guard'` also refuses the offending tiling; `'off'` skips the check. See
   * `SequencerConfig.bodyCollisionMode` for why `'report'` is the default rather than `'guard'`.
   */
  setBodyCollisionMode(mode: 'report' | 'guard' | 'off'): void {
    this.config.bodyCollisionMode = mode;
  }

  // ---- board state ----

  reset(): void {
    this.board = makeSquaredSet();
    this.matcher.clearCaches();
    this.solver.clearCaches();
    // A level registration rebuilds the call set, so rules added for the old one must not survive it.
    this.permissionRules = [];
  }

  startBoard(): Board {
    return cloneBoard(this.board);
  }

  /** Set the current board explicitly (copied), clearing the match/solver caches
   * like reset()/setFormation(). Used to re-establish a sequence's START board
   * before replaying its history, e.g. after setFormation. */
  setBoard(board: Board): void {
    this.board = cloneBoard(board);
    this.matcher.clearCaches();
    this.solver.clearCaches();
  }

  apply(callName: string): SeqStep {
    const res = this.tryCodedMove(this.board, callName) ?? this.applicator.applyToBoard(this.board, callName);
    this.board = res.board;
    this.matcher.clearCaches();
    this.solver.clearCaches();
    return { call: callName, legal: res.legal, reason: res.reason, board: res.board, formation: this.recognize(res.board) };
  }

  /** Apply a call step (string, {selection, call}, or a grouped "while" step) to the current board.
   *
   *  The "while" path's LANES are carried out with it, so a caller building a step group by group can ask
   *  the apply where each group's next call starts instead of applying the same calls a second time. */
  applyStep(step: ModuleStep): SeqStep {
    const coded = typeof step === 'string' ? this.tryCodedMove(this.board, step) : null;
    const res: ApplyResult = coded ?? this.applicator.applyStep(this.board, step);
    this.board = res.board;
    this.matcher.clearCaches();
    this.solver.clearCaches();
    return { call: stepLabel(step), legal: res.legal, reason: res.reason, board: res.board, formation: this.recognize(res.board), lanes: res.lanes };
  }

  /** Apply a step to a BOARD without touching the live one, for a caller that only wants the answer.
   *
   *  A "while" step's LANES come back with it, so a panel building a lane one call at a time can ask where
   *  the next call starts without applying the step again to a board it has already been applied to. */
  /**
   * WHICH SOURCE SERVED EACH STEP, from the replay walk's own record - one entry per FLAT step, in order.
   *
   * This is the panel's marker asking the thing that actually happened rather than guessing from the name:
   * since `apply-source.ts`, a call with a coded rule can be served by its AUTHORED tam where the two agree, so
   * a name-level answer ("this call has a derived rule") is no longer the same question as "what animated that
   * row". The walk already decides it per step - that is what its `coded` field records - so the answer is read
   * from there and cannot drift from the animation.
   *
   * `mixed` is a "while" step: several lanes, and no one source describes the row.
   */
  /** See `SequenceAnalyzer.stepSources` - the walk's own per-step record, delegated so a caller needs one object. */
  stepSources(flat: ModuleStep[], startBoard?: Board): ('derived' | 'catalogue' | 'mixed')[] {
    return this.analyzer.stepSources(flat, startBoard);
  }
  applyToBoard(board: Board, callName: ModuleStep): { board: Board; legal: boolean; reason?: string; lanes?: LaneRun[] } {
    const coded = typeof callName === 'string' ? this.tryCodedMove(board, callName) : null;
    if (coded) return coded;
    return typeof callName === 'string'
      ? this.applicator.applyToBoard(board, callName)
      : this.applicator.applyStep(board, callName);
  }

  /** Canonical start positions (as matchables) of each of a call's variants, in
   * the order they were registered. Read-only introspection for building
   * synthetic boards / debug traces; empty when the call is unknown. */
  variantStarts(name: string): Matchable[][] {
    const variants = this.library.getVariants(name);
    if (!variants) return [];
    return variants.map((v) => v.dancers.map((d) => this.library.variantMatchable(d)));
  }

  // ---- library introspection (passthroughs) ----

  hasCall(name: string): boolean {
    return this.library.hasCall(name);
  }

  getVariants(name: string): CallBundle[] | undefined {
    return this.library.getVariants(name);
  }

  /** The variants the sequencer may match from a board — `getVariants` preferring the
   * `sequencer`-eligible setups, with a documented last-resort fallback to the
   * demonstration animations for a call that has no eligible setup at all. */
  matchableVariants(name: string): CallBundle[] {
    return this.library.matchableVariants(name);
  }

  /** Strictly the `sequencer`-eligible variants. Empty means the catalogue has NO
   * sequencer setup for this call — the call is only animated, not callable, and the
   * engine is currently reaching it through `matchableVariants`' fallback. Use this to
   * report that gap (32 titles today) rather than to match with. */
  sequencerVariants(name: string): CallBundle[] {
    return this.library.sequencerVariants(name);
  }

  /** Whether a call has any sequencer-eligible setup. */
  hasSequencerSetup(name: string): boolean {
    return this.library.hasSequencerSetup(name);
  }

  getUniqueFormations(): { name: string; dancers: Matchable[] }[] {
    return this.library.getUniqueFormations();
  }

  /** Every call variant's start setup (mirror-aware matchables), including the
   * embedded/inline formations not in the named catalog. */
  allVariantSetups(): Matchable[][] {
    return this.library.allVariantSetups();
  }

  // ---- formation selection (debug / board seeding) ----

  /** The named formations selectable as a starting board (deduped by geometry). */
  listFormations(): string[] {
    return this.library.getUniqueFormations().map((f) => f.name).sort((a, b) => a.localeCompare(b));
  }

  /** Build a synthetic board sitting in the named formation `name`, with home
   * identity stamped when the geometry is home-like. Returns null if unknown. */
  boardForFormation(name: string): Board | null {
    return this.syntheticBoard(name);
  }

  /** Set the current board to a synthetic board in `name`. Returns false if the
   * formation is unknown (board left unchanged). */
  setFormation(name: string): boolean {
    const b = this.syntheticBoard(name);
    if (!b) return false;
    this.board = b;
    this.matcher.clearCaches();
    this.solver.clearCaches();
    return true;
  }

  /**
   * The board to SET DANCERS UP on for a named formation: the arrangement-0, both-in-sequence FASR
   * board when the formation has an All8 letter AND that code builds the SAME formation, otherwise the
   * named template.
   *
   * WHY A NAME IS NOT ENOUGH. `boardForFormation` is geometry plus the formation's declared genders and
   * nothing else, which for most of the offered formations means NO home couple at all - so there is
   * nothing for the dancers to be in sequence WITH, and a caller setting up from a name gets anonymous
   * dancers whose colours are then derived from their array position. MEASURED by
   * `engine/test/tools/setup-path-probe.mjs`: 129 of the 134 offered formations are anonymous by name,
   * `boardForFormation('Normal Lines')` is identity 0/8, and `boardForFasrCode('L1')` - arrangement 0
   * (All8's "normal"), sequence 1 (both in sequence) - is identity 8/8 on the same geometry.
   *
   * THE REGISTRY IS TRIED FIRST, and that is the difference a MEASUREMENT made. This used to derive the
   * setup from the formation's letter alone (`<letter>1`), which is arrangement 0 and sequence 1 but
   * names NO RELATIONSHIP - and a code with no relationship cannot pin the board, because one code's
   * enumeration admits four boards that differ only in which couple stands where. `canonicalBoard`
   * therefore found no index for the spec and fell back to `boards[0]`, the first board the ENUMERATION
   * happened to produce. MEASURED by `test/tools/canonical-identity-probe.mjs`: of the registry's ten
   * keys that path agreed with All8's board on THREE, and `Normal Lines` came back reading `0L1p` where
   * the zero line is `0L1o` - so the app was standing a module up on a line that is not the one its
   * label names. That is the reported symptom ("the sequencer seems to use a very unusual setup for some
   * of the initial formations"), and it was live.
   *
   * `setupForFormation` carries the part a code cannot: the couple-to-spot ANCHOR, measured against
   * All8's own published diagrams. Its assignment is applied to the anonymous board by
   * `identifyByAssignment`, which OVERWRITES identity and nothing else - the positions, headings, dancer
   * ORDER and declared genders all stay the template's, because the POC binds avatars by array index.
   *
   * THE OLD DERIVATION STAYS AS THE FALLBACK, deliberately: the registry covers ten names and the app
   * offers 134, and five formations (`Double Pass Thru`, `O Eight Chain Thru`, `O In`, `O Out`,
   * `O Trade By`) get a correct identity from the letter path that the registry has no entry for. So
   * this is additive for them rather than a swap - nothing that has identity today loses it.
   *
   * "WHEN POSSIBLE" IS THE SAME-FORMATION TEST, and it is what keeps the fallback from changing an
   * answer: the code for a letter builds the letter's FIRST template, so `Normal Lines Compact` would
   * come back as plain `Normal Lines`. The name wins there, because a caller who asked for the compact
   * line and got the wide one has been silently overruled rather than helped. The registry has no such
   * problem - it takes the NAME's geometry as the template - which is why three compact variants that
   * were ANONYMOUS on the fallback are identified now.
   *
   * `setFormation` is deliberately left as it is: it is the plain geometry/template path the harnesses
   * use to build anonymous boards ON PURPOSE (the Formation-tab tests), and this is the setup path.
   */
  boardForSetup(name: string): Board | null {
    const anon = this.boardForFormation(name);
    if (!anon) return null;
    const identified = this.setupIdentifiedBoard(name, anon);
    if (identified) return identified;
    const wanted = canonicalName(name) ?? name;
    const letter = Object.entries(FORMATION_LETTER)
      .find(([n]) => (canonicalName(n) ?? n) === wanted)?.[1];
    if (letter) {
      const built = boardForFasrCode(`${letter}1`, (l) => {
        for (const n of FORMATIONS_FOR_LETTER[l] ?? []) {
          const b = this.boardForFormation(n);
          if (b) return b;
        }
        return null;
      }).board;
      if (built && (canonicalName(this.knownFormation(built) ?? '') ?? '') === wanted) return built;
    }
    return anon;
  }

  /** Set the current board to the SETUP board for `name` (`boardForSetup`): the identified,
   * arrangement-0, in-sequence board when there is one. Returns false if the formation is unknown. */
  setSetup(name: string): boolean {
    const b = this.boardForSetup(name);
    if (!b) return false;
    this.board = b;
    this.matcher.clearCaches();
    this.solver.clearCaches();
    return true;
  }

  /**
   * Set the board to a SETUP GIVEN AS GEOMETRY: the dancers on the spots they stand on, IN THE ORDER GIVEN.
   *
   * WHY THIS EXISTS BESIDE `setSetup(name)`. A name resolves through the LIBRARY, whose key is geometry up to
   * congruence and which keeps one representative name per shape - so it cannot stand up the other setups that
   * share a shape, and the board it builds is the library's template, in the library's order. A caller choosing a
   * start SETUP (`sid`: the arrangement AND the order the corpus lists its dancers in) needs the element's own
   * order, because that order is what says which two dancers are couple 1 (`setup-id.ts`). This takes the geometry
   * as data instead of looking a name up.
   *
   * IDENTITY IS STILL DATA. The board comes from `boardFromMatchables`: home identity (id/couple) is stamped when
   * the geometry matches the home square, gender comes from the declared dancers, and a setup away from home keeps
   * `UNKNOWN_COUPLE` rather than inventing one from the array index. `name` is the setup's corpus name WHERE IT HAS
   * ONE, and it only authorises the FASR registry overlay: `setupIdentifiedBoard` is all-or-nothing against the
   * registry's spot keys, so a setup that is not that registered zero setup comes back untouched. That keeps the
   * FASR readout as good as the name path gives it for the formations the registry covers, while the ORDER and the
   * geometry remain the caller's.
   *
   * ORDER IS PRESERVED, which is the property the name path cannot promise: dancer `i` of the board is dancer `i`
   * of `dancers` (AGENTS §4.3 - a board rebuilt by any component comes back in the order it was given).
   */
  setSetupBoard(dancers: Matchable[], name?: string | null): void {
    const declared = dancers.map((d) => (d.gender ?? 'phantom') as 'boy' | 'girl' | 'phantom');
    const anon = this.boardFromMatchables(dancers);
    // THE HOME MATCH IGNORES GENDER. `boardFromMatchables` matches the geometry to the home square and then takes
    // the home dancer's GENDER for each spot, so a home-SHAPED setup whose genders stand differently came back
    // re-arranged - MEASURED: `O In`, `O Out` and two square-shaped inline blocks lost their declared genders and
    // their setup ids moved. A caller choosing a SETUP has declared the genders, so that answer is discarded and
    // the board is built exactly as declared (no home identity, because this geometry is not the home set's).
    let board: Board = anon.dancers.every((d, i) => d.gender === declared[i])
      ? anon
      : {
          dancers: dancers.map((p, i) => ({
            id: i + 1,
            couple: UNKNOWN_COUPLE,
            gender: declared[i],
            x: p.x,
            y: p.y,
            heading: p.heading,
          })),
        };
    if (name) {
      const identified = this.setupIdentifiedBoard(name, board);
      // THE OVERLAY IS A RELABELLING OR NOTHING. `identifyByAssignment` takes each dancer's GENDER from the
      // registry's home dancer, so a board whose SPOTS match a registered setup but whose genders or order do not
      // would be silently RE-ARRANGED into it. The setup id is the arrangement AND the order, so the overlay is
      // applied only when it leaves the id unchanged.
      if (identified && setupId(identified) === setupId(board)) board = identified;
    }
    this.board = board;
    this.matcher.clearCaches();
    this.solver.clearCaches();
  }

  /**
   * `board` wearing the canonical identity of `name`, or null when the engine has no authority-backed
   * setup for that name - the ONE place the rule "the registry first, applied on top of the board the
   * caller already has" is written.
   *
   * It takes the BOARD rather than a name alone because the two callers hold different boards: the
   * setup path holds the named template, and the FSM holds the state's own geometry, which it must
   * enumerate from unchanged. `identifyByAssignment` is all-or-nothing against the assignment's spot
   * keys, so a board that is not the one the registry was measured on comes back untouched instead of
   * half-identified - which is what lets the FSM pass its own board safely.
   */
  private setupIdentifiedBoard(name: string, board: Board): Board | null {
    const setup = setupForFormation(name, (n) => this.boardForFormation(n));
    return setup ? identifyByAssignment(board, setup.assignment) : null;
  }

  /**
   * The board the FSM enumerates a NAMED state from: the named template carrying its canonical identity
   * where the registry covers it, and the anonymous template otherwise.
   *
   * THIS EXISTS FOR THE HARNESSES. `buildFsmTable.enumerate` works from the state's own geometry, which
   * it already holds, so it does not need this - but a harness that has to reproduce the table's
   * applications by name (`reading-census.mjs` does, to cross-check every reading) would otherwise
   * re-derive the rule and drift from it. That they agree is itself checked, because the readings of
   * the two boards would differ.
   */
  stateBoard(name: string): Board | null {
    const anon = this.boardForFormation(name);
    if (!anon) return null;
    return this.setupIdentifiedBoard(name, anon) ?? anon;
  }

  // ---- matcher introspection (passthroughs) ----

  findMatchingVariant(board: Board, callName: string, maxError: number): VariantMatch | null {
    return this.matcher.findMatchingVariant(board, callName, maxError);
  }

  /**
   * The registered variant a stored `vid` names, with its call title - or null when this library does not hold it.
   *
   * The passthrough exists for the same reason `knownFormation`'s does: a consumer (a sequence document's importer)
   * must not reach into the library, and the search is the library's own rule (`CallLibrary.variantByVid`).
   */
  variantByVid(vid: string): { title: string; variant: CallBundle } | null {
    return this.library.variantByVid(vid);
  }

  knownFormation(board: Board): string | null {
    return this.matcher.knownFormation(board);
  }

  /**
   * A subwhole-set call resolved onto `board` as a whole-board VIRTUAL call — the candidates, not a choice.
   *
   * The rule is `resolveVirtual`'s and the policy is `chooseVirtual`'s; this method exists to supply the two
   * things a pure rule cannot reach: the catalogue (`library.matchableVariants`) and the engine's namer
   * (`knownFormation`). `preferGroup` ("heads", "centers", …) is resolved HERE because the Grouping is the layer
   * that knows what a group name means — the matcher and the resolver never learn it.
   *
   * THE BOARD DOES NOT CHANGE. This asks a question; it does not apply anything. Applying a virtual call to a
   * sequencing path is a separate decision (TODO item 39), because it moves counts that the permission layer and
   * the FSM asset pin.
   */
  virtualCall(board: Board, callName: string, opts: { preferGroup?: string; matchTol?: number } = {}): VirtualOutcome {
    const ids = opts.preferGroup ? this.grouping.resolveSelection(board, opts.preferGroup) : null;
    const preferPlacement = ids
      ? ids.map((id) => board.dancers.findIndex((d) => d.id === id)).filter((i) => i >= 0)
      : undefined;
    return this.matcher.virtualCall(board, callName, { matchTol: opts.matchTol, preferPlacement });
  }

  /** Hit/miss counts for the virtual-call cache, which lives beside the matcher's other two. */
  virtualCacheStats(): { hits: number; misses: number; size: number } {
    return this.matcher.virtualCacheStats();
  }

  /**
   * A NAMED MODULE READ AS ONE CALL from `board` — the whole sequence composed into a single bundle, or the reason it is
   * not one.
   *
   * THE RULE IS `composeModuleCall`'s AND THE RESOLUTION IS THIS ENGINE'S: `SequenceAnalyzer.moduleTracks` supplies the
   * per-dancer local tracks (it is the class that owns which variant a step takes and what it costs), and this method
   * supplies the two things a pure function cannot reach — the module's own steps (`library.getModule`) and the engine's
   * namer. Exactly the split `virtualCall` above uses, and for the same reason.
   *
   * IT DOES NOT CHANGE THE BOARD. This asks a question; applying the composed call is the caller's business, and an
   * uncomposable module is still playable call by call (`flatten` + `applyStep`), which is why a refusal here is data
   * rather than an error.
   */
  moduleCall(board: Board, name: string): ModuleCallOutcome {
    const steps = this.library.getModule(name);
    if (!steps) return { legal: false, reason: `Unknown module: ${name}`, tried: 'the module list' };
    const tracks = this.analyzer.moduleTracks(board, steps);
    if ('reason' in tracks) return { legal: false, reason: tracks.reason, tried: tracks.tried };
    const composed = composeModuleCall(board, name, tracks, (b) => this.matcher.knownFormation(b));
    if (!composed.legal) return composed;
    // THE COMPOSITION IS JUDGED BY THE REPLAY, which is the independent observable: `evaluateSequence` walks the module's
    // own steps and answers where they land, and nothing in the composition was used to produce that answer.
    //
    // A RESIDUE IS EXPECTED AND BOUNDED, not a defect. The applicator SNAPS every call onto the formation it lands in
    // (`applyWholeBoard` ends in `matcher.snapBoard`), and one continuous path cannot reproduce a snap taken between its
    // segments — so the composed end is the AUTHORED chain end and the replay's is the same chain after the snaps. The
    // bound is `MODULE_CONVERGE_TOL`, whose comment carries the corpus measurement and the seven modules it refuses.
    const walked = this.evaluateSequence(this.library.flatten([...steps]), composed.bundle.beats, board).board;
    let residue = 0;
    for (const [i, d] of composed.bundle.dancers.entries()) {
      const p = poseFor(d, composed.bundle.beats);
      const w = walked.dancers[i];
      residue = Math.max(residue, Math.hypot(p.x - w.x, p.y - w.y), Math.abs(normAngle(p.heading - w.heading)));
    }
    if (residue > MODULE_CONVERGE_TOL) {
      return {
        legal: false,
        reason: `${JSON.stringify(name)}: its composed track does not reproduce the replay (worst dancer ${residue.toExponential(1)})`,
        tried: 'the replay',
      };
    }
    // THE END IS THE REPLAY'S BOARD: that is the board the next call has to start from, and the caller should not have to
    // re-walk the module to learn it.
    return { legal: true, bundle: composed.bundle, end: walked, residue };
  }

  /**
   * Add a USER-DEFINED named formation, so boards like it can be named from now on.
   *
   * THE CACHES HAVE TO GO. `bestFormationMatch` memoizes a board's best formation by exact
   * geometry signature, so a board that was read BEFORE this call is remembered as "no formation"
   * and would keep answering that way for the rest of the session - the label would appear on the
   * next board and not on the one the user was looking at. Clearing here is the whole reason this
   * is a Sequencer method rather than a direct library poke.
   */
  registerFormation(name: string, dancers: Matchable[]): void {
    this.library.registerFormation(name, dancers);
    this.matcher.clearCaches();
    this.solver.clearCaches();
  }

  /** The user-defined formation names. */
  listUserFormations(): string[] {
    return this.library.listUserFormations();
  }

  /** Whether a formation name came from a user rather than from `formations.xml`. */
  isUserFormation(name: string): boolean {
    return this.library.isUserFormation(name);
  }

  snapBoard(board: Board): Board {
    return this.matcher.snapBoard(board);
  }

  matchesNamed(board: Board, name: string): boolean {
    return this.matcher.matchesNamed(board, name);
  }

  // ---- legality ----

  legalCalls(board: Board): string[] {
    return this.legality.legalCalls(board);
  }

  /**
   * Whether `group` can actually perform `call` from `board` — the group prefixed onto the bare call
   * and applied.
   *
   * WHY THIS EXISTS. A picker with a group chosen needs to know what THAT GROUP can do, and whole-board
   * legality does not answer it: measured on a `Static Square` with `Head Boys`, whole-board legality
   * listed `Promenade`, `Promenade 1/2` and `Swing Your Partner` as available, while the group can
   * perform only the last of those - it cannot do either promenade. Offering a call and then refusing it
   * is the picker disagreeing with itself.
   *
   * The reverse can also happen — a call legal for the group and not whole-board — so a group list built
   * by filtering `legalNext` cannot be right in either direction. This asks the question the picker
   * actually has.
   */
  groupCanPerform(board: Board, group: string, call: string): boolean {
    const spec = splitSelection(call);
    // A call that already names its own dancers is not the group's to perform ("Heads Square Thru 4").
    if (spec.selection && spec.call) return false;
    // PERMISSION FIRST, because asking the applicator is the more expensive question and the answer
    // cannot change it. A call the picker may not offer is not offered whatever it would do.
    if (!this.mayOffer(call, group, board).allowed) return false;
    return this.applicator.applyToBoard(board, `${group} ${spec.call || call}`).legal;
  }

  // ---- permissions (what the PICKER may offer) ----

  /** Extra rules layered on the built-in set. Cleared by `reset`. */
  private permissionRules: PermissionRule[] = [];
  /** The level the picker is working at. Rules above it are not consulted. */
  private activeLevel: PermissionLevel = 'ms';

  /**
   * The level whose programme the picker is offering. A rule from a level ABOVE this one is not
   * consulted: the app has not registered those calls, so it could not apply them anyway, and honouring
   * it would let an unloaded programme forbid a call the loaded one allows.
   */
  setActiveLevel(level: PermissionLevel): void {
    this.activeLevel = level;
  }

  /** Replace the extra rules. The built-ins in `PERMISSION_RULES` are always consulted too. */
  setPermissionRules(rules: readonly PermissionRule[]): void {
    this.permissionRules = [...rules];
  }

  /**
   * The group that COULD perform `call` from `board` when the whole-board reading cannot, or null.
   *
   * WHY A REFUSAL SHOULD NAME IT. A call that is not offered for `All 8` is not the same as a call that cannot
   * be performed here, and the difference is invisible to a caller that only reads `mayOffer`: MEASURED, the
   * picker's own filter once dropped `Dosado` because the whole-board reading is refused at MS, which emptied
   * `Head Boys Dosado` out of the list — the symptom `group-calls.mjs` pins. A refusal that says "not offered"
   * teaches nothing; one that says which group would work is the same fact made usable, and it is the
   * "record what you refuse" rule (AGENTS.md §6) applied to legality rather than to submissions.
   *
   * IT IS A SEPARATE CALL RATHER THAN A FIELD ON `mayOffer`, deliberately: `legalNext` asks `mayOffer` once per
   * legal call and the group probe is `subsetGroups(board) x groupCanPerform` (each of which is a permission
   * check plus an applicator run), so putting the probe inside the hot predicate would pay it for every
   * candidate. This is the question a caller asks when it is about to SHOW a refusal.
   *
   * A CALL THAT ALREADY NAMES ITS DANCERS IS NOT THE GROUP'S TO PERFORM ("Head Boys Dosado"), so it gets no
   * hint — the same rule `groupCanPerform` applies.
   */
  /**
   * EVERY move this board offers, each with its READING: the whole board (`selection: null`) and every group that
   * can perform the call (`selection` naming the group).
   *
   * WHY THE ENGINE HAS TO ENUMERATE IT. `legalCalls` is PRE-GROUP -- it answers "is there a reading" -- and the
   * group-aware list has until now been assembled by the app, which is why the game never had one: its whole-board
   * `offered()` cannot express a subset reading at all, so every `actives` authoring in the corpus (28 shipped
   * tams declare one) was unreachable from the game however the pool was built. The decision -- which call, for
   * which group, from which board -- belongs with `groupCanPerform` and `resolveSelection`, not in a consumer.
   *
   * IT IS A PER-BOARD SURFACE, NOT A HOT PATH: the cost is `legalCalls x subsetGroups` applicator runs, which is
   * a picker's or a probe's question and NOT something the generator, which walks thousands of boards, may call.
   * `selectionIds(board, selection)` answers which dancers a returned `selection` claims.
   *
   * EVERY ENTRY IS A READING THE PICKER MAY OFFER, which is why the whole-board pass asks `mayOffer` too. It did not,
   * and the asymmetry was a defect with a long tail: the group pass asked (`groupCanPerform` asks first), the
   * whole-board pass did not, so this list carried `Circle Four Left 3/4` for eight dancers — a reading the engine's
   * own `PERMISSION_RULES` refuses — while `legalNext` and the game's drill, which both ask, had already dropped it.
   * MEASURED at a Static Square with the whole corpus registered: 263 whole-board readings legal-and-applying, 247
   * after the permission layer removes the sixteen the table refuses there (the eight `Circle Four` authorings,
   * `Dosado`, and the seven `Lead Right`/`Lead Left` authorings), beside 888 group readings. The mode is not
   * consulted: `permissionMode` governs what the APPLY will accept, and this is the picker's question, so a reading
   * missing here is missing whichever mode the caller runs in.
   */
  applicableMoves(board: Board): { call: string; selection: string | null; board: Board }[] {
    const out: { call: string; selection: string | null; board: Board }[] = [];
    const legal = this.legalCalls(board);
    for (const call of legal) {
      // THE PERMISSION ASK COMES BEFORE THE APPLY, for the reason `groupCanPerform` gives: a denied call costs one
      // rule match and an applied one costs a full applicator run.
      if (!this.mayOffer(call, null, board).allowed) continue;
      const res = this.applyToBoard(board, call);
      if (res.legal) out.push({ call, selection: null, board: res.board });
    }
    for (const group of this.subsetGroups(board)) {
      for (const call of legal) {
        if (!this.groupCanPerform(board, group, call)) continue;
        const res = this.applyToBoard(board, `${group} ${call}`);
        if (res.legal) out.push({ call, selection: group, board: res.board });
      }
    }
    return out;
  }
  groupForCall(board: Board, call: string): string | null {
    const spec = splitSelection(call);
    if (spec.selection && spec.call) return null;
    const base = spec.call || call;
    for (const group of this.subsetGroups(board)) {
      if (this.groupCanPerform(board, group, base)) return group;
    }
    return null;
  }

  /**
   * Whether the picker may OFFER `call` for `group` here.
   *
   * Whether that also gates APPLYING is `permissionMode`'s decision, not this method's: this one is the question the
   * picker asks, and it answers from the one predicate (`permissionFor`) either way. The group is normalised so the
   * picker's own vocabulary works — its whole-board entry is `All 8`, and `null`/absent means the same thing — and
   * `board` is what a FORMATION-SCOPED rule is checked against, defaulting to the board the picker is offering from.
   */
  mayOffer(call: string, group?: string | null, board?: Board): PermissionResult {
    // THE PICKER'S OWN RESOLUTION, unchanged from before the gate existed: the BASE call plus the group the caller
    // named, with a selection embedded in the string deliberately NOT lifted out. That is the vocabulary the shipped
    // rules are written against, and MEASURED neutral for this change — a digest of `legalNext`, `legalCalls` and six
    // `mayOffer` readings over seven boards is identical with and without the gate.
    return this.permissionFor(board ?? this.board, splitSelection(call).call, group ?? null);
  }

  /**
   * THE ONE PERMISSION PREDICATE. The picker asks it through `mayOffer`, the applicator through
   * `permissionAnswer`, and nothing else builds a request — which is what makes the two answers agree.
   *
   * IT DOES NOT SPLIT THE NAME, and that is deliberate: both callers resolve the reading first (`resolveReading` for a
   * raw string, the step's own `selection` for a structured one), so splitting again here would undo their answer for
   * any title that starts with a group word. The board name and the level are read here because they are the
   * sequencer's state, not the reading's.
   */
  private permissionFor(b: Board, call: string, group: string | null, going: Going | null = null): PermissionResult {
    // THE BOARD'S OWN TWO KEYS, from ONE place (`boardIdentity`), so the picker's ask and the apply's ask
    // cannot describe the same board with different names. Both are supplied on every ask: a rule keyed on
    // either field matches, and a rule that names neither is a rule about every board.
    const key = this.boardIdentity(b);
    const req: PermissionRequest = {
      call,
      group: group && group !== 'All 8' ? group : 'All 8',
      // The RECOGNISED name, not the caller's label for the board: a rule that says "Static Square"
      // has to match the geometry, and a board built from a formation is named the same way by
      // `recognize` wherever it came from.
      board: key.name,
      // …and the identity, for the boards no name reaches (see `boardIdentity` and `formation-id.ts`).
      boardId: key.id,
      // WHICH BODY, when the ask is about one. Null at the reading boundary (the body is not chosen yet), which is why a
      // `going`-keyed rule can only fire in the candidate filter.
      going,
      level: this.activeLevel,
    };
    return evaluatePermissions([...PERMISSION_RULES, ...this.permissionRules], req);
  }

  /**
   * The same predicate, as an APPLY asks it. Silent unless `permissionMode` is `'consistent'` — see that field for
   * why the default is still the picker-only contract.
   *
   * `reason` is the rule's own prose, passed through untouched: a refusal the picker shows and a refusal the engine
   * gives are the same sentence because they are the same rule.
   */
  private permissionAnswer(board: Board, ask: ApplyAsk): { allowed: boolean; reason?: string; bodyKeyed?: boolean } {
    if (this.config.permissionMode !== 'consistent') return { allowed: true };
    const r = this.permissionFor(board, ask.call, ask.group, ask.going);
    if (r.allowed) return { allowed: true };
    // `bodyKeyed` travels so the CANDIDATE FILTER can tell a decision about a body from one about the reading: only the
    // first may remove a candidate (see `ApplyPermission.bodyKeyed`).
    return { allowed: false, bodyKeyed: r.rule?.going !== undefined, ...(r.reason ? { reason: r.reason } : {}) };
  }

  /**
   * Whether the engine refuses what the picker will not offer.
   *
   * Opt-in, and staged like `bodyCollisionMode`: 'consistent' moves every enumerator at once (`legalCalls`, the
   * get-out search, the generated FSM asset), so it is flipped for a measurement before it is flipped for good.
   */
  setPermissionMode(mode: PermissionMode): void {
    this.config.permissionMode = mode;
  }

  /** The reason the picker is not offering `call` for `group`, or null when it is. For a status line.
   *
   * A WHOLE-BOARD REFUSAL NAMES THE GROUP THAT WOULD WORK when one does — "…, but Head Boys can perform it from
   * here". The group walk is `subsetGroups x groupCanPerform` (a permission check plus an applicator run each),
   * which is why it lives here and not in `mayOffer`: `legalNext` asks `mayOffer` once per legal call, and paying
   * the probe for every candidate would be the hot path this repository keeps out of (§4.4). It runs only when
   * the requested reading IS the whole board; a caller who asks about a specific group has already asked the
   * narrower question.
   *
   * THE SENTENCE IS TRUE BY CONSTRUCTION: `groupForCall` returns only a group for which `groupCanPerform` said
   * yes, which is the same predicate the picker would use to offer it. A call that no group can perform keeps the
   * plain reason. */
  permissionReason(call: string, group?: string | null): string | null {
    const r = this.mayOffer(call, group);
    if (r.allowed) return null;
    const reason = r.reason ?? `not offered at ${this.activeLevel.toUpperCase()}`;
    if (group !== undefined && group !== null && group !== 'All 8') return reason;
    const alternative = this.groupForCall(this.board, call);
    return alternative === null ? reason : `${reason} — but ${alternative} can perform it from here`;
  }

  /**
   * The calls legal from the current board that the picker may still offer in SOME reading.
   *
   * THIS LIST IS PRE-GROUP, which is what the permission filter has to respect. It is not "what to show
   * when nothing is chosen" - the picker takes it and then narrows by the chosen group with
   * `groupCanPerform`. So dropping a call merely because the WHOLE-BOARD reading is forbidden removes it
   * from every group too: measured, that emptied `Head Boys Dosado` out of the picker, which is the very
   * symptom `group-calls.mjs` pins. `Dosado` IS offered for `Head Boys`.
   *
   * A call is kept when its own reading is permitted, or when any group the board offers could perform
   * it. The group probe runs only for calls the whole-board rule refused, so the common case still costs
   * one cheap permission check.
   */
  /**
   * The calls offered from `board`, or from the session's own board when none is given.
   *
   * THE BOARD IS A PARAMETER NOW, for the same reason the solver queries below take one: a caller that has a board in
   * hand should not have to write it into the session first, and the write-then-read ordering was the silent half of
   * AGENTS §8 trap 13. Additive: `legalNext()` is byte-for-byte the old behaviour.
   */
  legalNext(board: Board = this.board): string[] {
    const base = this.legality.legalCalls(board);
    // A coded move is listed only when it actually applies: the pivots always do,
    // but a whole-set resolve such as Promenade has preconditions.
    //
    // A GROUP-NAMED CODED CALL IS NOT LISTED HERE, AND CANNOT BE. `Fold`, `Cross Fold`, `Trade`, `Run` and
    // `Step Forward` all refuse the BARE name by design (their `precondition` says a group must be named), and
    // this list is the whole-board reading: `features.mjs` pins the invariant that matters - "every listed call
    // applies interactively" - and adding them here made exactly that fail (measured: 20 listed, 6 invalid).
    // They are reached with a GROUP, so the group-aware list is the app's (see `refreshCallSelect`, which
    // prefixes the chosen group) and the engine's own group question is `groupCanPerform`.
    const derived = CODED_MOVE_NAMES.filter((n) => {
      if (base.includes(n)) return false;
      const move = findCodedMove(n);
      return !move || codedMoveApplies(move, board);
    });
    const groups = this.subsetGroups(board);
    return base.concat(derived).filter((n) => {
      const spec = splitSelection(n);
      const call = spec.call || n;
      // Its own reading - the authored selection, or the whole board.
      if (this.mayOffer(call, spec.selection ?? 'All 8', board).allowed) return true;
      // Refused for that reading: still offerable if some group can do it.
      return groups.some((g) => this.groupCanPerform(board, g, call));
    });
  }

  /**
   * The dancer ids a selection resolves to on `board`, or null when it does not resolve.
   *
   * Exposed because a `GroupStep` is defined in terms of selections, and a caller (and a gate) has to
   * be able to ask WHICH dancers a group claims - to check the groups are disjoint, to know who is
   * left standing, and to compare a grouped result against each group's own solo result. Without this
   * the only way to know was to apply something and infer it from who moved, which is exactly the
   * inference this repository keeps getting wrong.
   */
  selectionIds(board: Board, selection: string): number[] | null {
    return this.grouping.resolveSelection(board, selection);
  }

  /**
   * The selector naming the dancers `selection` does NOT cover, or null when it covers everyone.
   *
   * WHY THIS IS DERIVED AND NOT LOOKED UP. The complement of a named group is often not itself a named
   * group: `Heads` leaves `Sides`, which is in the vocabulary, but `Head Boys` leaves SIX dancers in no
   * rectangular arrangement and there is no word for them. MEASURED, `All Except Head Boys` resolves to
   * exactly those six, and `All Except Heads` to exactly `Sides` - so the existing negator grammar
   * already names any complement, and this needs no new syntax.
   *
   * THE COMPLEMENT IS COMPUTED FROM THE IDS, not from the selector text, so it cannot disagree with
   * what the selection actually claims - the failure mode `selectionIds`'s own comment warns about.
   *
   * Null means the selection covered every dancer, which is the case where a "while" partner has nobody
   * left to act on.
   */
  remainingSelection(board: Board, selection: string): string | null {
    const ids = this.grouping.resolveSelection(board, selection);
    if (!ids || ids.length === 0) return null;
    const claimed = new Set(ids);
    const rest = board.dancers.filter((d) => !d.isGhost && !claimed.has(d.id));
    if (rest.length === 0) return null;
    return `All Except ${selection}`;
  }

  /**
   * The COMBINED selectors that resolve to a proper subset on `board` — the same rule
   * `subsetGroups` applies, over combinations rather than single groups.
   *
   * THE NAMES ARE DATA (`COMBINED_GROUP_NAMES` in `selection.ts`) rather than spelled out here: that array
   * is the vocabulary a permission rule's `group` may name, so the offered list and the declarable list
   * have to be the same list. This method is the BOARD FILTER over it.
   */
  combinedGroups(board: Board): string[] {
    return this.keepProperSubsets(board, COMBINED_GROUP_NAMES);
  }

  /** Keep the selectors that resolve to a non-empty group smaller than the whole board. */
  private keepProperSubsets(board: Board, names: readonly string[]): string[] {
    const n = board.dancers.filter((d) => !d.isGhost).length;
    return names.filter((s) => {
      const ids = this.grouping.resolveSelection(board, s);
      return !!ids && ids.length > 0 && ids.length < n;
    });
  }

  /**
   * The acting-group selector strings that resolve to a proper (non-empty,
   * not-everyone) subset on `board` — `SUBSET_GROUP_NAMES` filtered by the board, for the same reason
   * `combinedGroups` filters `COMBINED_GROUP_NAMES`.
   */
  subsetGroups(board: Board): string[] {
    return this.keepProperSubsets(board, SUBSET_GROUP_NAMES);
  }

  /**
   * THE READING A SET OF DANCERS NAMES, or null when no group names exactly them.
   *
   * WHY IT EXISTS. A virtual call is placed by DANCERS - `VirtualCandidate.placement[copy][j]` is a board index -
   * and the permission layer is written in READINGS ("Heads", "Couple #2", "All 8"). Something has to translate
   * one into the other, and the translation belongs beside `subsetGroups` and `resolveSelection`, which are where
   * the vocabulary lives: a consumer that re-derived it would be a second copy of the group names, and the first
   * copy to be corrected would be the one nobody was looking at (AGENTS.md §11.4.4).
   *
   * THE WHOLE BOARD IS `All 8`, which is not a selection - `mayOffer` normalises an absent group to it, and
   * `subsetGroups` deliberately never returns it because every name it holds is a PROPER subset.
   *
   * `ids` are DANCER ids (`d.id`), not array indices, which is what `resolveSelection` answers with. A subset no
   * name covers returns null rather than the nearest name: the caller's next question is a permission, and a
   * permission asked about the wrong dancers is worse than a refusal.
   */
  readingOf(board: Board, ids: readonly number[]): string | null {
    const want = [...ids].sort((a, b) => a - b);
    if (want.length === board.dancers.length) return 'All 8';
    for (const group of this.subsetGroups(board)) {
      const got = this.grouping.resolveSelection(board, group);
      if (!got) continue;
      const sorted = [...got].sort((a, b) => a - b);
      if (sorted.length === want.length && sorted.every((v, i) => v === want[i])) return group;
    }
    return null;
  }


  parallelLegalCalls(board: Board): { name: string; board: Board }[] {
    return this.legality.parallelLegalCalls(board);
  }

  // ---- equivalent-call substitution ----

  /** Calls that are choreographically equivalent to `call` from `board`: they are
   * legal from the board AND reach the same end formation. Each equivalent
   * remains a SEPARATE edge (they are not merged) — this is the set a resolver
   * can substitute to widen a getout/getin search. */
  equivalentCalls(board: Board, call: string): string[] {
    const baseRes = this.applicator.applyToBoard(board, call);
    if (!baseRes.legal) return [];
    const baseEnd = this.matcher.knownFormation(baseRes.board);
    if (baseEnd === null) return [];
    const out: string[] = [];
    for (const name of this.library.callNames()) {
      if (name === call) continue;
      const res = this.applicator.applyToBoard(board, name);
      if (!res.legal) continue;
      if (this.matcher.knownFormation(res.board) === baseEnd) out.push(name);
    }
    return out;
  }

  // ---- generative-prefix expansion ----

  /** Concrete calls in a generative-prefix family, e.g. "anything_and_roll" maps
   * to the registered calls whose file base name carries that prefix. Each
   * concrete member is a distinct transition. Returns [] when the prefix is not
   * registered. */
  expandGenerativePrefix(prefix: string): string[] {
    const canonical = canonicalName(prefix);
    const names: string[] = [];
    for (const name of this.library.callNames()) {
      // Match the family: the call's registered name equals the prefix, or starts
      // with "<prefix>_" (e.g. "anything_and_roll", "anything_and_cross").
      if (name === canonical || name.startsWith(canonical + '_')) names.push(name);
    }
    return names;
  }

  // ---- recognition & FASR ----

  isAt(name: string, board: Board = this.board): boolean {
    return this.matcher.matchesNamed(board, name);
  }

  recognize(board: Board): RecognizedFormation {
    return this.matcher.recognize(board);
  }

  /**
   * Is this board an arrangement the CORPUS defines, and what is it called by the corpus's own list?
   *
   * `recognize` is the CAPTION question and is curated to twenty-odd standard names; this is the VALIDITY question,
   * answered against every formation in `formations.xml`. Both use the same geometry matcher and the same threshold,
   * so the only difference is how many names are candidates — see `FormationMatcher.corpusFormation`.
   */
  corpusFormation(board: Board): { name: string; error: number } | null {
    return this.matcher.corpusFormation(board);
  }

  formationState(board: Board): { name: string; rot: number; reflect: boolean; cSrc: { x: number; y: number }; cTgt: { x: number; y: number } } | null {
    return this.matcher.formationState(board);
  }

  /**
   * THE TWO KEYS A BOARD HAS for the permission layer: the NAME a rule can read, and the IDENTITY it can key
   * on when there is no name.
   *
   * WHY BOTH, AND WHY THE NAME STILL COMES FIRST. `recognize` is a curated caption and MEASURED names 16 of
   * the corpus's 138 eight-dancer formations; `corpusFormation` is the permissive namer behind it and names
   * all 138, exactly, by their own names. So the name falls back to the corpus's own answer - but ONLY when
   * the match is EXACT (`error` at `SAME_BOARD_TOL`), because naming a board one unit off is the near-miss
   * trap 10 records, and a rule keyed on a near-miss is a rule about a board that was never there. MEASURED:
   * `recognize` and `corpusFormation` never disagree where both answer, on all 138, so every rule written
   * against a curated name matches exactly the boards it matched before this fallback existed.
   *
   * AND WHEN EVEN THAT DECLINES - the 2- and 4-dancer setups an embedded `<tam>` carries, which
   * `formations.xml` does not hold - the id is still there (`formation-id.ts`), because it is computed from
   * the board and consults no library at all.
   *
   * MEMOISED ON THE BOARD OBJECT, and it has to be: `legalNext` asks once per candidate call against ONE
   * board, and each of the two name scans walks the whole formation library (MEASURED 745 us per board for
   * `recognize` alone). The id itself is cheap (25 us), but the corpus scan it sits behind is not. The memo
   * assumes the board object is not mutated in place, which is the same assumption every caller in this file
   * makes - a board is replaced, never patched.
   */
  boardIdentity(board: Board): { name: string | null; id: string } {
    const cached = this.boardIdentityCache.get(board);
    if (cached) return cached;
    let name = this.recognize(board).name;
    if (name === null) {
      const corpus = this.corpusFormation(board);
      if (corpus && Math.abs(corpus.error) <= SAME_BOARD_TOL) name = corpus.name;
    }
    const out = { name, id: formationId(board) };
    this.boardIdentityCache.set(board, out);
    return out;
  }

  fasr(): Fasr {
    return analyzeFasr(this.board, this.recognize(this.board).name);
  }

  // ---- normalised FSM state & orientation delta ----

  /** The normalised FSM state of a board: the formation name with orientation
   * removed (all rotations of a shape collapse to one state). Returns null when
   * the board matches no standard formation. */
  fsmState(board: Board = this.board): { key: string; rot: number } | null {
    const matchables = this.matcher.matchables(board);
    return normalisedState(this.library.getNamedFormations(), matchables, STANDARD_FORMATIONS);
  }

  /** The orientation delta (in 45-degree/eighth-turn steps) from a start board to
   * an end board, computed from the dancers' actual heading change (the true set
   * rotation, independent of formation symmetry). Positive is counter-clockwise.
   * Returns null when the two boards resolve to different normalised formations
   * or when no dancer heading change can be measured. */
  fsmOrientationDelta(start: Board, end: Board): number | null {
    const s = this.fsmState(start);
    const e = this.fsmState(end);
    if (!s || !e || s.key !== e.key) return null;
    const byId = (b: Board) => new Map(b.dancers.filter((d) => !d.isGhost).map((d) => [d.id, d]));
    const sm = byId(start);
    const em = byId(end);
    let sum = 0;
    let count = 0;
    for (const [id, sd] of sm) {
      const ed = em.get(id);
      if (!ed) continue;
      const d = normAngle(ed.heading - sd.heading);
      sum += d;
      count++;
    }
    if (count === 0) return null;
    return Math.round((sum / count) / ORIENTATION_STEP);
  }

  /** One orientation step in radians (45 degrees), for callers computing deltas. */
  orientationStepRad(): number {
    return ORIENTATION_STEP;
  }

  // ---- FSM user amendment ----

  /** Try to add a user amendment marking `call` as valid from `formation`. The
   * amendment is validated (end lands in a recognised formation, a getout exists,
   * no collision) before it is accepted. Returns {ok, reason}. */
  amendTransition(formation: string, call: string): { ok: boolean; reason?: string; amendment?: FsmAmendment } {
    const board = this.syntheticBoard(formation);
    if (!board) return { ok: false, reason: `Unknown formation: ${formation}` };
    const r = this.fsmStore.amend(formation, call, board);
    if (r.ok && this.fsmTable) this.fsmTable.merge([r.amendment!]);
    return r;
  }

  isAmended(formation: string, call: string): boolean {
    return this.fsmStore.isAmended(formation, call);
  }

  getAmendments(): FsmAmendment[] {
    return this.fsmStore.all();
  }

  removeAmendment(formation: string, call: string): boolean {
    const r = this.fsmStore.remove(formation, call);
    this.fsmTable = null; // rebuild on next access
    return r;
  }

  clearAmendments(): void {
    this.fsmStore.clear();
    this.fsmTable = null; // rebuild on next access
  }

  // ---- build-time transition table ----

  /** The concrete build-time transition table: state -> edges[], with amendments
   * merged in. Built once on first access and cached; rebuilt when amendments
   * change. This is the held state machine that can be queried and exported. */
  transitionTable(): FsmTable {
    if (!this.fsmTable) {
      this.fsmTable = this.buildFsmTable();
    }
    return this.fsmTable;
  }

  /** Rebuild (or force a rebuild of) the transition table from the current
   * catalog and amendments. The state set is the union of named formations and
   * all call-variant start setups (which includes the many EMBEDDED/inline
   * formations not in the named catalog), deduped by geometry. */
  buildFsmTable(): FsmTable {
    // Build a state-key -> geometry map, deduped by geometry.
    const stateGeo = new Map<string, Matchable[]>();
    // Formation NAME -> the state key that ended up holding its geometry. The dedupe below keeps
    // only the FIRST name of each geometry, so a name can be a recognised formation without being a
    // state; an edge labelled with it would dangle and be dropped by every consumer.
    const keyOf = new Map<string, string>();
    /**
     * State key -> what authored it, for the states whose key is NOT their identity (the embedded
     * ones). A named state needs nothing here. See `FsmStateInfo`.
     */
    const embeddedInfo = new Map<string, FsmStateInfo>();
    const addState = (key: string, dancers: Matchable[], info?: FsmStateInfo) => {
      for (const [existingKey, existing] of stateGeo) {
        if (matchFormations(dancers, existing, 1.0) !== null) { keyOf.set(key, existingKey); return existing; }
      }
      stateGeo.set(key, dancers);
      keyOf.set(key, key);
      // ONLY ON A NEW STATE, and only when there is something to record. A setup that folds into a
      // state already registered (a named formation, or an earlier embedded setup with the same
      // geometry) adds no state, so it has no node to label - the surviving node keeps the identity
      // of whatever created IT.
      if (info) embeddedInfo.set(key, info);
      return dancers;
    };
    // THE NAMED HALF IS LEVEL-SCOPED, and that is the whole of Stage 0b. `getUniqueFormations()` is
    // all of `formations.xml` - the right vocabulary for NAMING a board, and the wrong one for a STATE
    // SET, because a programme only lets a caller stand where its own calls begin. MEASURED: the flat
    // list hands the Mainstream FSM 129 named geometries where ms tams reference 42 names (41
    // geometries), and 100 of its named formations are referenced by no ms tam at all.
    //
    // The scope is the CALL SET, so the engine needs no level concept: the level IS the calls
    // registered, which is exactly how `poc/src/data.ts` models it (`sequencerCallsUpTo`).
    //
    // The alternative - "a formation is introduced at the lowest level whose calls can REACH it" - was
    // MEASURED AND REFUSED. Seeding the closure with the 42 geometries ms declares and applying the
    // 273 ms calls (3063 legal applications, 16 s) reaches **78 of the 131 declared named geometries,
    // 34 of them named only ABOVE Mainstream**: `Static MiniWaves RH` via `Boys Run`, `T-Bone DRDR` via
    // `All 8 Circulate`, `T-Bone RDRD` via `Face Left`, `3/4 Lines RH` via `Boys Run`. So "reachable"
    // admits 34 formations no Mainstream call is authored from, and destroys the very gate it was
    // proposed to keep. Reachability is still worth knowing - those 36 geometries (78 reached minus
    // the 42 declared) are exactly the transients Stage 3's modules must ABSORB so they never become
    // states - but it is not the declaration. `test/tools/level-census.mjs` keeps the measurement.
    //
    // WITH THE SCOPE APPLIED THE NAMED HALF ADDS NO GEOMETRY AT ALL: every referenced name is also a
    // registered start setup, so the states are precisely the start setups of the calls registered and
    // the named half only supplies human-readable KEYS. That is the clean statement of the rule.
    for (const f of this.library.referencedFormations()) addState(f.name, f.dancers);
    // Then every call-variant start setup (embedded/inline formations).
    //
    // THE SOURCE CALL TRAVELS WITH EACH ONE. An embedded node's key is `@embed#N` where N is a COUNT of
    // the states registered so far, so it points at nothing a reader can look up; recording the `<tam>`
    // that authored the setup is what makes the node traceable back to a call. See `FsmStateInfo`.
    for (const { dancers, title, from } of this.library.allVariantSetupsWithSource()) {
      addState(`@embed#${stateGeo.size}`, dancers, { embedded: true, title, from });
    }
    const states = [...stateGeo.keys()];
    /**
     * The calls the table enumerates from a board, each with the result the enumeration must judge.
     *
     * The vocabulary is the catalogue's own plus the geometry-derived calls that carry a
     * PRECONDITION. The precondition rule is `searchLegalCalls`'s (legality.ts), for the same
     * reason: a coded PIVOT (`Face Left`, `U-Turn Back`, ...) is legal from every board and lands on
     * the formation it started in, so it would add one invisible self-loop per state (eight calls x
     * every state) and can never be a step of a get-out. A coded RESOLVE is the opposite — `Promenade`
     * WAS exactly that edge, the one a get-out FSM exists to show and the catalogue cannot supply, which
     * is why leaving these out left the table unable to represent the thing it is for. The derived
     * Promenade family has since been removed so it can be hand-authored from tams, so the example is
     * history; the RULE it justifies is not, because the derived `Run`/`Trade`/`Sweep a Quarter` are
     * still coded calls the catalogue's own list does not carry.
     *
     * THE CODE USED TO READ: "each result comes from the SAME application that admitted it ... Not the
     * sequencer's coded-first dispatch - 61 edges (`Boys Trade`, `Girls Run`, `Centers Run` ...) are calls
     * that exist in BOTH vocabularies, and the coded selection path lands them somewhere `knownFormation`
     * cannot name where the catalogue's authored tam lands in a state." THAT DIVERGENCE IS ADJUDICATED
     * (`tryCodedMove` + `engine/test/tools/coded-catalogue-divergence.mjs`): a selection-scoped name is
     * served by its authored tam where the catalogue has an ELIGIBLE authoring for it, and keeps the coded
     * rule where the only authorings are `sequencer="no"` demos (the Run/Trade/Fold families - a demo
     * matched by geometry can move the wrong group). The table now applies EVERY call through this class's
     * own `applyToBoard`, i.e. the application the app PLAYS, so the edge the table shows and the edge the
     * sequencer performs are one answer. (Whole-board coded names whose authored tam disagrees with the rule
     * stay with the rule - `apply-source.ts` - and the table records that rule end too, not the tam's.)
     */
    const enumerable = (board: Board): { call: string; res: ApplyResult }[] => {
      // THE VOCABULARY IS THE CATALOGUE'S LEGAL LIST PLUS THE CODED NAMES; THE APPLICATION AND THE ADMISSION ARE
      // BOTH THE PLAY PATH. `legalCalls` (the applicator's catalogue list) can ADMIT a name the sequencer then
      // refuses: a demo-only scoped name whose coded rule does not apply to the board (`Boys Trade` on a Quarter Tag -
      // the demo tam matched geometrically, the coded selection path refused) was `legalCalls`-true and
      // `applyToBoard`-false. Keeping such a name produced an edge with `endFormation: null` that no re-application
      // could reproduce (MEASURED: 24 of them across the named states, `reading-census.mjs` caught them). A call the
      // sequencer refuses is NOT an edge: the same rule `legalNext` follows ("every listed call applies
      // interactively"). The coded names not in the list are still tried through the play path, so the coded-only
      // calls stay in the vocabulary.
      const candidates = this.legalCalls(board);
      const have = new Set(candidates);
      for (const n of CODED_MOVE_NAMES) if (!have.has(n)) candidates.push(n);
      const out: { call: string; res: ApplyResult }[] = [];
      for (const call of candidates) {
        const res = this.applyToBoard(board, call);
        // A CODED MOVE HAS NO `parallel`, AND THAT IS THE ANSWER RATHER THAN A GAP. `coded-moves.ts` has
        // no partition path at all - a coded pivot or resolve (Face Left, Sweep a Quarter, ...) is a transform
        // of the whole board, so its reading is `whole` by construction, which is what `readingOf` below
        // reports for a result with no `parallel`.
        if (res.legal) out.push({ call, res });
      }
      return out;
    };
    /**
     * The READING of an application: how much of the board it actually moved.
     *
     * THE EXPRESSION IS `reading-census.mjs`'S, deliberately and to the character, because that harness
     * has been computing the readings from the same `ApplyResult` since before the FSM recorded them and
     * `test/reading-census.mjs` now cross-checks the two. Two independent computations that must agree is
     * the point; a second, subtly different formula here would make the cross-check meaningless.
     *
     * `cover >= 8` is how a FULL TILING is told from a PARTIAL one: every dancer is inside some copy of
     * the variant (`groups x variantSize` covers the whole board), as against the partial fallback that
     * moves the boxes that matched and leaves the rest standing.
     */
    const readingOf = (res: ApplyResult): FsmReading => {
      if (!res.parallel) return 'whole';
      const cover = res.parallel.groups.length * res.parallel.variant.dancers.length;
      return cover >= 8 ? 'full-tiling' : 'partial';
    };
    /**
     * An edge's end is one of the table's states, or an EXPLICIT `null`.
     *
     * `legalCalls` admits a call whenever it APPLIES, so a legal application can end on a board the
     * namer refuses (a tied best match, a dancer outside the effective allowance). `recognize` is the
     * narrower, curated recogniser and returns null for many more boards. Two ways a curated name can
     * fail to be a state, and both fall back: it can be null (the board is real but not one of the
     * curated STANDARD_FORMATIONS), or it can name a formation the geometry DEDUPE above folded into
     * another key.
     *
     * WHY THE END IS NOT CLOSED OVER AS A NEW STATE, with the measurement that settled it. The plan
     * was a closure pass: add each unnamed end as a state and enumerate it in turn. MEASURED, that
     * DIVERGES - the geometry of an eight-dancer board is continuous, and the successors of the
     * off-grid setups never close. Taken faithfully to this function's own `addState` dedupe
     * (`matchFormations(dancers, existing, 1.0)`), starting from this table's 155 states:
     *
     *     level 1 alone   1840 NEW geometries   (whole 585, full-tiling 743, partial 512)
     *     closure         3005 states after enumerating 400, still growing
     *
     * A cap would only hide it, and a table of thousands of unnamed `#N` nodes is not a state machine
     * a caller can read. So the END IS RECORDED, NOT INVENTED: `endFormation: null` says the call
     * applies and leaves a board this engine cannot name. That is the honest reading, it keeps the
     * state set at the formations the engine actually knows, and it is exactly what
     * `reading-census.mjs` measured as missing -- those applications used to be dropped from the list
     * altogether, so the FSM recorded NOTHING rather than recording "unnamed".
     *
     * The consumer side used to tolerate it by SKIPPING: `FsmTableEdge.endFormation` is `string | null`
     * and `poc/src/fsm-view.ts` dropped every null end when it built the graph. Schema 2 records WHY the
     * end is null (`FsmEndKind`), which is what lets the view draw the transient rather than hide it and
     * what tells Stage 3 which transients a level bump would close (`out-of-scope`) from those no level
     * will (`novel`).
     *
     * AN END IS RESOLVED BY GEOMETRY WHEN THE NAME FAILS, and without that the new `endKind` field would
     * have been WRONG ON MOST OF ITS EDGES. MEASURED over the 42 named ms states: of the 924 edges the
     * name lookup could not resolve, **496 land on a state's own geometry** - 464 of them on an
     * `@embed#N` state, a node with no name, and 32 on a named state whose namer answer was refused. A
     * table whose nodes are geometries was answering "no target" for edges that end ON a node, because
     * the only way it looked for one was by NAME.
     *
     * THE GEOMETRY MATCH IS UNAMBIGUOUS BY CONSTRUCTION, which is why it is a safe fallback rather than a
     * second, competing naming rule. `addState` FOLDS a candidate into an existing state at exactly this
     * tolerance (`matchFormations(dancers, existing, 1.0)`), so the surviving state geometries are
     * pairwise more than 1.0 apart and a board can match at most one of them. The NAME still wins wherever
     * there is one: it is the readable answer and the one the namer is curated for, and the scan is the
     * fallback for the case the name path structurally CANNOT express - an unnamed node.
     */
    const stateGeometries = [...stateGeo.entries()];
    const enumerate = (state: string): Omit<FsmTableEdge, 'source'>[] => {
      const geo = stateGeo.get(state);
      if (!geo) return [];
      // A NAMED STATE IS ENUMERATED FROM ITS CANONICAL BOARD, which is the same setup path the app
      // uses - ONE rule deliberately, because the alternative is the divergence class this repo keeps
      // paying for: the Set dropdown standing a caller on a zero line while the FSM enumerated the same
      // formation anonymously, so the two disagreed about which calls are legal from it.
      //
      // MEASURED by `test/tools/canonical-identity-probe.mjs`, and it is the reason this is not a small
      // change: identity is what the couple-dependent vocabulary READS, so an anonymous board REFUSES
      // calls that are legal from the real formation. `Normal Lines` gains 56 legal calls (347 -> 403),
      // `Normal Lines Compact` 48, `Eight Chain Thru` 50, `Ocean Waves` 27, `Two-Faced Lines` 9 - all
      // gains, no losses, and every one of them a `Heads ...`/`Sides ...`/`Beaus`/`Belles`/`Couples`
      // call that cannot be evaluated at all without couples. Enumerating the anonymous board was
      // answering "this call is not legal here" for calls the engine simply could not read.
      //
      // ONLY A NAMED STATE THE REGISTRY COVERS IS AFFECTED. `@embed#N` has no name to look up and the
      // other 38 named states have no authority-backed setup, so they stay anonymous - which is also
      // what keeps this from being a vocabulary-wide change: it is four states.
      //
      // The identity is applied ON TOP of the state's OWN board, so the geometry, headings, declared
      // genders and dancer order the enumeration was already using are untouched. If the assignment's
      // spots do not match this geometry, `identifyByAssignment` returns the board UNCHANGED rather
      // than half-identified, so a disagreement degrades to today's behaviour, not to a wrong board.
      const anon = this.boardFromMatchables(geo);
      const board = this.setupIdentifiedBoard(state, anon) ?? anon;
      return enumerable(board).map(({ call, res }) => {
        const reading = readingOf(res);
        if (!res.legal) {
          // Unreachable through `enumerable`, which admits only applications that apply - kept as an
          // explicit classification rather than an undefended `null`, so a future caller of this shape
          // cannot silently lose the distinction.
          return { call, endFormation: null, reading, endKind: 'novel' as const, orientationDelta: 0 };
        }
        const curated = this.matcher.recognize(res.board).name;
        // `named` is what the CORPUS can call the board, `end` is a state of THIS table. Keeping them
        // apart is the whole of `endKind`: a board the corpus names but this table does not model is
        // 'out-of-scope' (the level scope removed it), and one the corpus cannot name either is 'novel'.
        const named = curated !== null && keyOf.has(curated) ? curated : this.matcher.knownFormation(res.board);
        let end: string | null = named === null ? null : keyOf.get(named) ?? null;
        if (end === null) {
          // A `SeqDancer` carries x, y and heading, which is what `matchFormations` reads - it is the
          // same shape `boardFromMatchables` feeds the matcher.
          const dancers = res.board.dancers as unknown as Matchable[];
          for (const [key, g] of stateGeometries) {
            if (matchFormations(dancers, g, 1.0) !== null) { end = key; break; }
          }
        }
        const endKind: FsmEndKind = end !== null ? 'state' : named !== null ? 'out-of-scope' : 'novel';
        return { call, endFormation: end, reading, endKind, orientationDelta: 0 };
      });
    };
    return FsmTable.build(states, enumerate, this.fsmStore.all(), embeddedInfo);
  }

  // ---- transition table persistence ----

  /** Serialise the built transition table to its persisted JSON form. If the
   * table has not been built yet it is built first. */
  serializeFsmTable(): FsmTableData {
    return this.transitionTable().serialize();
  }

  /** Load a previously-serialised transition table (as an object or JSON string)
   * into this Sequencer, skipping the expensive build-time enumeration. Returns
   * false when the data is malformed or unsupported. */
  loadFsmTable(data: FsmTableData | string): boolean {
    const table = FsmTable.load(data);
    if (!table) return false;
    this.fsmTable = table;
    return true;
  }

  /** The schema version of the persisted transition-table format. */
  fsmTableSchemaVersion(): number {
    return FSM_TABLE_SCHEMA_VERSION;
  }

  /** Export the FSM as a full snapshot plus a delta ledger, for submission to a
   * master copy. States are the unique normalised formations; build-time edges
   * come from the stored transition table, and amendments are the user changes. */
  exportFsm(): FsmExport {
    return this.transitionTable().exportFsm();
  }

  /** Build a synthetic board sitting in the named formation (for amendment
   * validation). Assigns home identity (id/couple/gender) by matching the
   * formation's geometry to the home square so the getout search can resolve it. */
  private syntheticBoard(formation: string): Board | null {
    const f = this.library.getNamedFormations().find((x) => x.name === canonicalName(formation));
    if (!f) return null;
    return this.boardFromMatchables(f.dancers);
  }

  /** Build a synthetic board from arbitrary dancer geometry (named or embedded),
   * stamping home identity when the geometry is an 8-dancer home-like square.
   *
   * IDENTITY IS DATA. Home identity (id/couple) comes from matching the geometry to
   * the home square. GENDER comes from the formation's or setup's DECLARED gender
   * when the geometry is not home-like -- it is real catalog data (formations.xml
   * declares one per slot; a call's <tam> declares one per dancer), so it is used
   * rather than invented. Only a dancer with neither is marked 'phantom' (unknown),
   * which gates nothing.
   *
   * The couple is NOT declared anywhere, so away from home it stays UNKNOWN_COUPLE:
   * deriving it from the array index would leak an index into identity, and from
   * there into the matching tie-break, the couple groupings and couple-coherence. */
  private boardFromMatchables(dancers: Matchable[]): Board {
    const home = HOME_DANCERS;
    const m = dancers.length === home.length
      ? matchFormations(
          dancers.map((d) => ({ x: d.x, y: d.y, heading: d.heading })),
          home.map((h) => ({ x: h.x, y: h.y, heading: h.heading })),
        )
      : null;
    return {
      dancers: dancers.map((d, i) => {
        const id = m ? home[m.mapping[i]] : null;
        return {
          id: id ? id.id : i + 1,
          couple: id ? id.couple : UNKNOWN_COUPLE,
          gender: id ? id.gender : (d.gender ?? 'phantom'),
          x: d.x,
          y: d.y,
          heading: d.heading,
        };
      }),
    };
  }

  // ---- module collapse ----

  /** Whether a module can be collapsed into a single composed transformation for a
   * given start formation: the module must exist, its start must be a recognised
   * formation, and NONE of its constituent calls may be non-compositional.
   *
   * A GROUPED ("while") step contributes EVERY group's call to that check - every call of every LANE,
   * since a lane's calls run one after another for the same dancers and each is part of the composed
   * transform. It needs no other rule: each dancer follows exactly one lane per step, so the per-dancer
   * composition below is already the right shape for it - which is what keeps the matrix transform
   * working across the form. */
  moduleCollapsible(module: string, startFormation: string): boolean {
    const calls = this.library.getModule(module);
    if (!calls || calls.length === 0) return false;
    const named = calls.flatMap((c) => (isGroupStep(c) ? c.groups.flatMap((g) => groupCalls(g)) : [stepCall(c) ?? '']));
    if (named.some((n) => this.library.isNonCompositional(n))) return false;
    return this.syntheticBoard(startFormation) !== null;
  }

  /** Collapse a module into a single per-dancer composed matrix for the given
   * start formation, by replaying the sequence and composing each dancer's
   * start->end matrix via mul5. Returns null when not collapsible. The composed
   * matrices are keyed by dancer id. */
  collapseModule(module: string, startFormation: string): { matrices: Map<number, Mat5>; endFormation: string | null } | null {
    if (!this.moduleCollapsible(module, startFormation)) return null;
    const calls = this.library.getModule(module)!;
    let board = this.syntheticBoard(startFormation)!;
    const startById = new Map(board.dancers.map((d) => [d.id, d]));
    for (const c of calls) {
      const res = typeof c === 'string' ? this.applicator.applyToBoard(board, c) : this.applicator.applyStep(board, c);
      if (!res.legal) return null;
      board = res.board;
    }
    const endById = new Map(board.dancers.map((d) => [d.id, d]));
    const matrices = new Map<number, Mat5>();
    for (const [id, sd] of startById) {
      const ed = endById.get(id);
      if (!ed) continue;
      matrices.set(id, dancerMatrix(sd.x, sd.y, sd.heading, ed.x, ed.y, ed.heading));
    }
    return { matrices, endFormation: this.matcher.knownFormation(board) };
  }

  // ---- sequence animation & analysis ----

  stepBeats(board: Board, name: string): number {
    return this.analyzer.stepBeats(board, name);
  }

  /** Total beats of a flat sequence replayed from `startBoard` (default: the
   * home squared set). Pass the board the sequence actually started from - e.g.
   * one jumped to with setFormation - so playback agrees with the live board. */
  sequenceBeats(flat: ModuleStep[], startBoard?: Board): number {
    return this.analyzer.sequenceBeats(flat, startBoard);
  }

  /** The board at a global beat of a flat sequence replayed from `startBoard`
   * (default: the home squared set). */
  evaluateSequence(flat: ModuleStep[], beat: number, startBoard?: Board): { board: Board; beats: number } {
    return this.analyzer.evaluateSequence(flat, beat, startBoard);
  }

  /** Where a flat sequence stops being playable, or null when it plays all the way. A caller that
   * draws a sequence should say so rather than let the last frame silently render the board before
   * the call that could not be played - see `SequenceAnalyzer.sequenceStop`. */
  sequenceStop(flat: ModuleStep[], startBoard?: Board): SequenceStop | null {
    return this.analyzer.sequenceStop(flat, startBoard);
  }

  sequenceInfo(flat: ModuleStep[], beat: number, startBoard?: Board): { name: string; variant: CallBundle; mapping: number[] } | null {
    return this.analyzer.sequenceInfo(flat, beat, startBoard);
  }

  phrasesForBeats(beats: number): number {
    return this.analyzer.phrasesForBeats(beats);
  }

  validateSegment(flat: ModuleStep[]): { totalBeats: number; phrases: number; complete64: boolean; remainder: number } {
    return this.analyzer.validateSegment(flat);
  }

  isZero(flat: string[]): boolean {
    return this.analyzer.isZero(flat);
  }

  buildTip(figures: string[][]): { calls: string[]; legal: boolean; totalBeats: number; phrases: number; complete64: boolean; reason?: string } {
    return this.analyzer.buildTip(figures);
  }

  // ---- getout / getin / fixIt ----

  /**
   * THE SOLVER QUERIES TAKE A BOARD, and default to the session's own.
   *
   * `opts.board` is additive: every existing call site passes the same options object it did, and `this.board` is
   * still the default, so the session style is untouched. What it removes is the `setBoard`-then-search ordering trap
   * 13 records — the search read `this.board` silently, so a caller that forgot the setter got an answer about a
   * different board, and the failure was an empty path rather than an error. `poc-teacher/src/formation-table.ts` is
   * the witness: its get-in/get-out loop is now `startBoard()` plus explicit boards, with no `reset` in it.
   */
  getout(opts: { target?: string; maxCalls?: number; budget?: number; board?: Board } = {}): string[] | null {
    return this.solver.getout(opts.board ?? this.board, opts);
  }

  getin(opts: { target?: string; maxCalls?: number; budget?: number; board?: Board } = {}): string[] | null {
    return this.solver.getin(opts.board ?? this.board, opts);
  }

  fixIt(opts: { target?: string; depth?: number; board?: Board } = {}): string[] {
    return this.solver.fixIt(opts.board ?? this.board, opts);
  }

  /** What the LAST getout/getin/fixIt cost, in the terms that separate the two complexity
   * terms. Only populated when `setCollectStats(true)`. See `SearchStats`. */
  searchStats(): SearchStats {
    return this.solver.searchStats();
  }

  /** Turn search-cost counting on (it is off by default: the counters are on the hottest path
   * in the engine, and only a measurement wants them). */
  setCollectStats(on: boolean): void {
    this.config.collectStats = on;
  }

  /** The one-call get-out, from `board` or from the session's own. See `getout`. */
  matrixGetout(board: Board = this.board): string[] | null {
    return this.solver.matrixGetout(board);
  }

  closenessToHome(board: Board = this.board): number {
    return this.solver.closenessToHome(board);
  }

  // ---- subsets & parallel ----

  subsetOf(board: Board, group: string): number[][] | null {
    return this.grouping.subsetOf(board, group);
  }

  parallelApplicable(board: Board, group: string, callName: string): { subsets: number[][] | null; legalOnAll: boolean; illegalSubsets: number[][] } {
    return this.grouping.parallelApplicable(board, group, callName);
  }

  // ---- ghosts & occupancy ----

  physicalDancers(board: Board): SeqDancer[] {
    return board.dancers.filter((d) => !d.isGhost);
  }

  /** The remembered direction each physical dancer last turned (left/right), keyed
   * by dancer id. Non-compositional calls may depend on this metadata. */
  lastTurnDirections(board: Board = this.board): Record<number, 'left' | 'right'> {
    const out: Record<number, 'left' | 'right'> = {};
    for (const d of board.dancers) {
      if (d.isGhost) continue;
      if (d.lastTurnDir) out[d.id] = d.lastTurnDir;
    }
    return out;
  }

  /**
   * Pairs of dancers whose BODIES overlap on this board.
   *
   * WAS A CENTRE-DISTANCE TEST and that was the wrong measure — the repository recorded the 1.0-versus-
   * 1e-3 disagreement between this and `BODY_COLLISION_MIN` without noticing that neither could be
   * right, because a dancer is not round. `bodies.ts` owns the argument; the short version is that
   * partners stand 2.0 apart facing the SAME way (clear) while two dancers 0.5 apart FACING EACH OTHER
   * overlap, and no threshold on centre distance separates those two cases.
   *
   * `eps` is retained as the slack callers can pass; the body model supplies the actual extents. The
   * default is `BODY_OVERLAP_EPS`, which is the tolerance the model itself uses, so the default reading
   * matches `bodyOverlap`.
   */
  collisions(board: Board, eps = BODY_OVERLAP_EPS): { id1: number; id2: number }[] {
    const ds = board.dancers.filter((d) => !d.isGhost);
    const out: { id1: number; id2: number }[] = [];
    for (let i = 0; i < ds.length; i++) {
      for (let j = i + 1; j < ds.length; j++) {
        // Deliberately the SAME predicate as `bodyOverlap`, not a second copy of the geometry.
        if (bodyGap(ds[i], ds[j]) < -eps) out.push({ id1: ds[i].id, id2: ds[j].id });
      }
    }
    return out;
  }

  /**
   * The closest body pair on a board, or null when there is nothing to compare. The REPORTING form of
   * `collisions`: a caller that wants the worst offender and how bad it is, not a boolean.
   */
  closestBodies(board: Board): BodyPair | null {
    return worstBodyGap(board);
  }

  /**
   * Body collisions anywhere in a whole sequence's ANIMATION, which is the question the per-board
   * `collisions` cannot answer.
   *
   * WHY THIS EXISTS. `collisions` inspects ONE board — in practice an endpoint — and an endpoint is
   * exactly where a call that walks two dancers through each other is LEAST likely to look wrong. The
   * squared-set `Dosado` is the worked example: its endpoint is a clean 2.000, while mid-motion two
   * bodies reach -0.390 of penetration. Nothing in the engine looked between the endpoints.
   *
   * Samples on a fixed beat grid (the `STEP = 0.5` convention `sequence-anim-collision-scan.mjs` uses,
   * so the tool and the guard agree by construction) and returns the worst pair found, or null when the
   * walk is clear throughout.
   */
  bodyCollisionsAt(flat: ModuleStep[], startBoard?: Board, step = 0.5): BodyPair | null {
    const start = startBoard ?? this.board;
    const beats = this.sequenceBeats(flat, start);
    if (beats <= 0) return null;
    let worst: BodyPair | null = null;
    for (let b = 0; b <= beats + EXACT_TOL; b += step) {
      const board = this.evaluateSequence(flat, Math.min(b, beats), start).board;
      const found = worstBodyGap(board);
      if (found && (!worst || found.gap < worst.gap)) worst = found;
    }
    return worst;
  }
}
