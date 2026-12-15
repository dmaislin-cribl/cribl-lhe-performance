/**
 * Lake vs Lakehouse: one search over Cribl Lake (or any federated dataset) and
 * the same search over a Lakehouse dataset, timed head to head.
 *
 * The workbench can already time both — a size sweep with Federated in it — but
 * it runs every Lakehouse step, then the Federated step, so the two sides are
 * measured minutes or hours apart and whatever changed in between (cache, load,
 * the data) lands on one side only. This page interleaves them instead: each
 * repetition runs both, alternating which goes first, against identical
 * absolute bounds. That is what makes "Lakehouse was 6× faster" a claim about
 * the two stores rather than about when each was measured.
 *
 * The usual case is a pair made by *Copy Lake to Lakehouse*: the copied range is
 * offered as a window of its own, because outside it the Lakehouse side has no
 * data and the comparison would be timing an empty search.
 *
 * Everything here is pure; the page owns the network and the run log.
 */

import type { RunRecord } from './appSettings';
import { classifyDataset, classifySearch, type DatasetCatalog } from './federated';
import { cliffsDelta, hodgesLehmann, interpretDelta, mannWhitney, MIN_COMPARE_SAMPLES, type EffectSize } from './perfStats';
import { deriveDataset, isRunnable, makeSearch, MAX_NAME_LENGTH, MAX_SEARCHES, setCounterpart, uniqueName, type SavedSearch, type SearchLibrary } from './searches';
import { countsAgree, quantile, summarizeSamples } from './stats';
import { isFederated } from './tiers';
import { toCsv, toMarkdown } from './exportResults';

export type Side = 'lake' | 'lakehouse';

export const DEFAULT_REPETITIONS = 10;
export const MAX_REPETITIONS = 100;
/** Window id the copied range is recorded under. */
export const COPIED_WINDOW_ID = 'COPY';
/** Session notes start with this, so the page can find its own sessions again. */
export const SESSION_NOTE = 'Lake vs Lakehouse';
/** Below this p-value, with a non-negligible effect, a difference is called. */
export const ALPHA = 0.05;

export interface H2HWindow {
  id: string;
  label: string;
  earliestSec: number;
  latestSec: number;
}

export interface H2HStep {
  side: Side;
  windowId: string;
  /** False for the warm-up each side gets per window. */
  measured: boolean;
  /** 0 for the warm-up, then 1..repetitions. */
  repetition: number;
}

/**
 * Run order: per window, one warm-up on each side, then each repetition runs
 * both sides — Lake first on odd repetitions, Lakehouse first on even ones — so
 * neither side always benefits from going second.
 */
export function planSteps(windows: { id: string }[], repetitions: number): H2HStep[] {
  const steps: H2HStep[] = [];
  for (const window of windows) {
    steps.push({ side: 'lake', windowId: window.id, measured: false, repetition: 0 });
    steps.push({ side: 'lakehouse', windowId: window.id, measured: false, repetition: 0 });
    for (let repetition = 1; repetition <= repetitions; repetition += 1) {
      const order: Side[] = repetition % 2 ? ['lake', 'lakehouse'] : ['lakehouse', 'lake'];
      for (const side of order) steps.push({ side, windowId: window.id, measured: true, repetition });
    }
  }
  return steps;
}

export interface PairCandidate {
  lake: SavedSearch;
  lakehouse: SavedSearch;
}

/**
 * Paired searches (`counterpartId`) where one side reads federated data and the
 * other a Lakehouse dataset, oriented Lake first. Pairs the catalog cannot
 * classify are left out; the page lets the operator pick two searches by hand.
 */
export function findPairs(library: SearchLibrary, catalog: DatasetCatalog | null): PairCandidate[] {
  const byId = new Map(library.searches.map((search) => [search.id, search]));
  const pairs: PairCandidate[] = [];
  const seen = new Set<string>();
  for (const search of library.searches) {
    const other = search.counterpartId ? byId.get(search.counterpartId) : undefined;
    if (!other || seen.has(search.id) || seen.has(other.id)) continue;
    seen.add(search.id);
    seen.add(other.id);
    const a = classifySearch(search.text, catalog);
    const b = classifySearch(other.text, catalog);
    if (a === 'federated' && b === 'lakehouse') pairs.push({ lake: search, lakehouse: other });
    else if (a === 'lakehouse' && b === 'federated') pairs.push({ lake: other, lakehouse: search });
  }
  return pairs;
}

/** The engine a Lakehouse search's dataset is stored on, when the catalog says. */
export function lakehouseEngineOf(text: string, catalog: DatasetCatalog | null): string | null {
  const named = deriveDataset(text);
  if (!named || named.includes(',') || /[*?]/.test(named)) return null;
  return catalog?.get(named)?.engine ?? null;
}

