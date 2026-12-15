/**
 * Copy a slice of Lake (or any federated) data into a Lakehouse dataset, so the
 * same events can be timed in both places.
 *
 * A Lake-vs-Lakehouse comparison is only fair when both sides hold the same
 * events. Doing that by hand means creating an engine, creating a dataset on
 * it, running an `export to search` per time slice, and then trusting that it
 * all landed. This module does those steps and then checks the result by
 * counting both sides, because a copy that silently lost a slice would make
 * the Lakehouse side look faster than it is.
 *
 * The approach is ported from the Search Splitter app:
 *
 *   1. **Engine.** Optionally create a Lakehouse engine (`POST
 *      local_search/engines`) and wait for it to report `ready`. Engines are
 *      billed by size, so the page only does this after an explicit
 *      confirmation. Nothing here ever resizes or deletes an engine.
 *   2. **Dataset.** Optionally create the Lakehouse dataset on that engine
 *      (`POST search/datasets`, `type: cribl_search`, `provider: lakehouse`).
 *   3. **Copy.** Run the source search once per time chunk with
 *      `| export to search <dataset>` appended. `tee` is left off on purpose:
 *      with `tee=true` Cribl caps a Lakehouse export at the results limit, and
 *      the copy would be short without saying so.
 *   4. **Check.** Count the source search and the destination over the same
 *      range. Lakehouse ingest is not instant, so the destination is counted
 *      until two readings agree. On a mismatch each chunk is counted on both
 *      sides, so the bad slice is named rather than guessed at.
 *
 * Unlike Search Splitter, no tag fields (`sc_run`, `sc_try`) are added to the
 * exported events. Extra columns would make the Lakehouse copy differ from
 * the Lake data it is compared against. The per-chunk count by time range does
 * the same job here, because every chunk covers its own time range.
 *
 * A failed export may have written part of its chunk. Retrying it can then
 * write those events twice, so failed chunks are never retried automatically —
 * only when the operator asks, and the check afterwards shows any duplicates.
 *
 * Everything that talks to Cribl is passed in (`CopyDeps`), so the whole
 * sequence is unit-tested against fakes.
 */

import { kvGet, kvPut } from './kv';
import { TIERS, apiTierSize, type TierAccess } from './tiers';
import {
  MAX_NAME_LENGTH,
  MAX_SEARCHES,
  deriveDataset,
  makeSearch,
  setCounterpart,
  uniqueName,
  withDataset,
  type SearchLibrary,
} from './searches';

const COPIES_KEY = 'lakeCopies';

/** Same rules Cribl applies; taken from Search Splitter, which creates both. */
export const DATASET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/;
export const ENGINE_ID = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * Sizes a new engine can be created at, as the API spells them: Cribl's
 * ordinary ladder, Nano (`3xsmall`) to 22XLarge (`22xlarge`), from the shared
 * size table. Only Nano to XXLarge are self-service; larger ones carry their
 * `access` so the page can say who can actually create them. XXLarge Plus is
 * left out — it needs a feature flag and is a single-node special case.
 */
export const CREATE_SIZES: { id: string; label: string; access: TierAccess }[] = TIERS.filter(
  (tier) => tier.id !== '2xlarge-plus',
).map((tier) => ({ id: apiTierSize(tier.id), label: tier.label, access: tier.access }));

/** Sizes from 3XLarge up: no metrics Dataset, and the engine can't be resized back below 3XLarge. */
export function isLargeCreateSize(id: string): boolean {
  const index = CREATE_SIZES.findIndex((size) => size.id === id);
  return index >= CREATE_SIZES.findIndex((size) => size.id === '3xlarge');
}

export const CHUNK_HOURS = [1, 2, 6, 12, 24] as const;
export const DEFAULT_CHUNK_HOURS = 6;
export const MAX_CHUNKS = 500;
export const MAX_CONCURRENCY = 4;
export const MAX_COPIES = 20;
export const MAX_LOG_LINES = 200;
export const DEFAULT_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

