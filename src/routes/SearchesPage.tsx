/**
 * Manage the saved-search library: add, edit, duplicate, delete, and choose
 * which cases (up to MAX_SELECTED) the next run session measures.
 *
 * One editor field holds the complete search. Edits are held as a draft and
 * committed by an explicit Save: the workbench auto-saves its config because
 * losing a repetition count is harmless, but a test definition is what
 * measurements are attributed to — silently rewriting it as the operator types
 * would change what a customer-facing number means mid-keystroke.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_CONFIG, loadConfig, loadRunLog, type RunRecord } from '../api/appSettings';
import {
  PLACEMENT_HINT,
  PLACEMENT_LABEL,
  classifyDataset,
  classifySearch,
  datasetOptionLabel,
  datasetVersion,
  groupDatasets,
  searchVersion,
  type SearchPlacement,
} from '../api/federated';
import { useDatasetCatalog } from '../api/useDatasetCatalog';
import {
  MAX_SEARCHES,
  MAX_SELECTED,
  SEARCH_PLACEHOLDER,
  canSelectMore,
  isRunnable,
  deleteSearch,
  deriveDataset,
  duplicateSearch,
  isSelected,
  loadLibrary,
  makeSearch,
  saveLibrary,
  searchWarnings,
  selectOnly,
  setCounterpart,
  toggleSelected,
  uniqueName,
  upsertSearch,
  validateSearch,
  withDataset,
  type SavedSearch,
  type SearchLibrary,
} from '../api/searches';
import PageHeader from '../components/PageHeader';
import StatusBanner from '../components/StatusBanner';
import s from './SearchesPage.module.css';

type Draft = Pick<SavedSearch, 'id' | 'name' | 'text' | 'notes'>;

function toDraft(search: SavedSearch): Draft {
  const { id, name, text, notes } = search;
  return { id, name, text, notes };
}

/** List filter: every search, or only one kind. */
type KindFilter = 'all' | 'lakehouse' | 'federated';

/**
 * Whether a search belongs under a kind filter. Mixed searches read both kinds,
 * so they show under both; unclassified ones (drafts, wildcards, unknown
 * datasets) only under All, since neither filter can vouch for them.
 */
function matchesKind(placement: SearchPlacement, filter: KindFilter): boolean {
  if (filter === 'all') return true;
  return placement === filter || placement === 'mixed';
}

function countRuns(runs: RunRecord[], id: string): number {
  return runs.filter((run) => run.searchId === id && run.measured).length;
}

