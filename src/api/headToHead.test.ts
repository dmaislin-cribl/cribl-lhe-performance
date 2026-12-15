import { describe, expect, it } from 'vitest';
import type { RunRecord } from './appSettings';
import { buildCatalog } from './federated';
import {
  COPIED_WINDOW_ID,
  copyBetween,
  datasetPairError,
  datasetsBySide,
  pairFromDatasets,
  searchOnDataset,
  searchesForSide,
  findPairs,
  formatRatio,
  headToHeadSessions,
  lakehouseEngineOf,
  planSteps,
  planWarnings,
  resultsToCsv,
  resultsToMarkdown,
  SESSION_NOTE,
  summarizeRuns,
  validatePlan,
  type H2HPlan,
} from './headToHead';
import type { SavedSearch, SearchLibrary } from './searches';

const CATALOG = buildCatalog([
  { id: 'lake_logs', type: 'cribl_lake', provider: 'cribl_lake' },
  { id: 'lhe_logs', type: 'cribl_search', provider: 'lakehouse', engine: 'perf_engine' },
  { id: 'lhe_other', type: 'cribl_search', provider: 'lakehouse', engine: 'other_engine' },
]);

function search(id: string, text: string, counterpartId?: string): SavedSearch {
  return { id, name: id, text, notes: '', counterpartId, createdAt: '', updatedAt: '' };
}

const LAKE = search('lake', 'dataset="lake_logs" | summarize n=count()', 'lhe');
const LHE = search('lhe', 'dataset="lhe_logs" | summarize n=count()', 'lake');

let seq = 0;
function run(fields: Partial<RunRecord>): RunRecord {
  seq += 1;
  return {
    id: `r${seq}`,
    jobId: `j${seq}`,
    engine: 'medium',
    window: 'T1',
    earliestSec: 0,
    latestSec: 3600,
    totalMs: 1000,
    engineMs: null,
    queueMs: null,
    clientMs: null,
    totalEventCount: 500,
    status: 'Success',
    notes: '',
    measured: true,
    at: '',
    dataset: '',
    queryHash: '',
    searchGroup: 'default_search',
    searchId: '',
    searchName: '',
    sessionId: 's1',
    sessionName: 'S',
    ...fields,
  };
}

function plan(fields: Partial<H2HPlan> = {}): H2HPlan {
  return {
    lake: LAKE,
    lakehouse: LHE,
    windows: [{ id: 'T1', label: '1 hour', earliestSec: 0, latestSec: 3600 }],
    repetitions: 10,
    engineTier: 'medium',
    ...fields,
  };
}

describe('planSteps', () => {
  it('warms up each side, then interleaves, alternating which side goes first', () => {
    const steps = planSteps([{ id: 'T1' }], 3);
    expect(steps).toHaveLength(2 * (3 + 1));
    expect(steps.slice(0, 2).map((step) => [step.side, step.measured])).toEqual([
      ['lake', false],
      ['lakehouse', false],
    ]);
    expect(steps.slice(2).map((step) => step.side)).toEqual([
      'lake', 'lakehouse',
      'lakehouse', 'lake',
      'lake', 'lakehouse',
    ]);
  });

  it('runs every window in turn', () => {
    const steps = planSteps([{ id: 'T1' }, { id: COPIED_WINDOW_ID }], 2);
    expect(steps.filter((step) => step.windowId === COPIED_WINDOW_ID)).toHaveLength(6);
    expect(steps.filter((step) => step.measured)).toHaveLength(8);
  });
});

describe('pairs', () => {
  it('finds Lake/Lakehouse pairs, Lake first, once each', () => {
    const library: SearchLibrary = {
      searches: [LHE, LAKE, search('loner', 'dataset="lake_logs"')],
      selectedIds: [],
    };
    const pairs = findPairs(library, CATALOG);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].lake.id).toBe('lake');
    expect(pairs[0].lakehouse.id).toBe('lhe');
  });

  it('skips pairs it cannot classify', () => {
    const library: SearchLibrary = { searches: [LAKE, LHE], selectedIds: [] };
    expect(findPairs(library, null)).toEqual([]);
  });

  it('reads the engine a Lakehouse dataset is on', () => {
    expect(lakehouseEngineOf(LHE.text, CATALOG)).toBe('perf_engine');
    expect(lakehouseEngineOf(LAKE.text, CATALOG)).toBeNull();
    expect(lakehouseEngineOf('dataset="lhe_logs,lhe_other"', CATALOG)).toBeNull();
  });
});