/** How long a new engine may take to become ready. */
export const ENGINE_READY_TIMEOUT_MS = 60 * 60_000;
export const ENGINE_POLL_MS = 15_000;
/** One export search's run budget. Wide chunks over cold Lake data can be slow. */
export const EXPORT_TIMEOUT_MS = 60 * 60_000;
export const COUNT_TIMEOUT_MS = 20 * 60_000;
/** Lakehouse ingest lag: count again until two readings agree, for at most this long. */
export const SETTLE_INTERVAL_MS = 30_000;
export const SETTLE_DEADLINE_MS = 10 * 60_000;
/** A just-created dataset can take a moment before export accepts it. */
export const NOT_READY_RETRIES = 5;
export const NOT_READY_WAIT_MS = 15_000;

const ENGINE_DEAD = new Set(['failed', 'terminated']);

export interface CopyPlan {
  /** The search whose results are copied, without time bounds and without an export stage. */
  sourceQuery: string;
  earliestSec: number;
  latestSec: number;
  chunkHours: number;
  /** Export searches run at once, 1..MAX_CONCURRENCY. */
  concurrency: number;
  destDataset: string;
  /** Present when the app creates the destination dataset. */
  create?: {
    engineId: string;
    /** Present when the app also creates the engine, at this size. */
    newEngineSize?: string;
    retentionDays: number;
  };
}

export type ChunkStatus = 'pending' | 'running' | 'done' | 'failed';

export interface CopyChunk {
  earliestSec: number;
  latestSec: number;
  status: ChunkStatus;
  jobId?: string;
  error?: string;
  /**
   * Events the export reported writing (`eventsOut` on its result row), when it
   * reported one. A cross-check, not the check: the counts below are authoritative.
   */
  exported?: number;
  /** Per-chunk counts, filled only when the totals disagree. */
  sourceCount?: number | null;
  destCount?: number | null;
}

export type CopyStatus =
  | 'ready'
  | 'provisioning'
  | 'copying'
  | 'checking'
  | 'completed'
  | 'mismatch'
  | 'failed'
  | 'stopped';

export interface CopyLogLine {
  at: number;
  level: 'info' | 'warn' | 'error';
  text: string;
}

export interface CopyJob {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  plan: CopyPlan;
  status: CopyStatus;
  chunks: CopyChunk[];
  log: CopyLogLine[];
  engineRequested?: boolean;
  datasetCreated?: boolean;
  /**
   * Events already in the destination over the copy's range before it started,
   * when copying into an existing dataset. Subtracted in the check.
   */
  destBaseline?: number;
  parity?: { source: number | null; dest: number | null; checkedAt: number };
  /** The saved searches created from this copy and paired, Lake first. */
  pairedSearchIds?: [string, string];
}

export interface EngineInfo {
  id: string;
  tierSize?: string;
  status?: string;
}

export interface SearchOutcome {
  jobId: string;
  rows: Record<string, unknown>[];
}

export interface CopyDeps {
  listEngines(signal?: AbortSignal): Promise<EngineInfo[]>;
  /** False when an engine with that id already exists. */
  createEngine(id: string, tierSize: string, description: string): Promise<boolean>;
  /** False when a dataset with that id already exists. */
  createDataset(id: string, engineId: string, retentionDays: number, description: string): Promise<boolean>;
  runSearch(query: string, earliestSec: number, latestSec: number, timeoutMs: number, signal: AbortSignal): Promise<SearchOutcome>;
  /** Called with a fresh copy after every change, so the caller can store and render it. */
  update(job: CopyJob): Promise<void> | void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
}

// ---- Queries ---------------------------------------------------------------------------------

function trimQuery(query: string): string {
  return query.trim().replace(/\|\s*$/, '').trim();
}

export function exportQuery(sourceQuery: string, destDataset: string): string {
  if (!DATASET_ID.test(destDataset)) throw new Error(`"${destDataset}" is not a valid dataset id.`);
  return `${trimQuery(sourceQuery)}\n| export to search ${destDataset}`;
}

export function sourceCountQuery(sourceQuery: string): string {
  return `${trimQuery(sourceQuery)}\n| summarize n=count()`;
}

export function destCountQuery(destDataset: string): string {
  if (!DATASET_ID.test(destDataset)) throw new Error(`"${destDataset}" is not a valid dataset id.`);
  return `dataset="${destDataset}" | summarize n=count()`;
}

