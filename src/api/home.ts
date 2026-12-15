/**
 * The Get started page's live readiness checklist. Pure, so what it calls
 * "ready" is tested rather than eyeballed.
 *
 * Each item reads something the app can actually see — the dataset catalog,
 * the engine list, the search library, the run log — and, when it is not
 * satisfied, names the page that fixes it. Optional items never block: a
 * workspace with no saved searches can still run Lake vs Lakehouse.
 */

import type { DatasetCatalog } from './federated';
import { datasetsBySide, SESSION_NOTE } from './headToHead';

export type CheckStatus = 'done' | 'todo' | 'optional' | 'loading';

export interface CheckItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** Where to go to fix or use it. */
  to?: string;
  action?: string;
}

export interface ChecklistInput {
  searchGroup: string;
  /** Null while loading, or when it could not be read. */
  catalog: DatasetCatalog | null;
  /** Null while loading. */
  engines: { id: string; status?: string }[] | null;
  enginesError: string;
  savedSearches: number | null;
  runs: number | null;
}

function plural(count: number, word: string): string {
  return `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
}

export function setupChecklist(input: ChecklistInput): CheckItem[] {
  const { catalog, engines } = input;
  const sides = datasetsBySide(catalog);
  const items: CheckItem[] = [];

  items.push(
    !catalog
      ? { id: 'search', label: 'Cribl Search is reachable', status: 'loading', detail: `Reading datasets from ${input.searchGroup}…`, to: '/settings', action: 'Check the search group' }
      : { id: 'search', label: 'Cribl Search is reachable', status: 'done', detail: `${plural(catalog.size, 'dataset')} in ${input.searchGroup}.` },
  );

  if (catalog) {
    items.push(
      sides.lake.length
        ? { id: 'lake', label: 'Lake or federated data to search', status: 'done', detail: `${plural(sides.lake.length, 'federated dataset')}, such as ${sides.lake.slice(0, 2).join(', ')}.` }
        : { id: 'lake', label: 'Lake or federated data to search', status: 'todo', detail: 'No federated datasets are visible. Add a Cribl Lake or S3 dataset in Cribl Search.' },
    );
    items.push(
      sides.lakehouse.length
        ? { id: 'lakehouse', label: 'A Lakehouse dataset', status: 'done', detail: `${plural(sides.lakehouse.length, 'Lakehouse dataset')}.` }
        : { id: 'lakehouse', label: 'A Lakehouse dataset', status: 'todo', detail: 'None yet. Copy Lake to Lakehouse can create one and fill it.', to: '/copy', action: 'Copy Lake to Lakehouse' },
    );
  }

  if (input.enginesError) {
    items.push({ id: 'engines', label: 'Lakehouse engines', status: 'todo', detail: input.enginesError, to: '/settings', action: 'Check the search group' });
  } else if (!engines) {
    items.push({ id: 'engines', label: 'Lakehouse engines', status: 'loading', detail: 'Reading the engine list…' });
  } else {
    const ready = engines.filter((engine) => engine.status === 'ready').length;
    items.push(
      engines.length
        ? { id: 'engines', label: 'Lakehouse engines', status: 'done', detail: `${plural(engines.length, 'engine')}, ${ready} ready.` }
        : { id: 'engines', label: 'Lakehouse engines', status: 'todo', detail: 'No engines. Copy Lake to Lakehouse can create one.', to: '/copy', action: 'Create one while copying' },
    );
  }

  items.push(
    input.savedSearches === null
      ? { id: 'searches', label: 'Saved test searches (workbench)', status: 'loading', detail: 'Reading the library…' }
      : input.savedSearches
        ? { id: 'searches', label: 'Saved test searches (workbench)', status: 'done', detail: `${plural(input.savedSearches, 'saved search')}.`, to: '/searches', action: 'Manage' }
        : { id: 'searches', label: 'Saved test searches (workbench)', status: 'optional', detail: 'Only the workbench needs them. Lake vs Lakehouse takes a typed query.', to: '/searches', action: 'Add a search' },
  );

  items.push(
    input.runs === null
      ? { id: 'runs', label: 'First measurement', status: 'loading', detail: 'Reading the run log…' }
      : input.runs
        ? { id: 'runs', label: 'First measurement', status: 'done', detail: `${plural(input.runs, 'run')} recorded.`, to: '/sessions', action: 'See sessions' }
        : { id: 'runs', label: 'First measurement', status: 'todo', detail: 'Nothing measured yet. Lake vs Lakehouse is the quickest start.', to: '/lake-vs-lakehouse', action: 'Run a comparison' },
  );
  return items;
}

/** "3 of 5 ready": the required items done, ignoring optional ones. */
export function readiness(items: CheckItem[]): { done: number; total: number } {
  const required = items.filter((item) => item.status !== 'optional');
  return { done: required.filter((item) => item.status === 'done').length, total: required.length };
}

/** Where a session's results are best read. */
export function sessionLink(session: { id: string; notes: string }): string {
  return session.notes.startsWith(SESSION_NOTE)
    ? `/lake-vs-lakehouse?session=${encodeURIComponent(session.id)}`
    : `/sessions?session=${encodeURIComponent(session.id)}`;
}
