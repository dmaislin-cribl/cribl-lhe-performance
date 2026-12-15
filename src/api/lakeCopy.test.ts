import { describe, expect, it } from 'vitest';
import {
  CREATE_SIZES,
  MAX_CHUNKS,
  destCountQuery,
  describeActions,
  executeCopy,
  isLargeCreateSize,
  exportQuery,
  makeCopyJob,
  pairError,
  pairFromCopy,
  parityOf,
  planChunks,
  readCount,
  recheckCopy,
  sourceCountQuery,
  sourceError,
  sourceWarnings,
  upsertCopy,
  validatePlan,
  windowsOutsideCopy,
  type CopyDeps,
  type CopyJob,
  type CopyPlan,
  type EngineInfo,
} from './lakeCopy';
import { EMPTY_LIBRARY, counterpartOf } from './searches';

const HOUR = 3600;
const T0 = 1_790_000_000 - (1_790_000_000 % HOUR);

function plan(overrides: Partial<CopyPlan> = {}): CopyPlan {
  return {
    sourceQuery: 'dataset="lake_web" | where status >= 500',
    earliestSec: T0,
    latestSec: T0 + 12 * HOUR,
    chunkHours: 6,
    concurrency: 2,
    destDataset: 'web_lhe',
    create: { engineId: 'perf_engine', newEngineSize: 'small', retentionDays: 30 },
    ...overrides,
  };
}

const ctx = { datasetIds: new Set(['lake_web', 'existing_lhe']), engines: [{ id: 'main', status: 'ready' }] };

describe('queries', () => {
  it('appends the export without tee, so a Lakehouse export is never capped at the results limit', () => {
    const query = exportQuery('dataset="lake_web" |  ', 'web_lhe');
    expect(query).toBe('dataset="lake_web"\n| export to search web_lhe');
    expect(query).not.toMatch(/tee/);
  });

  it('counts the source search as written and the destination by dataset', () => {
    expect(sourceCountQuery('dataset="a" | where x == 1')).toBe('dataset="a" | where x == 1\n| summarize n=count()');
    expect(destCountQuery('web_lhe')).toBe('dataset="web_lhe" | summarize n=count()');
  });

  it('refuses an id that could inject KQL', () => {
    expect(() => exportQuery('dataset="a"', 'x | send')).toThrow();
    expect(() => destCountQuery('a" | send "')).toThrow();
  });

  it('reads n as a number or numeric string, and null otherwise', () => {
    expect(readCount([{ n: 5 }])).toBe(5);
    expect(readCount([{ n: '7' }])).toBe(7);
    // A finished count over an empty range returns no row, not n=0.
    expect(readCount([])).toBe(0);
    expect(readCount([{ n: 'x' }])).toBeNull();
  });
});