export default function SearchesPage() {
  const [library, setLibrary] = useState<SearchLibrary | null>(null);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [editingId, setEditingId] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pendingDelete, setPendingDelete] = useState<SavedSearch | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  /** Under Federated only: narrow to the v1 or v2 federated search engine. */
  const [versionFilter, setVersionFilter] = useState<'any' | 'v1' | 'v2'>('any');
  const [searchGroup, setSearchGroup] = useState(DEFAULT_CONFIG.searchGroup);
  const catalog = useDatasetCatalog(searchGroup);

  useEffect(() => {
    void loadConfig().then((config) => setSearchGroup(config.searchGroup));
  }, []);

  /** Where each saved search runs, from the dataset its text names. */
  const placements = useMemo(() => {
    const map = new Map<string, SearchPlacement>();
    for (const entry of library?.searches ?? []) map.set(entry.id, classifySearch(entry.text, catalog));
    return map;
  }, [library, catalog]);

  /** Federated engine version per search; mixed counts under both. */
  const versions = useMemo(() => {
    const map = new Map<string, ReturnType<typeof searchVersion>>();
    for (const entry of library?.searches ?? []) map.set(entry.id, searchVersion(entry.text, catalog));
    return map;
  }, [library, catalog]);

  /** The list filter: kind first, then — under Federated — engine version. */
  const listed = useCallback(
    (entry: SavedSearch) => {
      if (!matchesKind(placements.get(entry.id) ?? 'unknown', kindFilter)) return false;
      if (kindFilter !== 'federated' || versionFilter === 'any') return true;
      const version = versions.get(entry.id);
      return version === versionFilter || version === 'mixed';
    },
    [placements, versions, kindFilter, versionFilter],
  );

  /**
   * The open search stays listed whatever the filter — but only while it has no
   * dataset to classify by. That is the case it exists for: a draft just added
   * under a filter must not vanish before it names a dataset. A search that does
   * name one follows the filter like any other.
   */
  const keptOpen = useCallback(
    (entry: SavedSearch) => entry.id === editingId && (placements.get(entry.id) ?? 'unknown') === 'unknown',
    [editingId, placements],
  );

  const versionCounts = useMemo(() => {
    const federated = (library?.searches ?? []).filter((entry) =>
      matchesKind(placements.get(entry.id) ?? 'unknown', 'federated'),
    );
    const count = (v: 'v1' | 'v2') =>
      federated.filter((entry) => versions.get(entry.id) === v || versions.get(entry.id) === 'mixed').length;
    return { any: federated.length, v1: count('v1'), v2: count('v2') };
  }, [library, placements, versions]);

  const kindCounts = useMemo(() => {
    const all = library?.searches ?? [];
    const count = (filter: KindFilter) =>
      all.filter((entry) => matchesKind(placements.get(entry.id) ?? 'unknown', filter)).length;
    return { all: all.length, lakehouse: count('lakehouse'), federated: count('federated') };
  }, [library, placements]);

  /**
   * The picker follows the filter: filtering to Federated is the moment someone
   * is writing a federated search, so only federated datasets are offered.
   */
  const datasetGroups = useMemo(() => {
    const groups = groupDatasets(catalog, kindFilter === 'all' ? undefined : kindFilter);
    if (kindFilter !== 'federated' || versionFilter === 'any') return groups;
    return groups
      .map((group) => ({ ...group, ids: group.ids.filter((id) => datasetVersion(catalog, id) === versionFilter) }))
      .filter((group) => group.ids.length > 0);
  }, [catalog, kindFilter, versionFilter]);

  useEffect(() => {
    void loadLibrary().then((loaded) => {
      setLibrary(loaded);
      // The library ships empty, so there may be nothing to open. Leaving the
      // editor closed is the correct first screen — see the empty state below.
      const first = loaded.searches.find((entry) => entry.id === loaded.selectedIds[0]) ?? loaded.searches[0];
      if (!first) return;
      setEditingId(first.id);
      setDraft(toDraft(first));
    });
    // Run counts are read-only context: they tell the operator what a delete
    // would leave behind in the history.
    void loadRunLog().then((log) => setRuns(log.runs));
  }, []);

  const editing = useMemo(
    () => library?.searches.find((entry) => entry.id === editingId) ?? null,
    [library, editingId],
  );

  const dirty = useMemo(() => {
    if (!editing || !draft) return false;
    return draft.name !== editing.name || draft.text !== editing.text || draft.notes !== editing.notes;
  }, [editing, draft]);

  /** Persist and adopt in one step so the UI can never show an unsaved library. */
  const commit = useCallback(async (next: SearchLibrary, note: string) => {
    setLibrary(next);
    setError('');
    try {
      await saveLibrary(next);
      setMessage(note);
      window.setTimeout(() => setMessage(''), 2500);
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : String(cause)} — the change is applied in this tab only.`,
      );
    }
  }, []);

  const openForEdit = useCallback(
    (id: string) => {
      const target = library?.searches.find((entry) => entry.id === id);
      if (!target) return;
      setEditingId(id);
      setDraft(toDraft(target));
      setError('');
    },
    [library],
  );

  const save = useCallback(() => {
    if (!library || !draft) return;
    const reason = validateSearch(library, draft);
    if (reason) {
      setError(reason);
      return;
    }
    const base = library.searches.find((entry) => entry.id === draft.id);
    const merged: SavedSearch = { ...(base ?? makeSearch()), ...draft, name: draft.name.trim() };
    const next = upsertSearch(library, merged);
    setDraft(toDraft(merged));
    void commit(next, `Saved “${merged.name}”.`);
  }, [library, draft, commit]);

  const add = useCallback(() => {
    if (!library) return;
    const created = makeSearch({ name: uniqueName(library, 'New search') });
    setEditingId(created.id);
    setDraft(toDraft(created));
    void commit(upsertSearch(library, created), `Added “${created.name}”. Edit it and save.`);
  }, [library, commit]);

  const duplicate = useCallback(() => {
    if (!library || !editing) return;
    const { library: next, created } = duplicateSearch(library, editing.id);
    if (!created) {
      setError(`The library holds at most ${MAX_SEARCHES} searches.`);
      return;
    }
    setEditingId(created.id);
    setDraft(toDraft(created));
    void commit(next, `Duplicated as “${created.name}”.`);
  }, [library, editing, commit]);

  const confirmDelete = useCallback(() => {
    if (!library || !pendingDelete) return;
    const next = deleteSearch(library, pendingDelete.id);
    setPendingDelete(null);
    // Deleting the last search is allowed, so there may be nothing left to edit.
    const nowEditing = next.searches.find((entry) => entry.id === editingId) ?? next.searches[0] ?? null;
    setEditingId(nowEditing?.id ?? '');
    setDraft(nowEditing ? toDraft(nowEditing) : null);
    void commit(next, `Deleted “${pendingDelete.name}”. Its recorded runs are unchanged.`);
  }, [library, pendingDelete, editingId, commit]);

  const toggle = useCallback(
    (id: string) => {
      if (!library) return;
      const next = toggleSelected(library, id);
      if (next === library) {
        // Two different refusals, and telling them apart is the whole value of the
        // message: one is a cap to clear, the other is a search with nothing in it.
        const target = library.searches.find((entry) => entry.id === id);
        setError(
          target && !isRunnable(target)
            ? `“${target.name}” has no search text yet, so there is nothing to measure. Write it and save first.`
            : `A run session measures at most ${MAX_SELECTED} searches. Clear one first.`,
        );
        return;
      }
      setError('');
      void commit(next, 'Run selection updated.');
    },
    [library, commit],
  );

  if (!library) {
    return (
      <div className={s.page}>
        <PageHeader title="Test searches" eyebrow="Setup" help="start">
          Loading the library…
        </PageHeader>
      </div>
    );
  }

  const advisories = draft ? searchWarnings(draft.text) : [];
  const dataset = draft ? deriveDataset(draft.text) : '';
  const editingRuns = editing ? countRuns(runs, editing.id) : 0;
  const selectedCount = library.selectedIds.length;

  return (
    <div className={s.page}>
      <PageHeader
        title="Test searches"
        eyebrow="Setup"
        help="start"
        actions={
          <Link className={s.back} to="/workbench">
            Back to the workbench
          </Link>
        }
      >
        Each saved search is one test case: the whole KQL, <code>dataset=</code> included, with no time
        bounds — the workbench supplies those per window. Tick up to {MAX_SELECTED} to run. Editing or
        deleting a search never changes runs already recorded.
      </PageHeader>

      {message && <StatusBanner kind="info">{message}</StatusBanner>}
      {error && <StatusBanner kind="error">{error}</StatusBanner>}

      <div className={s.layout}>
        <aside className={s.list}>
          <div className={s.listHeader}>
            <span>
              {selectedCount} of {MAX_SELECTED} selected to run
            </span>
            <button onClick={add} disabled={library.searches.length >= MAX_SEARCHES}>
              + Add
            </button>
          </div>

          {!library.searches.length && (
            <p className={s.listEmpty}>
              Nothing saved yet. <b>+ Add</b> creates an empty case for you to write.
            </p>
          )}

          {/* Kind filter. The open search always stays listed, so a draft just
              added under a filter does not vanish before it names a dataset. */}
          {library.searches.length > 0 && (
            <div className={s.kindFilter} role="radiogroup" aria-label="Show searches">
              {(
                [
                  ['all', 'All'],
                  ['lakehouse', 'Lakehouse'],
                  ['federated', 'Federated'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  role="radio"
                  aria-checked={kindFilter === value}
                  className={kindFilter === value ? s.kindActive : ''}
                  onClick={() => setKindFilter(value)}
                >
                  {label} <span className={s.kindCount}>{kindCounts[value]}</span>
                </button>
              ))}
            </div>
          )}

          {/* Federated runs on two search engines; v2 is the newer one. Narrows the
              list and the Dataset picker together. */}
          {kindFilter === 'federated' && (
            <div className={`${s.kindFilter} ${s.versionFilter}`} role="radiogroup" aria-label="Federated engine version">
              {(
                [
                  ['any', 'Any version'],
                  ['v1', 'v1'],
                  ['v2', 'v2'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  role="radio"
                  aria-checked={versionFilter === value}
                  className={versionFilter === value ? s.kindActive : ''}
                  onClick={() => setVersionFilter(value)}
                >
                  {label} <span className={s.kindCount}>{versionCounts[value]}</span>
                </button>
              ))}
            </div>
          )}

          {library.searches.length > 0 &&
            kindFilter !== 'all' &&
            !library.searches.some(
              (entry) => keptOpen(entry) || listed(entry),
            ) && (
              <p className={s.listEmpty}>
                No {kindFilter === 'lakehouse' ? 'Lakehouse' : versionFilter === 'any' ? 'federated' : `federated ${versionFilter}`} searches yet. <b>+ Add</b> one and
                pick a dataset for it.
              </p>
            )}

          {library.searches
            .filter(
              (entry) => keptOpen(entry) || listed(entry),
            )
            .map((entry) => {
            const chosen = isSelected(library, entry.id);
            const runnable = isRunnable(entry);
            const placement = placements.get(entry.id) ?? 'unknown';
            return (
              <div
                key={entry.id}
                className={`${s.listItem} ${entry.id === editingId ? s.listItemEditing : ''}`}
              >
                <label className={s.pick}>
                  <input
                    type="checkbox"
                    checked={chosen}
                    onChange={() => toggle(entry.id)}
                    disabled={!chosen && (!runnable || !canSelectMore(library))}
                    aria-label={`Include ${entry.name} in the next run session`}
                  />
                </label>
                <button className={s.listBody} onClick={() => openForEdit(entry.id)}>
                  <span className={s.listName}>
                    {entry.name}
                    {runnable && (
                      <span
                        className={`${s.kindTag} ${placement === 'federated' ? s.kindTagFederated : placement === 'lakehouse' ? s.kindTagLakehouse : ''}`}
                        title={PLACEMENT_HINT[placement]}
                      >
                        {PLACEMENT_LABEL[placement]}
                        {placement === 'federated' && versions.get(entry.id) && ` · ${versions.get(entry.id)}`}
                      </span>
                    )}
                  </span>
                  <span className={s.listMeta}>
                    {runnable
                      ? `${deriveDataset(entry.text) || 'no dataset term'} · ${countRuns(runs, entry.id)} measured runs`
                      : 'empty draft — not runnable'}
                    {entry.counterpartId &&
                      ` · paired with ${library.searches.find((other) => other.id === entry.counterpartId)?.name ?? '?'}`}
                  </span>
                </button>
              </div>
            );
          })}

          <p className={s.listNote}>
            The checkbox picks what the next run session measures — up to {MAX_SELECTED} cases per
            session, run in this order for each window. Clicking a name opens it for editing.
          </p>
        </aside>

        {!draft && (
          <section className={s.editor}>
            <div className={s.firstRun}>
              <h2>No test searches yet</h2>
              <p>
                This app ships with none on purpose. A benchmark has to measure <b>your</b> searches
                against <b>your</b> data — a sample query that arrived in the box is the one most
                likely to get run by accident and reported as a result.
              </p>
              <p className={s.muted}>
                A test case is the complete KQL with its <code>dataset=</code> term and{' '}
                <b>no time bounds</b>: the lab appends earliest/latest per window, which is the
                variable the whole comparison varies.
              </p>
              <button className={s.save} onClick={add}>
                Add your first search
              </button>
            </div>
          </section>
        )}

        {draft && (
        <section className={s.editor}>
          <div className={s.editorHeader}>
            <div>
              <h2>{editing?.name ?? 'Search'}</h2>
              <span className={s.muted}>
                {editing && isSelected(library, editing.id)
                  ? 'Selected for the next run session.'
                  : 'Not selected — it will not run.'}
                {dirty && <b className={s.dirty}> Unsaved edits</b>}
              </span>
            </div>
            <div className={s.editorActions}>
              {editing && !isSelected(library, editing.id) && (
                <button onClick={() => void commit(selectOnly(library, editing.id), `Running “${editing.name}” only.`)}>
                  Run only this
                </button>
              )}
              <button onClick={duplicate}>Duplicate</button>
              <button
                className={s.danger}
                onClick={() => editing && setPendingDelete(editing)}
              >
                Delete
              </button>
            </div>
          </div>

          <label htmlFor="name">Name</label>
          <input
            id="name"
            className={s.field}
            value={draft.name}
            maxLength={80}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          <span className={s.hint}>
            The label in the run log, the comparison view and every export, so it has to be distinct.
          </span>

          {/* Pick the dataset instead of typing it. Grouped by where the data
              lives, and narrowed to one kind when the list is filtered. Edits
              the draft like typing would — nothing is saved until Save. */}
          {datasetGroups.length > 0 && (
            <>
              <label htmlFor="dataset">Dataset</label>
              <select
                id="dataset"
                className={s.field}
                value={datasetGroups.some((group) => group.ids.includes(dataset)) ? dataset : ''}
                onChange={(event) =>
                  event.target.value &&
                  setDraft({ ...draft, text: withDataset(draft.text, event.target.value) })
                }
              >
                <option value="">
                  {!dataset
                    ? 'Choose a dataset…'
                    : catalog?.has(dataset)
                      ? `${dataset} (${classifyDataset(catalog, dataset) === 'lakehouse' ? 'Lakehouse' : 'federated'}) — not in this filter`
                      : `${dataset} (not a single catalog dataset)`}
                </option>
                {datasetGroups.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.ids.map((id) => (
                      <option key={id} value={id}>
                        {datasetOptionLabel(catalog, id)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <span className={s.hint}>
                {kindFilter === 'all'
                  ? 'Lakehouse datasets are timed on engine sizes; federated datasets on the federated executors, on the v1 or v2 search engine shown beside each. Sets the dataset= term below.'
                  : `Showing ${kindFilter === 'lakehouse' ? 'Lakehouse' : 'federated'} datasets only, to match the list filter. Sets the dataset= term below.`}
              </span>
            </>
          )}

          <label htmlFor="text">Complete search</label>
          <textarea
            id="text"
            className={`${s.field} ${s.code}`}
            rows={12}
            spellCheck={false}
            value={draft.text}
            placeholder={SEARCH_PLACEHOLDER}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
          />
          <span className={s.hint}>
            Exactly what the engine receives, apart from the per-window bounds appended at run start.
            Dataset read from the text: <b>{dataset || '—'}</b>.
          </span>

          {advisories.map((note) => (
            <div className={s.advice} key={note}>
              <span className={s.adviceIcon} aria-hidden="true">
                !
              </span>
              <span>
                <b>Check this: </b>
                {note}
              </span>
            </div>
          ))}

          <label htmlFor="notes">Notes</label>
          <textarea
            id="notes"
            className={s.field}
            rows={2}
            value={draft.notes}
            onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
          />
          <span className={s.hint}>
            What this case is meant to exercise. Kept with the search, never measured.
          </span>

          {editing && (
            <>
              <label htmlFor="counterpart">Counterpart</label>
              <select
                id="counterpart"
                className={s.field}
                value={editing.counterpartId ?? ''}
                onChange={(event) => {
                  const otherId = event.target.value;
                  const other = library.searches.find((entry) => entry.id === otherId);
                  void commit(
                    setCounterpart(library, editing.id, otherId),
                    other
                      ? `Paired “${editing.name}” with “${other.name}”.`
                      : `“${editing.name}” is no longer paired.`,
                  );
                }}
              >
                <option value="">None</option>
                {library.searches
                  .filter((entry) => entry.id !== editing.id)
                  .map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                      {entry.counterpartId && entry.counterpartId !== editing.id
                        ? ' (re-pairs it)'
                        : ''}
                    </option>
                  ))}
              </select>
              <span className={s.hint}>
                The same question asked of the other copy of the data, for example this Lakehouse
                search and the federated search over the S3 bucket it was archived from. Analysis and
                Compare then read the two as one case across engine sizes and Federated. Saved
                straight away, and applies to runs already recorded.
              </span>
            </>
          )}

          {editingRuns > 0 && dirty && (
            <p className={s.note}>
              This case already has {editingRuns} measured runs. Saving a changed search does not
              invalidate them, but the comparison page will flag the mix — duplicate instead if you
              want both measured side by side.
            </p>
          )}

          <div className={s.saveRow}>
            <button className={s.save} onClick={save} disabled={!dirty}>
              {dirty ? 'Save changes' : 'Saved'}
            </button>
            <button onClick={() => editing && setDraft(toDraft(editing))} disabled={!dirty}>
              Revert
            </button>
          </div>
        </section>
        )}
      </div>

      {/*
        In-app dialog rather than window.confirm: a sandboxed iframe can suppress
        native modals, and a suppressed confirm() returns false, which would make
        Delete look like a dead button.
      */}
      {pendingDelete && (
        <div className={s.modalScrim} role="presentation" onClick={() => setPendingDelete(null)}>
          <div
            className={s.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="delete-title">Delete “{pendingDelete.name}”?</h2>
            <p>
              The saved definition is removed from the library. The{' '}
              <b>{countRuns(runs, pendingDelete.id)} measured runs</b> already recorded against it stay
              in the run log with their query text intact, but nothing will point back to a named case
              — so re-running this test later means writing it again.
            </p>
            <div className={s.modalActions}>
              <button onClick={() => setPendingDelete(null)}>Cancel</button>
              <button className={s.danger} onClick={confirmDelete}>
                Delete search
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
