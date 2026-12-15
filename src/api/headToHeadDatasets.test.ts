// Lake vs Lakehouse with an empty library: the two pickers listed only saved searches, so an
// operator with none could choose nothing. Now a pair can start from two datasets and a query
// the operator types (nothing prefilled: the library ships empty on purpose).
import { describe, expect, it } from 'vitest';
import { buildCatalog } from './federated';
import { datasetPairError, datasetsBySide, findPairs, pairFromDatasets, searchesForSide, searchOnDataset } from './headToHead';
import { EMPTY_LIBRARY, makeSearch, MAX_SEARCHES } from './searches';

const CATALOG = buildCatalog([
  { id: 'aws_flowlogs', type: 'cribl_lake' },
  { id: 's3_archive', type: 's3' },
  { id: 'flowlogs_lh', type: 'cribl_search', engine: 'criblcoffee' },
  { id: 'both', type: 'cribl_meta', datasets: ['aws_flowlogs', 'flowlogs_lh'] },
  { id: '$vt_results', type: 'cribl_internal' },
]);

describe('pair from two datasets', () => {
  it('splits datasets by side, leaving out groups and internal ones', () => {
    expect(datasetsBySide(CATALOG)).toEqual({ lake: ['aws_flowlogs', 's3_archive'], lakehouse: ['flowlogs_lh'] });
    expect(datasetsBySide(null)).toEqual({ lake: [], lakehouse: [] });
  });

  it('needs both datasets and a typed query without its own dataset term', () => {
    const ok = { lakeDataset: 'aws_flowlogs', lakehouseDataset: 'flowlogs_lh', query: '| summarize n = count()' };
    expect(datasetPairError(EMPTY_LIBRARY, ok)).toBeUndefined();
    expect(datasetPairError(EMPTY_LIBRARY, { ...ok, lakeDataset: '' })).toMatch(/Lake/);
    expect(datasetPairError(EMPTY_LIBRARY, { ...ok, lakehouseDataset: '' })).toMatch(/Lakehouse/);
    expect(datasetPairError(EMPTY_LIBRARY, { ...ok, query: '  |  ' })).toMatch(/Type the query/);
    expect(datasetPairError(EMPTY_LIBRARY, { ...ok, query: 'dataset="x" | count' })).toMatch(/Leave the dataset out/);
    const full = { ...EMPTY_LIBRARY, searches: Array.from({ length: MAX_SEARCHES - 1 }, (_, i) => makeSearch({ name: `s${i}`, text: 'dataset="a" | count' }, i)) };
    expect(datasetPairError(full, ok)).toMatch(/full/);
  });

  it('saves two paired searches with the same query that the page finds as a pair', () => {
    expect(searchOnDataset('aws_flowlogs', 'summarize n = count()')).toBe('dataset="aws_flowlogs"\n| summarize n = count()');
    const made = pairFromDatasets(EMPTY_LIBRARY, { lakeDataset: 'aws_flowlogs', lakehouseDataset: 'flowlogs_lh', query: '| summarize n = count()' }, 1_000);
    expect(made.ids).not.toBeNull();
    const [lake, lakehouse] = made.library.searches;
    expect(lake.text).toBe('dataset="aws_flowlogs"\n| summarize n = count()');
    expect(lakehouse.text).toBe('dataset="flowlogs_lh"\n| summarize n = count()');
    expect(lake.counterpartId).toBe(lakehouse.id);
    expect(lakehouse.counterpartId).toBe(lake.id);
    expect(findPairs(made.library, CATALOG)).toEqual([{ lake, lakehouse }]);
    // Nothing changes when the input can't make a pair.
    expect(pairFromDatasets(EMPTY_LIBRARY, { lakeDataset: '', lakehouseDataset: 'flowlogs_lh', query: 'x' }, 1).library).toBe(EMPTY_LIBRARY);
  });

  it('lists each side only the searches that run there (and ones the catalog cannot place)', () => {
    const lake = makeSearch({ name: 'l', text: 'dataset="aws_flowlogs" | count' }, 1);
    const lh = makeSearch({ name: 'h', text: 'dataset="flowlogs_lh" | count' }, 2);
    const unknown = makeSearch({ name: 'u', text: 'dataset="nowhere" | count' }, 3);
    expect(searchesForSide([lake, lh, unknown], CATALOG, 'lake').map((x) => x.name)).toEqual(['l', 'u']);
    expect(searchesForSide([lake, lh, unknown], CATALOG, 'lakehouse').map((x) => x.name)).toEqual(['h', 'u']);
  });
});
