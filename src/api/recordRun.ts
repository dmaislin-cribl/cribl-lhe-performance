/**
 * One timed search, turned into the run-log record every view reads.
 *
 * Shared by the workbench and the Lake vs Lakehouse page so a run is filed the
 * same way whichever page launched it: by where the server says it executed
 * (`attributeRun`), with billable CPU and compute waits from the job record,
 * and as an `Error` record when it failed — a failure is data too.
 */

import { hashQuery, type RunRecord } from './appSettings';
import { attributeRun } from './federated';
import { PerfRunError, type TimedRun, type TimedRunOptions } from './perfRun';
import { deriveDataset } from './searches';

export function runId(nowMs = Date.now()): string {
  const stamp = new Date(nowMs).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `${stamp}-${Math.random().toString(36).slice(2, 7)}`;
}

export interface RunInput {
  search: { id: string; name: string; text: string };
  window: { id: string; earliestSec: number; latestSec: number };
  /** False for a warm-up, which every statistic excludes. */
  measured: boolean;
  /** Target the run was planned for: a size id, or `federated`. */
  planned: string;
  /** The Lakehouse size the engine is on, for a run the server says ran locally. */
  engineTier: string;
  session: { id: string; name: string };
  searchGroup: string;
  /** Extra note prepended to the record, e.g. which comparison launched it. */
  note?: string;
}

/**
 * Run the search once and return its record. Throws only when `signal` was
 * aborted, so a stop is never recorded as a failed run.
 */
export async function recordTimedRun(
  input: RunInput,
  run: (query: string, options: TimedRunOptions) => Promise<TimedRun>,
  signal: AbortSignal,
): Promise<RunRecord> {
  const started = performance.now();
  const query = input.search.text.trim();
  const base: Omit<
    RunRecord,
    'totalMs' | 'engineMs' | 'queueMs' | 'totalEventCount' | 'status' | 'notes' | 'jobId'
  > = {
    id: runId(),
    engine: input.planned,
    window: input.window.id,
    earliestSec: input.window.earliestSec,
    latestSec: input.window.latestSec,
    clientMs: null,
    measured: input.measured,
    at: new Date().toISOString(),
    dataset: deriveDataset(query),
    queryHash: hashQuery(query),
    searchGroup: input.searchGroup,
    searchId: input.search.id,
    searchName: input.search.name,
    sessionId: input.session.id,
    sessionName: input.session.name,
  };
  try {
    const result = await run(query, {
      earliestSec: input.window.earliestSec,
      latestSec: input.window.latestSec,
      searchGroup: input.searchGroup,
      signal,
    });
    const { insight, computeWait } = result;
    // Filed by what the server says ran, not by what was planned — a size
    // sweep that launched an S3 search must not record it as a size.
    const attributed = attributeRun({ planned: input.planned, path: insight.path, engineTier: input.engineTier });
    return {
      ...base,
      engine: attributed.target,
      jobId: result.jobId,
      totalMs: result.totalMs,
      engineMs: result.engineMs,
      queueMs: result.queueMs,
      clientMs: Math.round(result.clientMs),
      totalEventCount: result.totalEventCount,
      status: 'Success',
      notes: [input.measured ? '' : 'Warm-up', input.note ?? '', attributed.note].filter(Boolean).join(' · '),
      path: insight.path,
      billableCpuMs: insight.billableCpuMs,
      totalCpuMs: insight.totalCpuMs,
      executors: insight.executors,
      // Null, not zero, when the job never reported node statuses: a v1 or
      // Lakehouse job did not "wait 0 s", it just did not say.
      computeCold: computeWait.reported ? computeWait.peakCold : null,
      computeWarm: computeWait.reported ? computeWait.peakWarm : null,
      computeWaitMs: computeWait.reported ? computeWait.waitMs : null,
      providerTypes: insight.providerTypes,
      computeTypes: insight.computeTypes,
      cache: insight.cache,
    };
  } catch (cause) {
    if (signal.aborted) throw cause;
    return {
      ...base,
      jobId: cause instanceof PerfRunError ? (cause.jobId ?? '') : '',
      totalMs: null,
      engineMs: null,
      queueMs: null,
      clientMs: Math.round(performance.now() - started),
      totalEventCount: null,
      status: 'Error',
      notes: [input.note ?? '', cause instanceof Error ? cause.message : String(cause)].filter(Boolean).join(' · '),
    };
  }
}
