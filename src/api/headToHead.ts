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
 * The page takes one query and runs it on a federated dataset and a Lakehouse
 * dataset (`sideSearch`). After *Copy Lake to Lakehouse*, the copied range is
 * offered as the time range (`copyBetween`), because outside it the Lakehouse
 * side has only part of the data.
 *
 * Everything here is pure; the page owns the network and the run log.
 */

import { hashQuery, type RunRecord } from './appSettings';
import { classifyDataset, type DatasetCatalog } from './federated';
import { cliffsDelta, hodgesLehmann, interpretDelta, mannWhitney, type EffectSize } from './perfStats';
import { deriveDataset, isRunnable, MAX_NAME_LENGTH, type SavedSearch } from './searches';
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
  /** How the verdict reads at a glance: a called winner, no difference, or a reason not to trust it. */
  tone: VerdictTone;
  /** Successful timed run times, ms, in run order — for the strip chart. */
  lakeTimesMs: number[];
  lakehouseTimesMs: number[];
}

export type VerdictTone = 'lakehouse' | 'lake' | 'even' | 'caution';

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

function toneFor(result: Omit<WindowResult, 'verdict' | 'tone'>): VerdictTone {
  const { lake, lakehouse, speedup, p, effect } = result;
  if (!lake.n || !lakehouse.n || result.countsMatch === false || p === null || speedup === null) return 'caution';
  if (p >= ALPHA || effect === 'negligible') return 'even';
  return speedup >= 1 ? 'lakehouse' : 'lake';
}

/**
 * The result in one sentence a customer can read: who was faster, by how much
 * in plain time, and how sure the test is. Built only from the summary, so the
 * sentence and the table can never disagree.
 */
export function plainVerdict(result: WindowResult): string {
  const { lake, lakehouse, speedup, p } = result;
  if (!lake.n || !lakehouse.n) {
    return 'At least one side has no successful timed runs yet, so there is nothing to compare.';
  }
  if (result.countsMatch === false) {
    return `The two sides returned different numbers of events (${lake.events?.toLocaleString('en-US')} vs ${lakehouse.events?.toLocaleString('en-US')}), so they are not reading the same data. Copy the range again or pick the copied range before comparing times.`;
  }
  const typical = `A typical search took ${fmtSec(lake.medianMs)} on Lake and ${fmtSec(lakehouse.medianMs)} on Lakehouse`;
  if (p === null || speedup === null) {
    return `${typical}. There are too few runs on each side to say whether the difference is real.`;
  }
  const sure = p < 0.001 ? 'p < 0.001' : `p = ${p.toFixed(3)}`;
  if (result.tone === 'even') {
    return `${typical}. The difference is within run-to-run noise (${sure}), so neither side is clearly faster.`;
  }
  const faster = speedup >= 1 ? 'Lakehouse' : 'Lake';
  const ratio = formatRatio(speedup >= 1 ? speedup : 1 / speedup);
  return `${typical}: ${faster} was ${ratio} faster, and the difference is statistically significant (${sure}, ${result.effect} effect).`;
}

function fmtSec(ms: number | null): string {
  if (ms === null) return '—';
  return ms < 10_000 ? `${(ms / 1000).toFixed(2)} s` : `${(ms / 1000).toFixed(1)} s`;
}

/** Starting points for the query box, each checked against Cribl Search KQL. */
export interface QueryTemplate {
  id: string;
  label: string;
  query: string;
  hint: string;
}

export const QUERY_TEMPLATES: QueryTemplate[] = [
  { id: 'count', label: 'Count events', query: 'summarize events = count()', hint: 'Reads every event once — the baseline scan cost.' },
  { id: 'timechart', label: 'Events over time', query: 'timestats span=1h events = count()', hint: 'A dashboard-style histogram.' },
  {
    id: 'top',
    label: 'Top values',
    query: 'summarize events = count() by host | sort by events desc | limit 10',
    hint: 'Group by a field — change host to a field your data has.',
  },
  { id: 'filter', label: 'Filter and count', query: 'where _raw has "error" | summarize events = count()', hint: 'A term search over the raw text.' },
  { id: 'raw', label: 'Raw events', query: 'limit 1000', hint: 'Returns events, as an investigation would.' },
];

