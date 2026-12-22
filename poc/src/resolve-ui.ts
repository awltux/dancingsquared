// THE RESOLVE PANEL: suggest calls from a lattice state, ask about ends that are not declared, find a path home.
//
// Asked for as: "A feature that expands the edges of the FSM that tries to resolve the dancers to their home position.
// The app should suggest calls and the user should be asked whether end formation is valid (if it doesn't already
// exist)" - and "It should be possible to use arbitrary calls within a level to suggest possible call sequences from
// any formation."
//
// EVERY RULE IS THE ENGINE'S: the declared families are `declaredFamilyKeys` of the level's own vocabulary, the state is
// `latticeStateOf`, the suggestions are `latticeEdges` (the engine's `legalCalls` + `applyToBoard`, classified), the
// question's score is `validityScore`, and the path home is `resolveFrom`. This file builds DOM around them and stores
// the user's answers; the ordering of the suggestions and the meaning of an answer live in the pure `resolve-view.ts`.
//
// THE COST IS REAL, so work is announced before it blocks the thread: building the level's Sequencer and the first
// `latticeEdges` (a `legalCalls` sweep) each take seconds, and every "Suggest calls" from a new state does too. The
// status line says what is happening; the buttons ignore a second press while one is running.

import {
  Sequencer,
  boardOfLattice,
  declaredFamilyKeys,
  homeStates,
  latticeEdges,
  latticeStateOf,
  latticeStateOfGeometry,
  makeSquaredSet,
  resolveFrom,
  validityScore,
} from 'dancing-squared-engine';
import type { LatticeEdge, LatticeState } from 'dancing-squared-engine';

import { el } from './dom';
import { availableLevels, formationsXmlText, movesXmlText, sequencerCallsUpTo } from './data';
import {
  acceptFamily,
  acceptFormation,
  declaredWithUser,
  emptyValidations,
  formationKey,
  orderedSuggestions,
  readValidations,
  refuseEnd,
  RESOLVE_STORE_KEY,
  writeValidations,
  type Suggestion,
  type Validations,
} from './resolve-view';

/** Let the browser paint the status line before the synchronous engine work blocks the thread. */
const nextPaint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/** The engine's `LatticeEdge` as the pure module's `Suggestion`. */
const asSuggestion = (e: LatticeEdge): Suggestion => ({ call: e.call, kind: e.end.kind, family: e.end.family });

/** The panel's controller: module-private, so only `initResolve` hands it out (as its one published method). */
class ResolveController {
  private readonly levelSel = el<HTMLSelectElement>('resolveLevel');
  private readonly startSel = el<HTMLSelectElement>('resolveStart');
  private readonly suggestBtn = el<HTMLButtonElement>('resolveSuggest');
  private readonly pathBtn = el<HTMLButtonElement>('resolvePath');
  private readonly homeBtn = el<HTMLButtonElement>('resolveHome');
  private readonly statusEl = el<HTMLSpanElement>('resolveStatus');
  private readonly stateEl = el<HTMLDivElement>('resolveState');
  private readonly listEl = el<HTMLDivElement>('resolveCalls');

  private seq: Sequencer | null = null;
  private validations: Validations = emptyValidations();
  private declared = new Set<string>();
  private home: readonly LatticeState[] = [];
  private state: LatticeState | null = null;
  private starts: { label: string; state: LatticeState }[] = [];
  private edges: LatticeEdge[] = [];
  private started = false;
  private busy = false;
  private builtLevel = '';

  constructor() {
    for (const lv of availableLevels()) this.levelSel.add(new Option(lv.toUpperCase(), lv));
    this.levelSel.value = availableLevels().includes('ms') ? 'ms' : (availableLevels()[0] ?? '');
    this.suggestBtn.addEventListener('click', () => void this.suggest());
    this.pathBtn.addEventListener('click', () => void this.findPath());
    this.homeBtn.addEventListener('click', () => {
      if (this.home[0] !== undefined) this.setState(this.home[0], 'back at the home square');
    });
    this.startSel.addEventListener('change', () => {
      const start = this.starts[Number(this.startSel.value)];
      if (start !== undefined) this.setState(start.state, `starting from ${start.label}`);
    });
    this.levelSel.addEventListener('change', () => {
      if (this.started) void this.prepare();
    });
  }

  /** The Resolve mode is on screen: build the lattice the first time, and never again until the level changes. */
  show(): void {
    if (this.started) return;
    this.started = true;
    void this.prepare();
  }