describe('validatePlan', () => {
  it('accepts a complete plan', () => {
    expect(validatePlan(plan())).toBeNull();
  });

  it('names what is missing', () => {
    expect(validatePlan(plan({ lake: null }))).toMatch(/Lake/);
    expect(validatePlan(plan({ lakehouse: LAKE }))).toMatch(/different/);
    expect(validatePlan(plan({ windows: [] }))).toMatch(/window/);
    expect(validatePlan(plan({ repetitions: 0 }))).toMatch(/Repetitions/);
    expect(validatePlan(plan({ engineTier: '' }))).toMatch(/engine/);
    expect(validatePlan(plan({ windows: [{ id: 'x', label: 'x', earliestSec: 10, latestSec: 10 }] }))).toMatch(/ends/);
  });

  it('warns when the sample is too small to test, or the sides are swapped', () => {
    expect(planWarnings(plan({ repetitions: 3 }), CATALOG).join(' ')).toMatch(/significance/);
    expect(planWarnings(plan({ lake: LHE, lakehouse: LAKE }), CATALOG)).toHaveLength(2);
    expect(planWarnings(plan(), CATALOG)).toEqual([]);
  });
});

describe('summarizeRuns', () => {
  const lakeRuns = Array.from({ length: 10 }, (_, index) =>
    run({ engine: 'federated', totalMs: 6000 + index * 10, billableCpuMs: 2000 }),
  );
  const lheRuns = Array.from({ length: 10 }, (_, index) => run({ engine: 'medium', totalMs: 1000 + index * 10 }));
  const warmups = [run({ engine: 'federated', measured: false, totalMs: 99_999 }), run({ measured: false, totalMs: 99_999 })];

  it('compares the sides and calls a clear difference', () => {
    const [result] = summarizeRuns([...lakeRuns, ...lheRuns, ...warmups], { T1: '1 hour' });
    expect(result.label).toBe('1 hour');
    expect(result.lake.n).toBe(10);
    expect(result.lakehouse.n).toBe(10);
    // Nearest-rank median: the 5th of 10.
    expect(result.speedup).toBeCloseTo(6040 / 1040, 5);
    expect(result.shiftMs).toBeLessThan(0);
    expect(result.p).toBeLessThan(0.05);
    expect(result.delta).toBe(1);
    expect(result.countsMatch).toBe(true);
    expect(result.lake.billableCpuMs).toBe(2000);
    expect(result.verdict).toMatch(/Lakehouse is 5\.\d× faster/);
  });

  it('refuses to call it when the two sides read different events', () => {
    const [result] = summarizeRuns([...lakeRuns, ...lheRuns.map((entry) => ({ ...entry, totalEventCount: 499 }))]);
    expect(result.countsMatch).toBe(false);
    expect(result.verdict).toMatch(/different events/);
  });

  it('gives medians but no test on a small sample', () => {
    const [result] = summarizeRuns([...lakeRuns.slice(0, 3), ...lheRuns.slice(0, 3)]);
    expect(result.p).toBeNull();
    expect(result.pReason).toMatch(/Needs/);
    expect(result.verdict).toMatch(/too few runs/);
  });

  it('counts failures, and keeps windows in the order they ran', () => {
    const results = summarizeRuns([
      run({ window: COPIED_WINDOW_ID, engine: 'federated', status: 'Error', totalMs: null }),
      run({ window: COPIED_WINDOW_ID }),
      run({ window: 'T1', engine: 'federated' }),
    ]);
    expect(results.map((result) => result.windowId)).toEqual(['T1', COPIED_WINDOW_ID]);
    expect(results[1].label).toBe('Copied range');
    expect(results[1].lake.failed).toBe(1);
    expect(results[1].verdict).toMatch(/Not enough/);
  });

  it('exports CSV and Markdown with one row per window', () => {
    const results = summarizeRuns([...lakeRuns, ...lheRuns]);
    expect(resultsToCsv(results).split('\r\n')).toHaveLength(2);
    const markdown = resultsToMarkdown(results, { Engine: 'perf_engine (Medium)' });
    expect(markdown).toMatch(/\*\*Engine:\*\* perf_engine/);
    expect(markdown).toMatch(/\| Window \|/);
  });
});