function verdictFor(result: Omit<WindowResult, 'verdict' | 'tone'>): string {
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
    const partial: Omit<WindowResult, 'verdict' | 'tone'> = {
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
      lakeTimesMs: [...lakeTimes].reverse(),
      lakehouseTimesMs: [...lakehouseTimes].reverse(),
    };
    return { ...partial, verdict: verdictFor(partial), tone: toneFor(partial) };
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

export interface DatasetPairInput {
  lakeDataset: string;
  lakehouseDataset: string;
  /** What runs after the dataset term, typed by the operator (never prefilled). */
  query: string;
}

/** Why two datasets and a query can't be compared, or undefined when they can. */
export function runInputError(input: DatasetPairInput): string | undefined {
  if (!input.lakeDataset) return 'Choose the Lake (federated) dataset.';
  if (!input.lakehouseDataset) return 'Choose the Lakehouse dataset.';
  const rest = input.query.trim().replace(/^\|\s*/, '');
  if (!rest) return 'Type the query to run on both datasets, for example: summarize events = count()';
  if (/\bdataset\s*=/i.test(rest)) return 'Leave the dataset out of the query: it is added for each side.';
  return undefined;
}

/**
 * The search one side runs. Not saved to the library: the id is derived from
 * the text, so the same dataset and query always file under the same search in
 * the run log, and Analysis can still group them.
 */
export function sideSearch(side: Side, dataset: string, query: string): { id: string; name: string; text: string } {
  const text = searchOnDataset(dataset, query);
  return {
    id: `h2h-${side}-${hashQuery(text)}`,
    name: `${side === 'lake' ? 'Lake' : 'Lakehouse'} · ${dataset}`.slice(0, MAX_NAME_LENGTH),
    text,
  };
}

/** Timed runs each side gets in a comparison, after one warm-up. */
export const RUNS_PER_SIDE = DEFAULT_REPETITIONS;

export interface RangePreset {
  id: string;
  label: string;
  hours: number;
}

/**
 * Quick ranges. Each ends at the last complete hour, so a Lakehouse dataset
 * still receiving the current hour is not timed against a Lake that has it.
 */
export const RANGE_PRESETS: RangePreset[] = [
  { id: 'L1H', label: 'Last hour', hours: 1 },
  { id: 'L4H', label: 'Last 4 hours', hours: 4 },
  { id: 'L24H', label: 'Last 24 hours', hours: 24 },
  { id: 'L7D', label: 'Last 7 days', hours: 168 },
];

export type RangeChoice =
  | { kind: 'preset'; id: string }
  | { kind: 'copy'; earliestSec: number; latestSec: number }
  | { kind: 'custom'; earliestSec: number; latestSec: number };

export const CUSTOM_WINDOW_ID = 'CUSTOM';

/** Absolute bounds for a range choice, resolved once so both sides search the same data. */
export function resolveRange(choice: RangeChoice, nowMs: number): H2HWindow | null {
  if (choice.kind === 'preset') {
    const preset = RANGE_PRESETS.find((entry) => entry.id === choice.id);
    if (!preset) return null;
    const latestSec = Math.floor(nowMs / 3_600_000) * 3600;
    return { id: preset.id, label: preset.label, earliestSec: latestSec - preset.hours * 3600, latestSec };
  }
  if (!(choice.latestSec > choice.earliestSec)) return null;
  return choice.kind === 'copy'
    ? { id: COPIED_WINDOW_ID, label: 'Copied range', earliestSec: choice.earliestSec, latestSec: choice.latestSec }
    : { id: CUSTOM_WINDOW_ID, label: 'Custom range', earliestSec: choice.earliestSec, latestSec: choice.latestSec };
}

/** `Lake vs Lakehouse 202612151430`: the name, then local %Y%m%d%H%M. */
export function defaultSessionName(nowMs = Date.now()): string {
  const date = new Date(nowMs);
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `${SESSION_NOTE} ${stamp}`;
}

/** The full search for one side: the dataset term, then the operator's query. */
export function searchOnDataset(dataset: string, query: string): string {
  const rest = query.trim().replace(/^\|\s*/, '');
  return `dataset="${dataset}"\n| ${rest}`;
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
