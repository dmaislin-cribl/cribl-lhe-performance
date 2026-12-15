import { describe, expect, it } from 'vitest';
import type { RunRecord } from './appSettings';
import { buildCatalog } from './federated';
import {
  COPIED_WINDOW_ID,
  CUSTOM_WINDOW_ID,
  RANGE_PRESETS,
  SESSION_NOTE,
  copyBetween,
  datasetsBySide,
  defaultSessionName,
  formatRatio,
  headToHeadSessions,
  planSteps,
  resolveRange,
  resultsToCsv,
  resultsToMarkdown,
  runInputError,
  searchOnDataset,
  sideSearch,
  summarizeRuns,
  plainVerdict,
  QUERY_TEMPLATES,
  validatePlan,
  type H2HPlan,
} from './headToHead';
import type { SavedSearch } from './searches';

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

describe('one query on two datasets', () => {
  const input = { lakeDataset: 'lake_logs', lakehouseDataset: 'lhe_logs', query: '| summarize n=count()' };

  it('splits the catalog into the two sides', () => {
    expect(datasetsBySide(CATALOG)).toEqual({ lake: ['lake_logs'], lakehouse: ['lhe_logs', 'lhe_other'] });
    expect(datasetsBySide(null)).toEqual({ lake: [], lakehouse: [] });
  });

  it('puts the same query on both datasets', () => {
    expect(searchOnDataset('lake_logs', '| summarize n=count()')).toBe('dataset="lake_logs"\n| summarize n=count()');
    expect(searchOnDataset('lake_logs', 'summarize n=count()')).toBe('dataset="lake_logs"\n| summarize n=count()');
  });

  it('says what is missing', () => {
    expect(runInputError({ ...input, lakeDataset: '' })).toMatch(/Lake/);
    expect(runInputError({ ...input, lakehouseDataset: '' })).toMatch(/Lakehouse/);
    expect(runInputError({ ...input, query: ' | ' })).toMatch(/query/);
    expect(runInputError({ ...input, query: 'dataset="x" | limit 1' })).toMatch(/dataset/);
    expect(runInputError(input)).toBeUndefined();
  });

  it('names each side by its dataset, with an id that follows the text', () => {
    const lake = sideSearch('lake', 'lake_logs', input.query);
    expect(lake.name).toBe('Lake · lake_logs');
    expect(lake.text).toBe('dataset="lake_logs"\n| summarize n=count()');
    expect(sideSearch('lake', 'lake_logs', input.query).id).toBe(lake.id);
    expect(sideSearch('lake', 'lake_logs', '| limit 1').id).not.toBe(lake.id);
    expect(sideSearch('lakehouse', 'lhe_logs', input.query).id).toMatch(/^h2h-lakehouse-/);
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

describe('time range', () => {
  const NOW = Date.UTC(2026, 11, 15, 14, 37);
  const HOUR_S = 3600;

  it('ends a preset at the last complete hour', () => {
    const range = resolveRange({ kind: 'preset', id: 'L4H' }, NOW)!;
    expect(range.latestSec).toBe(Date.UTC(2026, 11, 15, 14) / 1000);
    expect(range.latestSec - range.earliestSec).toBe(4 * HOUR_S);
    expect(range.label).toBe('Last 4 hours');
    expect(RANGE_PRESETS.map((preset) => preset.id)).toContain(range.id);
  });

  it('keeps a copied or custom range as given, and rejects an empty one', () => {
    expect(resolveRange({ kind: 'copy', earliestSec: 0, latestSec: HOUR_S }, NOW)).toMatchObject({ id: COPIED_WINDOW_ID, latestSec: HOUR_S });
    expect(resolveRange({ kind: 'custom', earliestSec: 0, latestSec: HOUR_S }, NOW)).toMatchObject({ id: CUSTOM_WINDOW_ID });
    expect(resolveRange({ kind: 'custom', earliestSec: HOUR_S, latestSec: HOUR_S }, NOW)).toBeNull();
    expect(resolveRange({ kind: 'custom', earliestSec: NaN, latestSec: HOUR_S }, NOW)).toBeNull();
    expect(resolveRange({ kind: 'preset', id: 'nope' }, NOW)).toBeNull();
  });

  it('names a session with a %Y%m%d%H%M suffix in local time', () => {
    const local = new Date(2026, 0, 5, 9, 7).getTime();
    expect(defaultSessionName(local)).toBe(`${SESSION_NOTE} 202601050907`);
  });
});

describe('plainVerdict and tone', () => {
  const lakeRuns = Array.from({ length: 10 }, (_, index) => run({ engine: 'federated', totalMs: 6000 + index * 10 }));
  const lheRuns = Array.from({ length: 10 }, (_, index) => run({ engine: 'medium', totalMs: 1000 + index * 10 }));

  it('names the faster side in plain time when the test calls it', () => {
    const [result] = summarizeRuns([...lakeRuns, ...lheRuns]);
    expect(result.tone).toBe('lakehouse');
    const text = plainVerdict(result);
    expect(text).toMatch(/6\.04 s on Lake and 1\.04 s on Lakehouse/);
    expect(text).toMatch(/Lakehouse was 5\.\d× faster/);
    expect(text).toMatch(/statistically significant/);
  });

  it('keeps the run times in run order for the chart', () => {
    const [result] = summarizeRuns([...lakeRuns, ...lheRuns].reverse());
    expect(result.lakeTimesMs).toHaveLength(10);
    expect(result.lakehouseTimesMs[0]).toBe(1000);
  });

  it('says noise when the sides overlap', () => {
    const lake = Array.from({ length: 10 }, (_, index) => run({ engine: 'federated', totalMs: 1000 + (index % 2) * 50 }));
    const lhe = Array.from({ length: 10 }, (_, index) => run({ engine: 'medium', totalMs: 1000 + ((index + 1) % 2) * 50 }));
    const [result] = summarizeRuns([...lake, ...lhe]);
    expect(result.tone).toBe('even');
    expect(plainVerdict(result)).toMatch(/within run-to-run noise/);
  });

  it('warns instead of comparing when the events differ', () => {
    const [result] = summarizeRuns([...lakeRuns, ...lheRuns.map((entry) => ({ ...entry, totalEventCount: 499 }))]);
    expect(result.tone).toBe('caution');
    expect(plainVerdict(result)).toMatch(/not reading the same data/);
  });

  it('is cautious with too few runs', () => {
    const [result] = summarizeRuns([...lakeRuns.slice(0, 2), ...lheRuns.slice(0, 2)]);
    expect(result.tone).toBe('caution');
    expect(plainVerdict(result)).toMatch(/too few runs/);
  });
});

describe('QUERY_TEMPLATES', () => {
  it('are runnable pipelines with no dataset term or time bounds', () => {
    expect(QUERY_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    for (const template of QUERY_TEMPLATES) {
      expect(template.query).not.toMatch(/dataset\s*=/);
      expect(template.query).not.toMatch(/earliest|latest/);
      expect(template.query).not.toMatch(/\(\?i\)/);
      expect(sideSearch('lake', 'lake_logs', template.query).text).toContain('dataset="lake_logs"');
    }
    expect(new Set(QUERY_TEMPLATES.map((template) => template.id)).size).toBe(QUERY_TEMPLATES.length);
  });
});