export interface H2HPlan {
  lake: Pick<SavedSearch, 'id' | 'name' | 'text'> | null;
  lakehouse: Pick<SavedSearch, 'id' | 'name' | 'text'> | null;
  windows: H2HWindow[];
  repetitions: number;
  /** Size of the engine the Lakehouse side runs on, as a tier id. */
  engineTier: string;
}

export function validatePlan(plan: H2HPlan): string | null {
  if (!plan.lake) return 'Choose the Lake (federated) search.';
  if (!plan.lakehouse) return 'Choose the Lakehouse search.';
  if (plan.lake.id === plan.lakehouse.id) return 'Choose two different searches.';
  if (!isRunnable(plan.lake) || !isRunnable(plan.lakehouse)) return 'Both searches need a dataset term and a query.';
  if (!plan.windows.length) return 'Choose at least one time window.';
  if (plan.windows.some((window) => !(window.latestSec > window.earliestSec))) return 'A window ends before it starts.';
  if (!Number.isInteger(plan.repetitions) || plan.repetitions < 1 || plan.repetitions > MAX_REPETITIONS) {
    return `Repetitions must be a whole number from 1 to ${MAX_REPETITIONS}.`;
  }
  if (!plan.engineTier || isFederated(plan.engineTier)) return 'Choose the engine the Lakehouse search runs on.';
  return null;
}

export function planWarnings(plan: H2HPlan, catalog: DatasetCatalog | null): string[] {
  const warnings: string[] = [];
  if (plan.repetitions < MIN_COMPARE_SAMPLES) {
    warnings.push(
      `Under ${MIN_COMPARE_SAMPLES} repetitions there is no significance test — the results show medians only.`,
    );
  }
  if (plan.lake && classifySearch(plan.lake.text, catalog) === 'lakehouse') {
    warnings.push(`${plan.lake.name} reads a Lakehouse dataset, so the "Lake" side is not federated.`);
  }
  if (plan.lakehouse && classifySearch(plan.lakehouse.text, catalog) === 'federated') {
    warnings.push(`${plan.lakehouse.name} reads a federated dataset, so the "Lakehouse" side does not use an engine.`);
  }
  return warnings;
}

export interface SideSummary {
  /** Successful timed runs. */
  n: number;
  /** Timed runs that failed. */
  failed: number;
  medianMs: number | null;
  p90Ms: number | null;
  minMs: number | null;
  maxMs: number | null;
  cv: number | null;
  /** Median billable CPU per run, ms. Federated searches are billed on it. */
  billableCpuMs: number | null;
  /** The event count every run agreed on; null when unknown or when runs disagreed. */
  events: number | null;
  /** False when runs on this side returned different counts — the data moved. */
  countsStable: boolean;
}

export interface WindowResult {
  windowId: string;
  label: string;
  lake: SideSummary;
  lakehouse: SideSummary;
  /** Lake median / Lakehouse median: above 1 means Lakehouse was faster. */
  speedup: number | null;
  /** Hodges-Lehmann shift, Lakehouse minus Lake, ms: negative means Lakehouse was faster. */
  shiftMs: number | null;
  p: number | null;
  /** Why there is no p-value, when there is none. */
  pReason: string;
  /** Cliff's delta, positive when Lakehouse was faster. */
  delta: number | null;
  effect: EffectSize | null;
  /** Whether both sides returned the same events: null when either is unknown. */
  countsMatch: boolean | null;
  verdict: string;
}

function sideOf(run: RunRecord): Side {
  return isFederated(run.engine) ? 'lake' : 'lakehouse';
}

function summarizeSide(runs: RunRecord[]): SideSummary {
  const timed = runs.filter((run) => run.measured);
  const ok = timed.filter((run) => run.status === 'Success' && typeof run.totalMs === 'number');
  const times = ok.map((run) => run.totalMs as number);
  const summary = summarizeSamples(times);
  const counts = ok.map((run) => run.totalEventCount);
  const known = counts.filter((value): value is number => typeof value === 'number');
  const stable = countsAgree(counts);
  const cpu = ok.map((run) => run.billableCpuMs).filter((value): value is number => typeof value === 'number');
  return {
    n: ok.length,
    failed: timed.length - ok.length,
    medianMs: summary.median,
    p90Ms: quantile(times, 0.9),
    minMs: summary.min,
    maxMs: summary.max,
    cv: summary.cv,
    billableCpuMs: quantile(cpu, 0.5),
    events: stable && known.length ? known[0] : null,
    countsStable: stable,
  };
}

function times(runs: RunRecord[]): number[] {
  return runs
    .filter((run) => run.measured && run.status === 'Success' && typeof run.totalMs === 'number')
    .map((run) => run.totalMs as number);
}