describe('validation', () => {
  it('accepts a complete plan that creates engine and dataset', () => {
    expect(validatePlan(plan(), ctx)).toBeUndefined();
  });

  it('rejects a source that already exports or names no dataset', () => {
    expect(sourceError('dataset="a" | export to lake b')).toMatch(/export or send/);
    expect(sourceError('| where x')).toMatch(/Name the source dataset/);
    expect(sourceError('')).toMatch(/Enter the search/);
  });

  it('warns when the search aggregates, since the copy would hold summary rows', () => {
    expect(sourceWarnings('dataset="a" | summarize count() by host', 'federated')[0]).toMatch(/summary rows/);
    expect(sourceWarnings('dataset="a"', 'lakehouse')[0]).toMatch(/already a Lakehouse/);
  });

  it('rejects copying a dataset onto itself', () => {
    expect(validatePlan(plan({ destDataset: 'lake_web' }), ctx)).toMatch(/cannot be the dataset/);
  });

  it('rejects creating a dataset or engine that already exists', () => {
    expect(validatePlan(plan({ destDataset: 'existing_lhe' }), ctx)).toMatch(/already exists/);
    expect(validatePlan(plan({ create: { engineId: 'main', newEngineSize: 'small', retentionDays: 30 } }), ctx)).toMatch(/reserved|already exists/);
  });

  it('requires an existing engine or dataset to be real', () => {
    expect(validatePlan(plan({ create: { engineId: 'nope', retentionDays: 30 } }), ctx)).toMatch(/not found/);
    expect(validatePlan(plan({ create: undefined, destDataset: 'missing' }), ctx)).toMatch(/not found/);
    expect(validatePlan(plan({ create: undefined, destDataset: 'existing_lhe' }), ctx)).toBeUndefined();
  });

  it('caps the chunk count', () => {
    const tooMany = plan({ chunkHours: 1, latestSec: T0 + (MAX_CHUNKS + 1) * HOUR });
    expect(validatePlan(tooMany, ctx)).toMatch(/chunks/);
  });

  it('offers every size Nano to 22XLarge by its API id, and says who can create each', () => {
    const ids = CREATE_SIZES.map((size) => size.id);
    expect(ids.slice(0, 2)).toEqual(['3xsmall', '2xsmall']);
    expect(ids[ids.length - 1]).toBe('22xlarge');
    expect(ids).toHaveLength(28);
    expect(ids).not.toContain('2xlarge-plus');
    expect(CREATE_SIZES.find((size) => size.id === '2xlarge')?.access).toBe('self');
    expect(CREATE_SIZES.find((size) => size.id === '6xlarge')?.access).toBe('sales');
    expect(CREATE_SIZES.find((size) => size.id === '22xlarge')?.access).toBe('operator');
    expect(validatePlan(plan({ create: { engineId: 'e1', newEngineSize: '22xlarge', retentionDays: 30 } }), ctx)).toBeUndefined();
    expect(validatePlan(plan({ create: { engineId: 'e1', newEngineSize: '23xlarge', retentionDays: 30 } }), ctx)).toMatch(/size/);
  });

  it('warns before creating a size that is not self-service, or one that can never shrink', () => {
    expect(isLargeCreateSize('2xlarge')).toBe(false);
    expect(isLargeCreateSize('3xlarge')).toBe(true);
    const sales = describeActions(plan({ create: { engineId: 'e1', newEngineSize: '4xlarge', retentionDays: 30 } })).join(' ');
    expect(sales).toMatch(/on request/);
    expect(sales).toMatch(/below 3XLarge/);
    const operator = describeActions(plan({ create: { engineId: 'e1', newEngineSize: '10xlarge', retentionDays: 30 } })).join(' ');
    expect(operator).toMatch(/cribl_operator/);
  });
});

describe('planning', () => {
  it('covers the range with contiguous chunks, the last one shorter', () => {
    const chunks = planChunks(T0, T0 + 13 * HOUR, 6);
    expect(chunks.map((chunk) => [chunk.earliestSec - T0, chunk.latestSec - T0])).toEqual([
      [0, 6 * HOUR],
      [6 * HOUR, 12 * HOUR],
      [12 * HOUR, 13 * HOUR],
    ]);
  });

  it('lists the engine as a billed action only when one is created', () => {
    expect(describeActions(plan()).join(' ')).toMatch(/billed by size/);
    expect(describeActions(plan({ create: undefined })).join(' ')).not.toMatch(/engine/i);
  });
});

/** A fake Cribl: engines that turn ready after N polls, datasets, and event counts per range. */
function fakeDeps(options: {
  readyAfter?: number;
  events: (query: string, earliestSec: number, latestSec: number) => number;
  failChunkAt?: number;
  notReadyTimes?: number;
}) {
  let polls = 0;
  let clock = 0;
  let notReady = options.notReadyTimes ?? 0;
  const engines: EngineInfo[] = [];
  const calls: string[] = [];
  const updates: CopyJob[] = [];
  const deps: CopyDeps = {
    async listEngines() {
      polls += 1;
      return engines.map((engine) => ({ ...engine, status: polls > (options.readyAfter ?? 0) ? 'ready' : 'provisioning' }));
    },
    async createEngine(id, tierSize) {
      calls.push(`engine ${id} ${tierSize}`);
      engines.push({ id, tierSize });
      return true;
    },
    async createDataset(id, engineId) {
      calls.push(`dataset ${id} ${engineId}`);
      return true;
    },
    async runSearch(query, earliestSec, latestSec) {
      if (/export to search/.test(query)) {
        if (notReady > 0) {
          notReady -= 1;
          throw new Error('Dataset web_lhe not found');
        }
        if (earliestSec === options.failChunkAt) throw new Error('job failed');
        calls.push(`export ${earliestSec - T0}`);
        return { jobId: `j${earliestSec}`, rows: [{ eventsOut: options.events('dataset="lake_web"', earliestSec, latestSec) }] };
      }
      return { jobId: 'count', rows: [{ n: options.events(query, earliestSec, latestSec) }] };
    },
    update(job) {
      updates.push(job);
    },
    async sleep(ms) {
      clock += ms;
    },
    now: () => clock,
  };
  return { deps, calls, updates };
}