/**
 * `n` from a `summarize n=count()` result. A finished job over an empty range
 * returns no row at all rather than `n=0` (seen live), so no row is 0. Null only
 * when a row is there and `n` is unreadable.
 */
export function readCount(rows: Record<string, unknown>[]): number | null {
  if (!rows.length) return 0;
  const value = rows[0]?.n;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

// ---- Validation ------------------------------------------------------------------------------

/** Reasons the source search cannot be copied. */
export function sourceError(sourceQuery: string): string | undefined {
  const text = sourceQuery.trim();
  if (!text) return 'Enter the search to copy, for example dataset="my_lake_dataset".';
  if (/\|\s*(export|send)\b/i.test(text)) {
    return 'The search already ends in export or send. Remove it; the app adds the export itself.';
  }
  if (!deriveDataset(text)) return 'Name the source dataset in the search, for example dataset="my_lake_dataset".';
  return undefined;
}

/** Things worth knowing about the source that do not stop the copy. */
export function sourceWarnings(sourceQuery: string, placement: string | null): string[] {
  const warnings: string[] = [];
  if (/\|\s*(summarize|timechart|top|distinct|count|stats|make-series)\b/i.test(sourceQuery)) {
    warnings.push(
      'This search aggregates, so the copy will hold the summary rows, not the events. To compare like data, copy the raw events and aggregate in the test searches.',
    );
  }
  if (placement === 'lakehouse') warnings.push('The source dataset is already a Lakehouse dataset.');
  return warnings;
}

export interface ValidationContext {
  /** Every dataset id in the workspace, from the catalog. Null when unknown. */
  datasetIds: Set<string> | null;
  engines: EngineInfo[];
}

export function validatePlan(plan: CopyPlan, ctx: ValidationContext): string | undefined {
  const source = sourceError(plan.sourceQuery);
  if (source) return source;
  if (!Number.isFinite(plan.earliestSec) || !Number.isFinite(plan.latestSec)) return 'Choose the start and end of the range to copy.';
  if (plan.earliestSec >= plan.latestSec) return 'The start of the range must be before its end.';
  if (!(CHUNK_HOURS as readonly number[]).includes(plan.chunkHours)) return 'Choose a chunk size.';
  const chunks = Math.ceil((plan.latestSec - plan.earliestSec) / (plan.chunkHours * 3600));
  if (chunks > MAX_CHUNKS) {
    return `That is ${chunks} chunks; the most is ${MAX_CHUNKS}. Use larger chunks or a shorter range.`;
  }
  if (!(plan.concurrency >= 1 && plan.concurrency <= MAX_CONCURRENCY)) {
    return `Run between 1 and ${MAX_CONCURRENCY} export searches at once.`;
  }
  const dest = plan.destDataset.trim();
  if (!dest) return 'Choose or name the Lakehouse dataset to copy into.';
  if (!DATASET_ID.test(dest)) {
    return 'Dataset ids start with a letter or digit and contain only letters, digits, _ and -.';
  }
  const sourceIds = deriveDataset(plan.sourceQuery).split(',').map((id) => id.trim());
  if (sourceIds.includes(dest)) return 'The destination cannot be the dataset the search reads.';
  if (plan.create) {
    if (ctx.datasetIds?.has(dest)) return `A dataset named ${dest} already exists. Choose it as an existing dataset, or pick a new name.`;
    const { engineId, newEngineSize, retentionDays } = plan.create;
    if (!(Number.isInteger(retentionDays) && retentionDays >= 1 && retentionDays <= MAX_RETENTION_DAYS)) {
      return `Retention must be 1 to ${MAX_RETENTION_DAYS} days.`;
    }
    if (!engineId.trim()) return 'Choose the Lakehouse engine for the new dataset, or create one.';
    if (newEngineSize !== undefined) {
      if (!ENGINE_ID.test(engineId)) return 'Engine ids start with a letter and contain only letters, digits and underscores.';
      if (engineId === 'main') return 'The engine id main is reserved.';
      if (ctx.engines.some((engine) => engine.id === engineId)) {
        return `An engine named ${engineId} already exists. Choose it as an existing engine, or pick a new name.`;
      }
      if (!CREATE_SIZES.some((size) => size.id === newEngineSize)) return 'Choose a size for the new engine.';
    } else if (!ctx.engines.some((engine) => engine.id === engineId)) {
      return `Engine ${engineId} was not found.`;
    }
  } else if (ctx.datasetIds && !ctx.datasetIds.has(dest)) {
    return `Dataset ${dest} was not found.`;
  }
  return undefined;
}

// ---- Planning --------------------------------------------------------------------------------

/** Consecutive [earliest, latest) chunks covering the range. The last may be shorter. */
export function planChunks(earliestSec: number, latestSec: number, chunkHours: number): CopyChunk[] {
  const step = chunkHours * 3600;
  const chunks: CopyChunk[] = [];
  for (let start = earliestSec; start < latestSec && chunks.length < MAX_CHUNKS; start += step) {
    chunks.push({ earliestSec: start, latestSec: Math.min(start + step, latestSec), status: 'pending' });
  }
  return chunks;
}

export function newCopyId(nowMs: number): string {
  return `c-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function makeCopyJob(plan: CopyPlan, nowMs: number, name?: string): CopyJob {
  const source = deriveDataset(plan.sourceQuery) || 'search';
  return {
    id: newCopyId(nowMs),
    name: name?.trim() || `${source} → ${plan.destDataset}`,
    createdAt: nowMs,
    updatedAt: nowMs,
    plan: { ...plan, sourceQuery: trimQuery(plan.sourceQuery), destDataset: plan.destDataset.trim() },
    status: 'ready',
    chunks: planChunks(plan.earliestSec, plan.latestSec, plan.chunkHours),
    log: [],
  };
}

/** Billable or lasting actions a plan takes, for the confirmation dialog. */
export function describeActions(plan: CopyPlan): string[] {
  const chunks = Math.ceil((plan.latestSec - plan.earliestSec) / (plan.chunkHours * 3600));
  const actions: string[] = [];
  if (plan.create?.newEngineSize) {
    const size = CREATE_SIZES.find((entry) => entry.id === plan.create?.newEngineSize);
    const label = size?.label ?? plan.create.newEngineSize;
    actions.push(
      `Create Lakehouse engine ${plan.create.engineId} at ${label}. Engines are billed by size from the moment they are created, and this app never deletes one.`,
    );
    if (size?.access === 'sales') {
      actions.push(`${label} is enabled by Cribl on request. If it is not enabled for this org, Cribl rejects the engine and the copy stops before anything is written.`);
    }
    if (size?.access === 'operator') {
      actions.push(`Only Cribl operators can create a ${label} engine. Without the cribl_operator role, Cribl rejects it and the copy stops before anything is written.`);
    }
    if (isLargeCreateSize(plan.create.newEngineSize)) {
      actions.push(`An engine created at ${label} has no metrics Dataset and can never be resized below 3XLarge.`);
    }
  }
  if (plan.create) {
    actions.push(
      `Create Lakehouse dataset ${plan.destDataset} on engine ${plan.create.engineId}, keeping data for ${plan.create.retentionDays} days.`,
    );
  }
  actions.push(
    `Run ${chunks} export search${chunks === 1 ? '' : 'es'} over the source, ${plan.concurrency} at a time. Federated searches use billable CPU.`,
  );
  actions.push('Count the source and the destination afterwards to check the copy.');
  return actions;
}

// ---- Progress --------------------------------------------------------------------------------

export function chunkCounts(job: CopyJob): Record<ChunkStatus, number> {
  const counts: Record<ChunkStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
  for (const chunk of job.chunks) counts[chunk.status] += 1;
  return counts;
}

export type Parity = 'match' | 'short' | 'over' | 'unknown';

export function parityOf(source: number | null | undefined, dest: number | null | undefined): Parity {
  if (typeof source !== 'number' || typeof dest !== 'number') return 'unknown';
  if (source === dest) return 'match';
  return dest < source ? 'short' : 'over';
}

/** Whether Resume would do anything: chunks still to run, or a check still to make. */
export function canResume(job: CopyJob): boolean {
  if (job.status === 'provisioning' || job.status === 'copying' || job.status === 'checking') return false;
  return job.chunks.some((chunk) => chunk.status === 'pending') || job.status === 'stopped' || job.status === 'ready';
}

export function canRetryFailed(job: CopyJob): boolean {
  return job.chunks.some((chunk) => chunk.status === 'failed');
}

function addLog(job: CopyJob, deps: CopyDeps, level: CopyLogLine['level'], text: string): void {
  job.log = [...job.log, { at: deps.now(), level, text }].slice(-MAX_LOG_LINES);
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Errors that mean nothing was written yet, so the chunk is safe to try again. */
function notReadyYet(text: string): boolean {
  return /not found|does not exist|no such dataset|unknown dataset/i.test(text);
}

class Stopped extends Error {}

// ---- Execution -------------------------------------------------------------------------------

export interface ExecuteOptions {
  /** Put failed chunks back to pending first. May write their events twice; the check shows it. */
  retryFailed?: boolean;
  signal: AbortSignal;
}

/**
 * Take a copy as far as it can go: engine, dataset, chunks, check. Safe to call
 * again on a stopped or failed copy — finished steps are skipped.
 */
export async function executeCopy(input: CopyJob, deps: CopyDeps, options: ExecuteOptions): Promise<CopyJob> {
  const job: CopyJob = structuredClone(input);
  const { signal } = options;
  const push = async () => {
    job.updatedAt = deps.now();
    await deps.update(structuredClone(job));
  };
  const checkStop = () => {
    if (signal.aborted) throw new Stopped('Stopped');
  };

  if (options.retryFailed) {
    for (const chunk of job.chunks) {
      if (chunk.status === 'failed') {
        chunk.status = 'pending';
        delete chunk.error;
      }
    }
    addLog(job, deps, 'warn', 'Retrying failed chunks. Any part a failed export already wrote may now be written twice; the check will show it.');
  }
  // A chunk left running by a closed page may have written part of its range.
  for (const chunk of job.chunks) {
    if (chunk.status === 'running') {
      chunk.status = 'failed';
      chunk.error = 'Interrupted while running; it may have written part of its range.';
    }
  }

  try {
    await provision(job, deps, signal, push, checkStop);
    await copyChunks(job, deps, signal, push, checkStop);
    await check(job, deps, signal, push, checkStop);
  } catch (cause) {
    if (cause instanceof Stopped || signal.aborted) {
      for (const chunk of job.chunks) {
        if (chunk.status === 'running') {
          chunk.status = 'failed';
          chunk.error = 'Stopped while running; it may have written part of its range.';
        }
      }
      job.status = 'stopped';
      addLog(job, deps, 'warn', 'Stopped. Resume continues from the chunks not yet copied.');
    } else {
      job.status = 'failed';
      addLog(job, deps, 'error', message(cause));
    }
    await push();
  }
  return job;
}

async function provision(
  job: CopyJob,
  deps: CopyDeps,
  signal: AbortSignal,
  push: () => Promise<void>,
  checkStop: () => void,
): Promise<void> {
  const { plan } = job;
  if (!plan.create || job.datasetCreated) {
    if (!plan.create && job.destBaseline === undefined) {
      // Existing dataset: note what is already there over this range, so the check can subtract it.
      job.status = 'checking';
      addLog(job, deps, 'info', `Counting what ${plan.destDataset} already holds over this range.`);
      await push();
      const before = readCount(
        (await deps.runSearch(destCountQuery(plan.destDataset), plan.earliestSec, plan.latestSec, COUNT_TIMEOUT_MS, signal)).rows,
      );
      job.destBaseline = before ?? 0;
      if (job.destBaseline > 0) {
        addLog(job, deps, 'warn', `${plan.destDataset} already holds ${job.destBaseline.toLocaleString()} events over this range. The check subtracts them.`);
      }
    }
    return;
  }
  const { engineId, newEngineSize, retentionDays } = plan.create;
  job.status = 'provisioning';
  await push();

  if (newEngineSize && !job.engineRequested) {
    checkStop();
    const created = await deps.createEngine(engineId, newEngineSize, `Created by Cribl Performance Testing for copy "${job.name}".`);
    job.engineRequested = true;
    addLog(job, deps, 'info', created ? `Requested Lakehouse engine ${engineId} (${newEngineSize}). Waiting for it to be ready.` : `Engine ${engineId} already exists; using it.`);
    await push();
  }

  const started = deps.now();
  let lastStatus = '';
  for (;;) {
    checkStop();
    const engine = (await deps.listEngines(signal)).find((item) => item.id === engineId);
    const status = engine ? (engine.status ?? 'ready').toLowerCase() : 'missing';
    if (status !== lastStatus) {
      if (status !== 'ready' || lastStatus) addLog(job, deps, 'info', `Engine ${engineId}: ${status}.`);
      lastStatus = status;
      await push();
    }
    if (!engine) throw new Error(`Lakehouse engine ${engineId} was not found.`);
    if (ENGINE_DEAD.has(status)) throw new Error(`Lakehouse engine ${engineId} is ${status}.`);
    if (status === 'ready') break;
    if (deps.now() - started > ENGINE_READY_TIMEOUT_MS) {
      throw new Error(`Engine ${engineId} was still ${status} after ${ENGINE_READY_TIMEOUT_MS / 60_000} minutes. Resume once it is ready.`);
    }
    await deps.sleep(ENGINE_POLL_MS, signal);
  }

  checkStop();
  const created = await deps.createDataset(plan.destDataset, engineId, retentionDays, `Created by Cribl Performance Testing for copy "${job.name}".`);
  job.datasetCreated = true;
  job.destBaseline = 0;
  addLog(job, deps, created ? 'info' : 'warn', created
    ? `Created Lakehouse dataset ${plan.destDataset} on engine ${engineId}.`
    : `Dataset ${plan.destDataset} already exists; copying into it.`);
  await push();
}

async function copyChunks(
  job: CopyJob,
  deps: CopyDeps,
  signal: AbortSignal,
  push: () => Promise<void>,
  checkStop: () => void,
): Promise<void> {
  const pending = job.chunks.filter((chunk) => chunk.status === 'pending');
  if (!pending.length) return;
  job.status = 'copying';
  addLog(job, deps, 'info', `Copying ${pending.length} chunk${pending.length === 1 ? '' : 's'}, ${job.plan.concurrency} at a time.`);
  await push();
  const query = exportQuery(job.plan.sourceQuery, job.plan.destDataset);

  const worker = async () => {
    for (;;) {
      checkStop();
      const chunk = job.chunks.find((entry) => entry.status === 'pending');
      if (!chunk) return;
      chunk.status = 'running';
      await push();
      for (let attempt = 0; ; attempt += 1) {
        try {
          const outcome = await deps.runSearch(query, chunk.earliestSec, chunk.latestSec, EXPORT_TIMEOUT_MS, signal);
          chunk.jobId = outcome.jobId;
          const written = Number(outcome.rows[0]?.eventsOut);
          if (Number.isFinite(written)) chunk.exported = written;
          chunk.status = 'done';
          break;
        } catch (cause) {
          if (signal.aborted) throw new Stopped('Stopped');
          const text = message(cause);
          if (notReadyYet(text) && attempt < NOT_READY_RETRIES) {
            addLog(job, deps, 'info', `The dataset is not accepting data yet; trying the chunk again in ${NOT_READY_WAIT_MS / 1000} s.`);
            await push();
            await deps.sleep(NOT_READY_WAIT_MS, signal);
            continue;
          }
          chunk.status = 'failed';
          chunk.error = text.slice(0, 500);
          addLog(job, deps, 'error', `Chunk ${formatRange(chunk)} failed: ${chunk.error}`);
          break;
        }
      }
      await push();
    }
  };
  await Promise.all(Array.from({ length: Math.min(job.plan.concurrency, pending.length) }, worker));
}

async function countSettled(
  job: CopyJob,
  deps: CopyDeps,
  signal: AbortSignal,
  earliestSec: number,
  latestSec: number,
): Promise<number | null> {
  const started = deps.now();
  let previous: number | null = null;
  for (;;) {
    const current = readCount((await deps.runSearch(destCountQuery(job.plan.destDataset), earliestSec, latestSec, COUNT_TIMEOUT_MS, signal)).rows);
    if (current !== null && current === previous) return current;
    if (deps.now() - started > SETTLE_DEADLINE_MS) return current;
    previous = current;
    await deps.sleep(SETTLE_INTERVAL_MS, signal);
  }
}

async function check(
  job: CopyJob,
  deps: CopyDeps,
  signal: AbortSignal,
  push: () => Promise<void>,
  checkStop: () => void,
): Promise<void> {
  checkStop();
  const { plan } = job;
  job.status = 'checking';
  addLog(job, deps, 'info', 'Counting both sides. The Lakehouse side is counted until two readings agree, since ingest takes a moment.');
  await push();

  const source = readCount(
    (await deps.runSearch(sourceCountQuery(plan.sourceQuery), plan.earliestSec, plan.latestSec, COUNT_TIMEOUT_MS, signal)).rows,
  );
  const rawDest = await countSettled(job, deps, signal, plan.earliestSec, plan.latestSec);
  const dest = rawDest === null ? null : rawDest - (job.destBaseline ?? 0);
  job.parity = { source, dest, checkedAt: deps.now() };
  const failed = job.chunks.filter((chunk) => chunk.status === 'failed').length;
  const verdict = parityOf(source, dest);

  const reported = job.chunks.filter((chunk) => typeof chunk.exported === 'number');
  if (reported.length) {
    const written = reported.reduce((sum, chunk) => sum + (chunk.exported ?? 0), 0);
    addLog(job, deps, 'info', `The export searches reported writing ${written.toLocaleString()} events${reported.length < job.chunks.length ? ` (${reported.length} of ${job.chunks.length} chunks reported)` : ''}.`);
  }

  if (verdict === 'match' && !failed) {
    job.status = 'completed';
    addLog(job, deps, 'info', `Copy checked: ${source!.toLocaleString()} events on both sides.`);
    await push();
    return;
  }

  if (verdict !== 'unknown' && verdict !== 'match') {
    addLog(job, deps, 'warn', `Counts differ: source ${source!.toLocaleString()}, Lakehouse ${dest!.toLocaleString()}. Counting each chunk to find where.`);
    await push();
    for (const chunk of job.chunks) {
      checkStop();
      chunk.sourceCount = readCount(
        (await deps.runSearch(sourceCountQuery(plan.sourceQuery), chunk.earliestSec, chunk.latestSec, COUNT_TIMEOUT_MS, signal)).rows,
      );
      chunk.destCount = readCount(
        (await deps.runSearch(destCountQuery(plan.destDataset), chunk.earliestSec, chunk.latestSec, COUNT_TIMEOUT_MS, signal)).rows,
      );
      await push();
    }
    const off = job.chunks.filter((chunk) => parityOf(chunk.sourceCount, chunk.destCount) !== 'match').length;
    if (job.destBaseline) {
      addLog(job, deps, 'warn', 'Per-chunk Lakehouse counts include the events the dataset held before the copy.');
    }
    addLog(job, deps, 'warn', `${off} chunk${off === 1 ? '' : 's'} differ. They are marked in the chunk list.`);
  } else if (verdict === 'unknown') {
    addLog(job, deps, 'warn', 'A count came back unreadable, so the copy could not be checked. Run Check again later.');
  }
  if (failed) addLog(job, deps, 'warn', `${failed} chunk${failed === 1 ? '' : 's'} failed. Retry failed chunks, then check again.`);
  job.status = 'mismatch';
  await push();
}

/** Run only the check again, for example after Lakehouse ingest caught up. */
export async function recheckCopy(input: CopyJob, deps: CopyDeps, signal: AbortSignal): Promise<CopyJob> {
  const job: CopyJob = structuredClone(input);
  const push = async () => {
    job.updatedAt = deps.now();
    await deps.update(structuredClone(job));
  };
  try {
    await check(job, deps, signal, push, () => {
      if (signal.aborted) throw new Stopped('Stopped');
    });
  } catch (cause) {
    job.status = signal.aborted ? 'stopped' : 'failed';
    addLog(job, deps, signal.aborted ? 'warn' : 'error', signal.aborted ? 'Check stopped.' : message(cause));
    await push();
  }
  return job;
}

export function formatRange(chunk: Pick<CopyChunk, 'earliestSec' | 'latestSec'>): string {
  const fmt = (sec: number) => new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 16);
  return `${fmt(chunk.earliestSec)} – ${fmt(chunk.latestSec)} UTC`;
}

// ---- Pairing --------------------------------------------------------------------------------

/** Why a copy's search cannot be turned into a test pair, or undefined when it can. */
export function pairError(job: CopyJob, library: SearchLibrary): string | undefined {
  if (job.status !== 'completed' && job.status !== 'mismatch') return 'Finish the copy first.';
  if (deriveDataset(job.plan.sourceQuery).includes(',')) {
    return 'The source search reads several datasets, so there is no single dataset to swap for the copy.';
  }
  if (library.searches.length + 2 > MAX_SEARCHES) return `The search library is full (${MAX_SEARCHES}).`;
  return undefined;
}

/**
 * Two saved searches from one copy: the source search as written, and the same
 * search pointed at the Lakehouse copy, paired so Analysis and Compare read them
 * as one test case. The library is not changed when pairing is not possible.
 */
export function pairFromCopy(
  library: SearchLibrary,
  job: CopyJob,
  nowMs: number,
): { library: SearchLibrary; ids: [string, string] | null } {
  if (pairError(job, library)) return { library, ids: null };
  const source = deriveDataset(job.plan.sourceQuery);
  const notes = `Created from copy "${job.name}" (${formatRange(job.plan)}).`;
  const lake = makeSearch(
    { name: uniqueName(library, `${job.name} · ${source}`.slice(0, MAX_NAME_LENGTH)), text: job.plan.sourceQuery, notes },
    nowMs,
  );
  const withLake = { ...library, searches: [...library.searches, lake] };
  const lakehouse = makeSearch(
    {
      name: uniqueName(withLake, `${job.name} · ${job.plan.destDataset}`.slice(0, MAX_NAME_LENGTH)),
      text: withDataset(job.plan.sourceQuery, job.plan.destDataset),
      notes,
    },
    nowMs + 1,
  );
  const both = { ...withLake, searches: [...withLake.searches, lakehouse] };
  return { library: setCounterpart(both, lake.id, lakehouse.id), ids: [lake.id, lakehouse.id] };
}

/**
 * Test windows (resolved against now) that reach outside the copied range. A
 * window like that reads events on the Lake side that the copy never received,
 * so the two sides are no longer the same data.
 */
export function windowsOutsideCopy(
  windows: { id: string; earliestSec: number; latestSec: number }[],
  plan: Pick<CopyPlan, 'earliestSec' | 'latestSec'>,
): string[] {
  return windows
    .filter((window) => window.earliestSec < plan.earliestSec || window.latestSec > plan.latestSec)
    .map((window) => window.id);
}

// ---- Storage ---------------------------------------------------------------------------------

export function normalizeCopies(stored: unknown): CopyJob[] {
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((entry): entry is CopyJob =>
      !!entry && typeof entry === 'object' && typeof (entry as CopyJob).id === 'string' &&
      !!(entry as CopyJob).plan && Array.isArray((entry as CopyJob).chunks))
    .map((entry) => ({ ...entry, log: Array.isArray(entry.log) ? entry.log : [] }))
    .slice(0, MAX_COPIES);
}

export async function loadCopies(): Promise<CopyJob[]> {
  return normalizeCopies(await kvGet<unknown>(COPIES_KEY));
}

export async function saveCopies(copies: CopyJob[]): Promise<void> {
  await kvPut(COPIES_KEY, copies.slice(0, MAX_COPIES));
}

/** Replace or add one copy, newest first. */
export function upsertCopy(copies: CopyJob[], job: CopyJob): CopyJob[] {
  const rest = copies.filter((entry) => entry.id !== job.id);
  const index = copies.findIndex((entry) => entry.id === job.id);
  if (index === -1) return [job, ...rest].slice(0, MAX_COPIES);
  const next = [...copies];
  next[index] = job;
  return next;
}