  /** Build the level's vocabulary and the declared families, and open on the home square. */
  private async prepare(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const level = this.levelSel.value;
    this.statusEl.textContent = `building the ${level.toUpperCase()} lattice (the Sequencer and its families)…`;
    this.listEl.textContent = '';
    await nextPaint();
    try {
      this.validations = readValidations(safeGet(RESOLVE_STORE_KEY));
      const seq = new Sequencer(movesXmlText, formationsXmlText, []);
      for (const c of sequencerCallsUpTo(level)) seq.register(c.name, c.xml);
      seq.setActiveLevel(level);
      const declared = declaredFamilyKeys([
        ...seq.getUniqueFormations(),
        ...seq.allVariantSetups().map((dancers, i) => ({ name: `@embed#${i}`, dancers })),
      ]);
      this.seq = seq;
      this.builtLevel = level;
      this.declared = declaredWithUser(declared, this.validations);
      this.home = homeStates();
      const homeState = latticeStateOf(makeSquaredSet(), this.declared);
      if (homeState === null) throw new Error('the home square is not a lattice state');
      // THE STARTS: the four home rotations, and every declared state one call from home - so "from any formation"
      // begins with the reachable neighbourhood rather than an empty box. One `legalCalls` sweep, once per level.
      this.statusEl.textContent = `finding the calls from home (${this.declared.size} declared families)…`;
      await nextPaint();
      const fromHome = latticeEdges(seq, this.home[0], this.declared);
      this.starts = this.home.map((s, i) => ({ label: `Home ${i * 90}°`, state: s }));
      for (const edge of fromHome) {
        if (edge.end.kind === 'state' && edge.end.state !== null) {
          this.starts.push({ label: `${edge.call} → ${this.describe(edge.end.state)}`, state: edge.end.state });
        }
      }
      // ANY NAMED FORMATION: every eight-dancer name the level carries whose geometry is a symmetric cardinal board
      // gets its ONE canonical labelled state (`latticeStateOfGeometry`); the names that face diagonally (Circle,
      // Promenade, ...) are outside the construction and are not offered. A state already in the list by key is not
      // repeated, and the names are sorted so the picker is stable.
      const seen = new Set(this.starts.map((s) => s.state.key));
      const namedFormations = [...seq.getUniqueFormations()].sort((a, b) => a.name.localeCompare(b.name));
      for (const f of namedFormations) {
        if (f.dancers.length !== 8) continue;
        const state = latticeStateOfGeometry(f.dancers);
        if (state === null || seen.has(state.key)) continue;
        seen.add(state.key);
        this.starts.push({ label: f.name, state });
      }
      this.startSel.innerHTML = '';
      this.starts.forEach((s, i) => this.startSel.add(new Option(s.label, String(i))));
      this.startSel.value = '0';
      this.setState(homeState, `home square · ${this.declared.size} declared families`);
    } catch (err) {
      this.statusEl.textContent = `✗ ${(err as Error).message}`;
    } finally {
      this.busy = false;
    }
  }

  /** The state's name: its named formation when the engine knows one, the family's spots otherwise. */
  private describe(state: LatticeState): string {
    const named = this.seq?.knownFormation(boardOfLattice(state)) ?? null;
    return named ?? `lattice state (${state.family.split(' ').length} spots)`;
  }

  private setState(state: LatticeState, note: string): void {
    this.state = state;
    this.edges = [];
    this.listEl.textContent = '';
    const homeIndex = this.home.findIndex((h) => h.key === state.key);
    const where = homeIndex >= 0 ? `HOME square, rotation ${homeIndex * 90}°` : this.describe(state);
    this.stateEl.textContent = `State: ${where} — ${note}.`;
  }

  /** List the legal calls from the current state, each with the verdict its end has. */
  private async suggest(): Promise<void> {
    const seq = this.seq;
    const state = this.state;
    if (seq === null || state === null || this.busy) return;
    this.busy = true;
    this.statusEl.textContent = 'finding the legal calls from this state…';
    await nextPaint();
    try {
      this.edges = latticeEdges(seq, state, this.declared);
      this.renderEdges();
      this.statusEl.textContent = `${this.edges.length} legal call(s) from this state`;
    } catch (err) {
      this.statusEl.textContent = `✗ ${(err as Error).message}`;
    } finally {
      this.busy = false;
    }
  }