describe('helpers', () => {
  it('formats ratios', () => {
    expect(formatRatio(5.76)).toBe('5.8×');
    expect(formatRatio(12.4)).toBe('12×');
    expect(formatRatio(null)).toBe('—');
  });

  it('lists only this page\'s sessions, newest first', () => {
    const sessions = [
      { notes: `${SESSION_NOTE}: a`, startedAt: '2026-01-01' },
      { notes: 'Sweep: x', startedAt: '2026-03-01' },
      { notes: `${SESSION_NOTE}: b`, startedAt: '2026-02-01' },
    ];
    expect(headToHeadSessions(sessions).map((session) => session.notes)).toEqual([`${SESSION_NOTE}: b`, `${SESSION_NOTE}: a`]);
  });
});

describe('starting from two datasets', () => {
  const EMPTY: SearchLibrary = { searches: [], selectedIds: [] };
  const input = { lakeDataset: 'lake_logs', lakehouseDataset: 'lhe_logs', query: '| summarize n=count()' };

  it('splits the catalog into the two sides', () => {
    expect(datasetsBySide(CATALOG)).toEqual({ lake: ['lake_logs'], lakehouse: ['lhe_logs', 'lhe_other'] });
    expect(datasetsBySide(null)).toEqual({ lake: [], lakehouse: [] });
  });

  it('offers each side only the searches that run there', () => {
    const unknown = search('u', 'dataset="nowhere" | limit 1');
    expect(searchesForSide([LAKE, LHE, unknown], CATALOG, 'lake').map((entry) => entry.id)).toEqual(['lake', 'u']);
    expect(searchesForSide([LAKE, LHE, unknown], CATALOG, 'lakehouse').map((entry) => entry.id)).toEqual(['lhe', 'u']);
  });

  it('puts the same query on both datasets', () => {
    expect(searchOnDataset('lake_logs', '| summarize n=count()')).toBe('dataset="lake_logs"\n| summarize n=count()');
    expect(searchOnDataset('lake_logs', 'summarize n=count()')).toBe('dataset="lake_logs"\n| summarize n=count()');
  });

  it('says what is missing before it saves anything', () => {
    expect(datasetPairError(EMPTY, { ...input, lakeDataset: '' })).toMatch(/Lake/);
    expect(datasetPairError(EMPTY, { ...input, lakehouseDataset: '' })).toMatch(/Lakehouse/);
    expect(datasetPairError(EMPTY, { ...input, query: ' | ' })).toMatch(/query/);
    expect(datasetPairError(EMPTY, { ...input, query: 'dataset="x" | limit 1' })).toMatch(/dataset/);
    expect(datasetPairError(EMPTY, input)).toBeUndefined();
  });

  it('saves two paired searches that the pair finder then offers', () => {
    const made = pairFromDatasets(EMPTY, input, 1_700_000_000_000);
    expect(made.ids).not.toBeNull();
    expect(made.library.searches).toHaveLength(2);
    const pairs = findPairs(made.library, CATALOG);
    expect(pairs).toHaveLength(1);
    expect([pairs[0].lake.id, pairs[0].lakehouse.id]).toEqual(made.ids);
    expect(pairs[0].lake.name).toBe('Lake · lake_logs');
  });

  it('leaves the library alone when the input is incomplete', () => {
    const made = pairFromDatasets(EMPTY, { ...input, query: '' }, 0);
    expect(made.ids).toBeNull();
    expect(made.library).toBe(EMPTY);
  });

  it('finds the latest finished copy between two datasets', () => {
    const copy = (status: string, updatedAt: number, dest = 'lhe_logs') => ({
      status,
      updatedAt,
      plan: { sourceQuery: 'dataset="lake_logs" | where x', destDataset: dest },
    });
    const copies = [copy('completed', 1), copy('mismatch', 3), copy('failed', 9), copy('completed', 5, 'lhe_other')];
    expect(copyBetween(copies, 'lake_logs', 'lhe_logs')?.updatedAt).toBe(3);
    expect(copyBetween(copies, 'lake_logs', 'nope')).toBeNull();
    expect(copyBetween(copies, '', 'lhe_logs')).toBeNull();
  });
});