export function formatRatio(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return '—';
  return ratio >= 10 ? `${Math.round(ratio)}×` : `${ratio.toFixed(1)}×`;
}

function verdictFor(result: Omit<WindowResult, 'verdict'>): string {
  const { lake, lakehouse, speedup, p, effect } = result;
  if (!lake.n || !lakehouse.n) return 'Not enough successful runs to compare.';
  if (result.countsMatch === false) return 'Not comparable: the two sides returned different events.';
  if (p === null) {
    if (speedup === null) return 'No verdict.';
    const faster = speedup >= 1 ? 'Lakehouse' : 'Lake';
    return `${faster} median ${formatRatio(speedup >= 1 ? speedup : 1 / speedup)} faster — too few runs to call it.`;
  }
  if (p >= ALPHA || effect === 'negligible' || speedup === null) return 'No clear difference.';
  return speedup >= 1
    ? `Lakehouse is ${formatRatio(speedup)} faster (${effect} effect).`
    : `Lake is ${formatRatio(1 / speedup)} faster (${effect} effect).`;
}

/**
 * Results per window for one head-to-head session's runs. A run's side comes
 * from where it was filed — Federated is the Lake side, any engine size the
 * Lakehouse side — so a search the server ran somewhere unexpected is counted
 * where it actually ran.
 */
export function summarizeRuns(runs: RunRecord[], labels: Record<string, string> = {}): WindowResult[] {
  const windowIds: string[] = [];
  // The log is newest first; windows read in the order they were run.
  for (const run of [...runs].reverse()) if (!windowIds.includes(run.window)) windowIds.push(run.window);
  return windowIds.map((windowId) => {
    const inWindow = runs.filter((run) => run.window === windowId);
    const lakeRuns = inWindow.filter((run) => sideOf(run) === 'lake');
    const lakehouseRuns = inWindow.filter((run) => sideOf(run) === 'lakehouse');
    const lake = summarizeSide(lakeRuns);
    const lakehouse = summarizeSide(lakehouseRuns);
    const lakeTimes = times(lakeRuns);
    const lakehouseTimes = times(lakehouseRuns);
    const test = mannWhitney(lakeTimes, lakehouseTimes);
    const delta = cliffsDelta(lakeTimes, lakehouseTimes);
    const partial: Omit<WindowResult, 'verdict'> = {
      windowId,
      label: labels[windowId] ?? (windowId === COPIED_WINDOW_ID ? 'Copied range' : windowId),
      lake,
      lakehouse,
      speedup: lake.medianMs !== null && lakehouse.medianMs ? lake.medianMs / lakehouse.medianMs : null,
      shiftMs: hodgesLehmann(lakeTimes, lakehouseTimes),
      p: test.p,
      pReason: test.reason,
      delta,
      effect: interpretDelta(delta),
      countsMatch: lake.events !== null && lakehouse.events !== null ? lake.events === lakehouse.events : null,
    };
    return { ...partial, verdict: verdictFor(partial) };
  });
}