  /** Draw the suggestions: known first, then the new families, then the off-construction ends, then the refused. */
  private renderEdges(): void {
    this.listEl.textContent = '';
    const ordered = orderedSuggestions(this.edges.map(asSuggestion), this.validations);
    const byCall = new Map(this.edges.map((e) => [e.call, e]));
    for (const { suggestion, verdict } of ordered) {
      const edge = byCall.get(suggestion.call);
      if (edge === undefined) continue;
      const row = document.createElement('div');
      row.className = `resolve-call resolve-${verdict}`;
      const score = validityScore(edge.endBoard, this.declared);
      const missing = score.components.filter((c) => c.points < c.max).map((c) => c.name);
      const label = document.createElement('b');
      label.textContent = suggestion.call;
      row.append(label);
      const note = document.createElement('span');
      note.className = 'part';
      if (verdict === 'known') {
        note.textContent = ` → ${edge.end.state ? this.describe(edge.end.state) : 'a declared state'}`;
        row.append(note);
        const take = document.createElement('button');
        take.textContent = 'Take';
        take.title = 'Apply this call and move the state to its end (a declared formation state).';
        take.addEventListener('click', () => this.apply(edge));
        row.append(take);
      } else if (verdict === 'refused') {
        note.textContent = ' — refused earlier';
        row.append(note);
      } else {
        note.textContent = verdict === 'new-family'
          ? ` — a new family (score ${score.score}/100; missing: ${missing.join(', ') || 'nothing'})`
          : ` — not a formation state (score ${score.score}/100; missing: ${missing.join(', ') || 'nothing'})`;
        row.append(note);
        const ask = document.createElement('div');
        ask.className = 'resolve-ask';
        const q = document.createElement('span');
        q.textContent = verdict === 'new-family'
          ? 'Is this end formation valid? A yes adds its spot set to the declared families.'
          : 'Is this end formation valid? A yes records it; the lattice only takes symmetric cardinal boards.';
        ask.append(q);
        const yes = document.createElement('button');
        yes.textContent = verdict === 'new-family' ? 'Yes, add the family' : 'Yes, record it';
        yes.addEventListener('click', () => this.answerYes(edge, score.score, verdict));
        const no = document.createElement('button');
        no.textContent = 'No';
        no.addEventListener('click', () => this.answerNo(edge));
        ask.append(yes, no);
        row.append(ask);
      }
      this.listEl.append(row);
    }
  }

  /** Apply a known call: the state becomes its declared end state. */
  private apply(edge: LatticeEdge): void {
    if (edge.end.kind !== 'state' || edge.end.state === null) return;
    this.setState(edge.end.state, `after "${edge.call}"`);
    this.statusEl.textContent = `applied "${edge.call}"`;
  }

  private answerYes(edge: LatticeEdge, score: number, verdict: string): void {
    const at = new Date().toISOString();
    if (edge.end.kind === 'undeclared-family' && edge.end.family !== null) {
      this.validations = acceptFamily(this.validations, edge.end.family, score, at);
      this.declared = declaredWithUser(this.declared, this.validations);
      safeSet(RESOLVE_STORE_KEY, writeValidations(this.validations));
      this.statusEl.textContent = `accepted: the new family is now declared for this browser (${this.validations.families.length} accepted)`;
      // The end is a declared state now: the same edge becomes a KNOWN one, and can be taken. (The state does not move
      // on a yes - the caller must still choose the call.)
      this.renderEdges();
      return;
    }
    this.validations = acceptFormation(this.validations, formationKey(edge.endBoard.dancers), edge.call, score, at);
    safeSet(RESOLVE_STORE_KEY, writeValidations(this.validations));
    this.statusEl.textContent = `recorded as a valid formation (${this.validations.formations.length} recorded) · ${verdict}`;
    this.renderEdges();
  }

  private answerNo(edge: LatticeEdge): void {
    const at = new Date().toISOString();
    this.validations = refuseEnd(this.validations, edge.call, edge.end.kind, edge.end.family, at);
    safeSet(RESOLVE_STORE_KEY, writeValidations(this.validations));
    this.statusEl.textContent = `refused "${edge.call}" - not asked again`;
    this.renderEdges();
  }

  /** Bounded breadth-first search from the state to the nearest home square. */
  private async findPath(): Promise<void> {
    const seq = this.seq;
    const state = this.state;
    if (seq === null || state === null || this.busy) return;
    this.busy = true;
    this.statusEl.textContent = 'searching for a path home (expanding up to 6 states)…';
    await nextPaint();
    try {
      const result = resolveFrom(seq, state, this.declared, { maxCalls: 3, maxStates: 6 });
      this.statusEl.textContent = result.found
        ? `path home in ${result.calls.length} call(s): ${result.calls.length === 0 ? 'you are home' : result.calls.join(' → ')}` +
          (result.pending.length > 0 ? ` (${result.pending.length} undeclared end(s) recorded, not followed)` : '')
        : `no path home within 3 calls / 6 states (visited ${result.visited}, expanded ${result.expanded})`;
    } catch (err) {
      this.statusEl.textContent = `✗ ${(err as Error).message}`;
    } finally {
      this.busy = false;
    }
  }
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable or full: the answer still holds for this session.
  }
}

let instance: ResolveController | null = null;

/** The Resolve panel's controller, built once (its constructor only wires the controls; nothing heavy). */
export function initResolve(): { show(): void } {
  instance ??= new ResolveController();
  return instance;
}