const perHour = (query: string, earliestSec: number, latestSec: number) =>
  (latestSec - earliestSec) / HOUR * (query.includes('lake_web') ? 10 : 10);

describe('executeCopy', () => {
  it('creates the engine, waits for ready, creates the dataset, copies every chunk and checks', async () => {
    const { deps, calls } = fakeDeps({ readyAfter: 2, events: perHour });
    const job = await executeCopy(makeCopyJob(plan(), 0), deps, { signal: new AbortController().signal });
    expect(calls.slice(0, 2)).toEqual(['engine perf_engine small', 'dataset web_lhe perf_engine']);
    expect(calls.filter((call) => call.startsWith('export'))).toHaveLength(2);
    expect(job.status).toBe('completed');
    expect(job.parity).toMatchObject({ source: 120, dest: 120 });
    // What each export said it wrote, as Cribl reports it in eventsOut.
    expect(job.chunks.map((chunk) => chunk.exported)).toEqual([60, 60]);
    expect(job.log.some((line) => /reported writing 120 events/.test(line.text))).toBe(true);
  });

  it('marks a failed chunk, keeps going, and does not retry it on its own', async () => {
    const { deps, calls } = fakeDeps({ events: perHour, failChunkAt: T0 });
    const job = await executeCopy(makeCopyJob(plan(), 0), deps, { signal: new AbortController().signal });
    expect(job.chunks.map((chunk) => chunk.status)).toEqual(['failed', 'done']);
    expect(calls.filter((call) => call.startsWith('export'))).toEqual([`export ${6 * HOUR}`]);
    expect(job.status).toBe('mismatch');
  });

  it('retries a chunk while a new dataset is not accepting data yet', async () => {
    const { deps } = fakeDeps({ events: perHour, notReadyTimes: 2 });
    const job = await executeCopy(makeCopyJob(plan({ concurrency: 1 }), 0), deps, { signal: new AbortController().signal });
    expect(job.chunks.every((chunk) => chunk.status === 'done')).toBe(true);
  });

  it('names the chunks that differ when the totals disagree', async () => {
    const events = (query: string, earliestSec: number, latestSec: number) => {
      const hours = (latestSec - earliestSec) / HOUR;
      // The Lakehouse side lost the second chunk.
      if (query.startsWith('dataset="web_lhe"')) return earliestSec >= T0 + 6 * HOUR ? 0 : Math.min(hours, 6) * 10;
      return hours * 10;
    };
    const { deps } = fakeDeps({ events });
    const job = await executeCopy(makeCopyJob(plan(), 0), deps, { signal: new AbortController().signal });
    expect(job.status).toBe('mismatch');
    expect(job.chunks.map((chunk) => parityOf(chunk.sourceCount, chunk.destCount))).toEqual(['match', 'short']);
  });

  it('subtracts what an existing dataset already held over the range', async () => {
    let copied = false;
    const events = (query: string, earliestSec: number, latestSec: number) => {
      const hours = (latestSec - earliestSec) / HOUR;
      if (query.startsWith('dataset="existing_lhe"')) return 5 + (copied ? hours * 10 : 0);
      return hours * 10;
    };
    const { deps } = fakeDeps({ events });
    const run = deps.runSearch;
    deps.runSearch = async (query, e, l, t, s) => {
      if (/export/.test(query)) copied = true;
      return run(query, e, l, t, s);
    };
    const job = await executeCopy(makeCopyJob(plan({ create: undefined, destDataset: 'existing_lhe' }), 0), deps, {
      signal: new AbortController().signal,
    });
    expect(job.destBaseline).toBe(5);
    expect(job.status).toBe('completed');
  });

  it('stops cleanly and resumes from the chunks not yet copied', async () => {
    const controller = new AbortController();
    const { deps, calls } = fakeDeps({ events: perHour });
    const run = deps.runSearch;
    deps.runSearch = async (query, e, l, t, s) => {
      const out = await run(query, e, l, t, s);
      if (/export/.test(query)) controller.abort();
      return out;
    };
    const stopped = await executeCopy(makeCopyJob(plan({ concurrency: 1 }), 0), deps, { signal: controller.signal });
    expect(stopped.status).toBe('stopped');
    expect(stopped.chunks.map((chunk) => chunk.status)).toEqual(['done', 'pending']);

    deps.runSearch = run;
    const resumed = await executeCopy(stopped, deps, { signal: new AbortController().signal });
    expect(resumed.status).toBe('completed');
    // The engine and dataset are not created twice.
    expect(calls.filter((call) => call.startsWith('engine') || call.startsWith('dataset'))).toHaveLength(2);
  });

  it('marks a chunk left running by a closed page as failed, not done', async () => {
    const job = makeCopyJob(plan({ create: undefined, destDataset: 'existing_lhe' }), 0);
    job.chunks[0].status = 'running';
    job.destBaseline = 0;
    const { deps } = fakeDeps({ events: perHour });
    const out = await executeCopy(job, deps, { signal: new AbortController().signal });
    expect(out.chunks[0].status).toBe('failed');
    expect(out.chunks[0].error).toMatch(/Interrupted/);
  });

  it('rechecks without copying again', async () => {
    const { deps, calls } = fakeDeps({ events: perHour });
    const job = makeCopyJob(plan(), 0);
    job.chunks.forEach((chunk) => (chunk.status = 'done'));
    const out = await recheckCopy(job, deps, new AbortController().signal);
    expect(out.status).toBe('completed');
    expect(calls).toEqual([]);
  });
});