/** Sessions this page ran, newest first. */
export function headToHeadSessions<S extends { notes: string; startedAt: string }>(sessions: S[]): S[] {
  return sessions
    .filter((session) => session.notes.startsWith(SESSION_NOTE))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

function seconds(ms: number | null): string {
  return ms === null ? '' : (ms / 1000).toFixed(2);
}

const HEADER = [
  'Window',
  'Lake n',
  'Lake median s',
  'Lake p90 s',
  'Lakehouse n',
  'Lakehouse median s',
  'Lakehouse p90 s',
  'Speedup',
  'Shift s',
  'p',
  "Cliff's delta",
  'Lake events',
  'Lakehouse events',
  'Lake billable CPU s',
  'Verdict',
];

function rows(results: WindowResult[]): unknown[][] {
  return results.map((result) => [
    result.label,
    result.lake.n,
    seconds(result.lake.medianMs),
    seconds(result.lake.p90Ms),
    result.lakehouse.n,
    seconds(result.lakehouse.medianMs),
    seconds(result.lakehouse.p90Ms),
    result.speedup === null ? '' : result.speedup.toFixed(2),
    seconds(result.shiftMs),
    result.p === null ? '' : result.p.toPrecision(2),
    result.delta === null ? '' : result.delta.toFixed(2),
    result.lake.events ?? '',
    result.lakehouse.events ?? '',
    seconds(result.lake.billableCpuMs),
    result.verdict,
  ]);
}

export function resultsToCsv(results: WindowResult[]): string {
  return toCsv([HEADER, ...rows(results)]);
}

export function resultsToMarkdown(results: WindowResult[], meta: Record<string, string> = {}): string {
  const lines = Object.entries(meta).map(([key, value]) => `- **${key}:** ${value}`);
  return [...lines, ...(lines.length ? [''] : []), toMarkdown(HEADER, rows(results))].join('\n');
}

// ---------------------------------------------------------------- a pair from two datasets

/**
 * The catalog's datasets split by where they run: Lakehouse (`cribl_search` or the
 * lakehouse provider) and everything else (federated: Cribl Lake, S3 …). Groups of
 * datasets (`cribl_meta`) and `$`-internal ones are left out, since a pair needs one
 * dataset per side. Sorted by id.
 */
export function datasetsBySide(catalog: DatasetCatalog | null): { lake: string[]; lakehouse: string[] } {
  const lake: string[] = [];
  const lakehouse: string[] = [];
  for (const def of catalog?.values() ?? []) {
    if (def.id.startsWith('$') || def.type === 'cribl_meta') continue;
    (classifyDataset(catalog!, def.id) === 'lakehouse' ? lakehouse : lake).push(def.id);
  }
  const byId = (a: string, b: string) => a.localeCompare(b);
  return { lake: lake.sort(byId), lakehouse: lakehouse.sort(byId) };
}

/** The searches a side may use: those whose dataset runs there, plus any the catalog can't place. */
export function searchesForSide<T extends Pick<SavedSearch, 'text'>>(
  searches: T[],
  catalog: DatasetCatalog | null,
  side: 'lake' | 'lakehouse',
): T[] {
  return searches.filter((search) => {
    const placement = classifySearch(search.text, catalog);
    if (placement === 'unknown' || placement === 'mixed') return true;
    return side === 'lakehouse' ? placement === 'lakehouse' : placement === 'federated';
  });
}

export interface DatasetPairInput {
  lakeDataset: string;
  lakehouseDataset: string;
  /** What runs after the dataset term, typed by the operator (never prefilled). */
  query: string;
}

/** The full search for one side: the dataset term, then the operator's query. */
export function searchOnDataset(dataset: string, query: string): string {
  const rest = query.trim().replace(/^\|\s*/, '');
  return `dataset="${dataset}"\n| ${rest}`;
}

/** Why two datasets and a query can't become a pair, or undefined when they can. */
export function datasetPairError(library: SearchLibrary, input: DatasetPairInput): string | undefined {
  if (!input.lakeDataset) return 'Choose the Lake (federated) dataset.';
  if (!input.lakehouseDataset) return 'Choose the Lakehouse dataset.';
  const rest = input.query.trim().replace(/^\|\s*/, '');
  if (!rest) return 'Type the query that runs after the dataset, for example: summarize events = count()';
  if (/\bdataset\s*=/i.test(rest)) return 'Leave the dataset out of the query: it is added for each side.';
  if (library.searches.length + 2 > MAX_SEARCHES) return `The search library is full (${MAX_SEARCHES}).`;
  return undefined;
}

/**
 * Two saved searches, the same query on each dataset, paired so this page, Analysis
 * and Compare read them as one test case. The library is not changed when the input
 * can't make a pair.
 */
export function pairFromDatasets(
  library: SearchLibrary,
  input: DatasetPairInput,
  nowMs: number,
): { library: SearchLibrary; ids: [string, string] | null } {
  if (datasetPairError(library, input)) return { library, ids: null };
  const notes = `Paired on Lake vs Lakehouse: the same query on ${input.lakeDataset} and ${input.lakehouseDataset}.`;
  const lake = makeSearch(
    { name: uniqueName(library, `Lake · ${input.lakeDataset}`.slice(0, MAX_NAME_LENGTH)), text: searchOnDataset(input.lakeDataset, input.query), notes },
    nowMs,
  );
  const withLake = { ...library, searches: [...library.searches, lake] };
  const lakehouse = makeSearch(
    { name: uniqueName(withLake, `Lakehouse · ${input.lakehouseDataset}`.slice(0, MAX_NAME_LENGTH)), text: searchOnDataset(input.lakehouseDataset, input.query), notes },
    nowMs + 1,
  );
  const both = { ...withLake, searches: [...withLake.searches, lakehouse] };
  return { library: setCounterpart(both, lake.id, lakehouse.id), ids: [lake.id, lakehouse.id] };
}

/**
 * The most recent finished copy (checked, or with a count mismatch) from
 * `lakeDataset` into `lakehouseDataset`, so its range can be offered as a window.
 */
export function copyBetween<C extends { plan: { sourceQuery: string; destDataset: string }; status: string; updatedAt: number }>(
  copies: C[],
  lakeDataset: string,
  lakehouseDataset: string,
): C | null {
  if (!lakeDataset || !lakehouseDataset) return null;
  return (
    copies
      .filter(
        (copy) =>
          (copy.status === 'completed' || copy.status === 'mismatch') &&
          copy.plan.destDataset === lakehouseDataset &&
          deriveDataset(copy.plan.sourceQuery) === lakeDataset,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
  );
}
