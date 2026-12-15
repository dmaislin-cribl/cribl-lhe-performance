import { describe, expect, it } from 'vitest';
import { buildCatalog } from './federated';
import { readiness, sessionLink, setupChecklist } from './home';

const FULL = buildCatalog([
  { id: 'lake_logs', type: 'cribl_lake', provider: 'cribl_lake' },
  { id: 'lhe_logs', type: 'cribl_search', provider: 'lakehouse', engine: 'perf_engine' },
]);

const base = { searchGroup: 'default_search', enginesError: '', savedSearches: 0, runs: 0 };

describe('setupChecklist', () => {
  it('is loading until the catalog and engines arrive', () => {
    const items = setupChecklist({ ...base, catalog: null, engines: null, savedSearches: null, runs: null });
    expect(items.every((item) => item.status === 'loading')).toBe(true);
  });

  it('marks a ready workspace done and saved searches optional', () => {
    const items = setupChecklist({ ...base, catalog: FULL, engines: [{ id: 'perf_engine', status: 'ready' }], runs: 3 });
    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    expect(byId.search.status).toBe('done');
    expect(byId.lake.status).toBe('done');
    expect(byId.lakehouse.status).toBe('done');
    expect(byId.engines.status).toBe('done');
    expect(byId.searches.status).toBe('optional');
    expect(byId.runs.status).toBe('done');
    expect(readiness(items)).toEqual({ done: 5, total: 5 });
  });

  it('points a missing Lakehouse side at the copy page', () => {
    const lakeOnly = buildCatalog([{ id: 'lake_logs', type: 'cribl_lake', provider: 'cribl_lake' }]);
    const items = setupChecklist({ ...base, catalog: lakeOnly, engines: [] });
    const lakehouse = items.find((item) => item.id === 'lakehouse');
    expect(lakehouse?.status).toBe('todo');
    expect(lakehouse?.to).toBe('/copy');
    expect(items.find((item) => item.id === 'runs')?.to).toBe('/lake-vs-lakehouse');
    expect(readiness(items).done).toBeLessThan(readiness(items).total);
  });

  it('reports an engine-list error as a to-do', () => {
    const items = setupChecklist({ ...base, catalog: FULL, engines: null, enginesError: 'HTTP 403' });
    expect(items.find((item) => item.id === 'engines')).toMatchObject({ status: 'todo', detail: 'HTTP 403' });
  });
});

describe('sessionLink', () => {
  it('opens Lake vs Lakehouse sessions on their own page', () => {
    expect(sessionLink({ id: 's 1', notes: 'Lake vs Lakehouse: a vs b' })).toBe('/lake-vs-lakehouse?session=s%201');
    expect(sessionLink({ id: 's2', notes: '' })).toBe('/sessions?session=s2');
  });
});