describe('pairing', () => {
  it('creates the Lake search and its Lakehouse twin, paired', () => {
    const job = { ...makeCopyJob(plan(), 0), status: 'completed' as const };
    const { library, ids } = pairFromCopy(EMPTY_LIBRARY, job, 1000);
    expect(ids).not.toBeNull();
    const [lakeId, lhId] = ids!;
    expect(library.searches.find((s) => s.id === lakeId)?.text).toBe('dataset="lake_web" | where status >= 500');
    expect(library.searches.find((s) => s.id === lhId)?.text).toBe('dataset="web_lhe" | where status >= 500');
    expect(counterpartOf(library, lakeId)?.id).toBe(lhId);
  });

  it('refuses before the copy finishes, or with several source datasets', () => {
    expect(pairError(makeCopyJob(plan(), 0), EMPTY_LIBRARY)).toMatch(/Finish/);
    const multi = { ...makeCopyJob(plan({ sourceQuery: 'dataset=a,b' }), 0), status: 'completed' as const };
    expect(pairError(multi, EMPTY_LIBRARY)).toMatch(/several/);
  });

  it('flags test windows that reach outside the copied range', () => {
    const windows = [
      { id: 'inside', earliestSec: T0 + HOUR, latestSec: T0 + 2 * HOUR },
      { id: 'after', earliestSec: T0 + 11 * HOUR, latestSec: T0 + 13 * HOUR },
    ];
    expect(windowsOutsideCopy(windows, plan())).toEqual(['after']);
  });
});

describe('storage', () => {
  it('replaces a copy in place and puts a new one first', () => {
    const a = makeCopyJob(plan(), 1);
    const b = makeCopyJob(plan(), 2);
    const list = upsertCopy(upsertCopy([], a), b);
    expect(list.map((job) => job.id)).toEqual([b.id, a.id]);
    expect(upsertCopy(list, { ...a, name: 'x' }).map((job) => job.name)).toEqual([b.name, 'x']);
  });
});
