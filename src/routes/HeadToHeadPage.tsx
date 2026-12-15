/**
 * Lake vs Lakehouse: time a search over Cribl Lake and the same search over a
 * Lakehouse engine, head to head, on the same windows.
 *
 * Planning, run order and the statistics live in headToHead.ts; one run is
 * recorded by recordRun.ts exactly as the workbench records it. Runs go into
 * the shared run log under a session of their own, so Sessions, Compare tiers
 * and Analysis read them too.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  DEFAULT_CONFIG,
  EMPTY_RUN_LOG,
  loadConfig,
  loadRunLog,
  saveRunLog,
  type LabConfig,
  type RunLog,
  type RunRecord,
} from '../api/appSettings';
import { copyToClipboard } from '../api/exportResults';
import {
  copyBetween,
  datasetPairError,
  datasetsBySide,
  pairFromDatasets,
  searchesForSide,
  COPIED_WINDOW_ID,
  DEFAULT_REPETITIONS,
  MAX_REPETITIONS,
  SESSION_NOTE,
  findPairs,
  formatRatio,
  headToHeadSessions,
  lakehouseEngineOf,
  planSteps,
  planWarnings,
  resultsToCsv,
  resultsToMarkdown,
  summarizeRuns,
  validatePlan,
  type H2HPlan,
  type H2HWindow,
  type WindowResult,
} from '../api/headToHead';
import { formatRange, loadCopies, windowsOutsideCopy, type CopyJob, type EngineInfo } from '../api/lakeCopy';
import { listEngines } from '../api/lakehouseAdmin';
import { MIN_COMPARE_SAMPLES } from '../api/perfStats';
import { runTimedQuery } from '../api/perfRun';
import { recordTimedRun } from '../api/recordRun';
import { deriveDataset, isRunnable, loadLibrary, saveLibrary, SEARCH_PLACEHOLDER, type SavedSearch, type SearchLibrary } from '../api/searches';
import {
  endSession,
  makeSession,
  runsInSession,
  suggestSessionName,
  uniqueSessionName,
  upsertSession,
} from '../api/sessions';
import { formatSec } from '../api/stats';
import { FEDERATED, canonicalTier, labelTier } from '../api/tiers';
import { useDatasetCatalog } from '../api/useDatasetCatalog';
import { formatBounds, resolveWindows } from '../api/windows';
import StatusBanner from '../components/StatusBanner';
import s from './HeadToHeadPage.module.css';

const MANUAL = '__manual__';

function pairKey(lakeId: string, lakehouseId: string): string {
  return `${lakeId}|${lakehouseId}`;
}

function percent(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`;
}

function pValue(result: WindowResult): string {
  if (result.p === null) return 'n/a';
  return result.p < 0.001 ? '< 0.001' : result.p.toFixed(3);
}

export default function HeadToHeadPage() {
  const [params] = useSearchParams();
  const [config, setConfig] = useState<LabConfig>(DEFAULT_CONFIG);
  const searchGroup = config.searchGroup;
  const catalog = useDatasetCatalog(searchGroup);
  const [library, setLibrary] = useState<SearchLibrary | null>(null);
  const [engines, setEngines] = useState<EngineInfo[]>([]);
  const [copies, setCopies] = useState<CopyJob[]>([]);
  const [log, setLog] = useState<RunLog>(EMPTY_RUN_LOG);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [pick, setPick] = useState(() => {
    const lake = params.get('lake');
    const lakehouse = params.get('lakehouse');
    return lake && lakehouse ? pairKey(lake, lakehouse) : '';
  });
  const [manualLake, setManualLake] = useState('');
  const [manualLakehouse, setManualLakehouse] = useState('');
  // Start from two datasets: the operator picks one per side and types the query (never prefilled).
  const [pairLakeDs, setPairLakeDs] = useState('');
  const [pairLakehouseDs, setPairLakehouseDs] = useState('');
  const [pairQuery, setPairQuery] = useState('');
  const [pairSaving, setPairSaving] = useState(false);
  const [engineId, setEngineId] = useState('');
  const [windowIds, setWindowIds] = useState<string[]>([]);
  const [useCopied, setUseCopied] = useState(true);
  const [repetitions, setRepetitions] = useState(Math.max(MIN_COMPARE_SAMPLES, DEFAULT_REPETITIONS));
  const [sessionName, setSessionName] = useState('');
  // Fixed when the page opens, so the bounds shown do not move under the reader;
  // a run resolves its windows afresh when it starts.
  const [anchorMs] = useState(() => Date.now());

  const [confirming, setConfirming] = useState<H2HPlan | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [viewId, setViewId] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const logRef = useRef<RunLog>(EMPTY_RUN_LOG);

  useEffect(() => {
    void loadConfig().then(setConfig);
    void loadLibrary().then(setLibrary);
    void loadCopies().then(setCopies);
    void loadRunLog().then((stored) => {
      logRef.current = stored;
      setLog(stored);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listEngines(searchGroup, controller.signal)
      .then(setEngines)
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setError(`Engine inventory is unavailable: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      });
    return () => controller.abort();
  }, [searchGroup]);

  // Runs happen in this page. Leaving it stops them; completed runs are kept.
  useEffect(() => () => abortRef.current?.abort(), []);

  const pairs = useMemo(() => (library ? findPairs(library, catalog) : []), [library, catalog]);
  const runnable = useMemo(() => (library ? library.searches.filter(isRunnable) : []), [library]);
  const byId = useMemo(() => new Map(runnable.map((search) => [search.id, search])), [runnable]);
  const lakeChoices = useMemo(() => searchesForSide(runnable, catalog, 'lake'), [runnable, catalog]);
  const lakehouseChoices = useMemo(() => searchesForSide(runnable, catalog, 'lakehouse'), [runnable, catalog]);
  const sides = useMemo(() => datasetsBySide(catalog), [catalog]);
  const pairProblem = library
    ? datasetPairError(library, { lakeDataset: pairLakeDs, lakehouseDataset: pairLakehouseDs, query: pairQuery })
    : 'The search library is still loading.';

  async function savePairFromDatasets() {
    if (!library || pairProblem) return;
    const made = pairFromDatasets(library, { lakeDataset: pairLakeDs, lakehouseDataset: pairLakehouseDs, query: pairQuery }, Date.now());
    if (!made.ids) return;
    setPairSaving(true);
    try {
      await saveLibrary(made.library);
      setLibrary(made.library);
      setPick(pairKey(made.ids[0], made.ids[1]));
      setPairQuery('');
      setNotice(`Saved the pair ${pairLakeDs} ↔ ${pairLakehouseDs} to Test searches and chose it.`);
    } catch (cause) {
      setError(`Could not save the pair: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setPairSaving(false);
    }
  }

  // Default to the first pair once the library is in; a pair from the URL wins.
  const activePick = pick || (pairs[0] ? pairKey(pairs[0].lake.id, pairs[0].lakehouse.id) : MANUAL);
  const [lakeId, lakehouseId] =
    activePick === MANUAL ? [manualLake, manualLakehouse] : (activePick.split('|') as [string, string]);
  const lake: SavedSearch | null = byId.get(lakeId) ?? null;
  const lakehouse: SavedSearch | null = byId.get(lakehouseId) ?? null;

  const datasetEngine = lakehouse ? lakehouseEngineOf(lakehouse.text, catalog) : null;
  const activeEngineId = engineId || datasetEngine || engines.find((item) => item.status === 'ready')?.id || engines[0]?.id || '';
  const engine = engines.find((item) => item.id === activeEngineId) ?? null;
  const engineTier = engine?.tierSize ? canonicalTier(engine.tierSize) : '';

  // The copy that made this pair, if any: its range is the one window where both
  // sides are known to hold the same events.
  // A pair saved from two datasets has no copy of its own, so fall back to the
  // latest finished copy between the same two datasets.
  const copy = useMemo(
    () =>
      copies.find(
        (job) => job.pairedSearchIds?.[0] === lakeId && job.pairedSearchIds?.[1] === lakehouseId,
      ) ?? (lake && lakehouse ? copyBetween(copies, deriveDataset(lake.text), deriveDataset(lakehouse.text)) : null),
    [copies, lakeId, lakehouseId, lake, lakehouse],
  );

  const configWindows = config.windows;
  const shownWindows = useMemo(() => resolveWindows(configWindows, anchorMs), [configWindows, anchorMs]);
  const pickedIds = windowIds.length || copy ? windowIds : configWindows.slice(0, 1).map((window) => window.id);
  const outside = useMemo(
    () =>
      copy
        ? new Set(
            windowsOutsideCopy(
              shownWindows.filter((window) => pickedIds.includes(window.id)),
              copy.plan,
            ),
          )
        : new Set<string>(),
    [copy, shownWindows, pickedIds],
  );

  const buildPlan = useCallback((): H2HPlan => {
    const resolved = resolveWindows(
      configWindows.filter((window) => pickedIds.includes(window.id)),
      Date.now(),
    );
    const windows: H2HWindow[] = resolved.map((window) => ({
      id: window.id,
      label: window.label,
      earliestSec: window.earliestSec,
      latestSec: window.latestSec,
    }));
    if (copy && useCopied) {
      windows.unshift({
        id: COPIED_WINDOW_ID,
        label: 'Copied range',
        earliestSec: copy.plan.earliestSec,
        latestSec: copy.plan.latestSec,
      });
    }
    return { lake, lakehouse, windows, repetitions, engineTier };
  }, [configWindows, pickedIds, copy, useCopied, lake, lakehouse, repetitions, engineTier]);

  const draft = buildPlan();
  const problem = validatePlan(draft);
  const warnings = [
    ...planWarnings(draft, catalog),
    ...(datasetEngine && engine && datasetEngine !== engine.id
      ? [`${lakehouse?.name} reads a dataset stored on ${datasetEngine}, not ${engine.id}. Lakehouse searches run on their dataset's engine, so runs would be filed under the wrong size.`]
      : []),
    ...(outside.size
      ? [`${[...outside].join(', ')} ${outside.size === 1 ? 'reaches' : 'reach'} outside the copied range, so the Lakehouse side has only part of that data and the event counts will not match.`]
      : []),
  ];
  const totalRuns = planSteps(draft.windows, repetitions).length;

  /** Persist a change to the shared run log. Reads the ref so concurrent appends never drop a run. */
  const writeLog = useCallback((update: (current: RunLog) => RunLog) => {
    const next = update(logRef.current);
    logRef.current = next;
    setLog(next);
    void saveRunLog(next);
  }, []);

  const run = useCallback(
    async (plan: H2HPlan) => {
      setConfirming(null);
      if (!plan.lake || !plan.lakehouse) return;
      const sides = { lake: plan.lake, lakehouse: plan.lakehouse };
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setError('');
      setNotice('');
      // Start from what is stored, so runs another tab recorded are not overwritten.
      const fresh = await loadRunLog();
      logRef.current = fresh;
      setLog(fresh);

      const label = `${labelTier(plan.engineTier)} vs Lake`;
      const session = makeSession({
        name: uniqueSessionName(
          fresh.sessions,
          sessionName.trim() ||
            suggestSessionName({ tier: label, windowCount: plan.windows.length, searchCount: 2 }),
        ),
        tier: plan.engineTier,
        windowIds: plan.windows.map((window) => window.id),
        searchNames: [plan.lake.name, plan.lakehouse.name],
        repetitions: plan.repetitions,
        notes: `${SESSION_NOTE}: ${plan.lake.name} vs ${plan.lakehouse.name} on ${activeEngineId} (${labelTier(plan.engineTier)}), interleaved.`,
      });
      writeLog((current) => ({ ...current, sessions: upsertSession(current.sessions, session) }));
      setViewId(session.id);
      setSessionName('');

      const windows = new Map(plan.windows.map((window) => [window.id, window]));
      const steps = planSteps(plan.windows, plan.repetitions);
      try {
        for (const [index, step] of steps.entries()) {
          const window = windows.get(step.windowId)!;
          const search = sides[step.side];
          setProgress(
            `${session.name} · ${window.label} · ${step.side === 'lake' ? 'Lake' : 'Lakehouse'} · ${
              step.measured ? `run ${step.repetition} of ${plan.repetitions}` : 'warm-up'
            } (${index}/${steps.length} done)`,
          );
          const record: RunRecord = await recordTimedRun(
            {
              search,
              window,
              measured: step.measured,
              planned: step.side === 'lake' ? FEDERATED : plan.engineTier,
              engineTier: plan.engineTier,
              session,
              searchGroup,
              note: 'Lake vs Lakehouse',
            },
            runTimedQuery,
            controller.signal,
          );
          writeLog((current) => ({
            ...current,
            runs: [record, ...current.runs],
            queries: current.queries[record.queryHash]
              ? current.queries
              : { ...current.queries, [record.queryHash]: search.text.trim() },
          }));
        }
        writeLog((current) => ({ ...current, sessions: endSession(current.sessions, session.id, 'complete') }));
        setNotice(`“${session.name}” finished: ${steps.length} runs. The results are below.`);
      } catch (cause) {
        if (controller.signal.aborted) {
          writeLog((current) => ({ ...current, sessions: endSession(current.sessions, session.id, 'stopped') }));
          setNotice(`“${session.name}” stopped. Completed runs are kept, and the results below cover them.`);
        } else {
          writeLog((current) => ({ ...current, sessions: endSession(current.sessions, session.id, 'failed') }));
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        setProgress('');
        setRunning(false);
        abortRef.current = null;
      }
    },
    [activeEngineId, searchGroup, sessionName, writeLog],
  );

  const sessions = useMemo(() => headToHeadSessions(log.sessions), [log.sessions]);
  const viewed = sessions.find((session) => session.id === viewId) ?? sessions[0] ?? null;
  const labels = useMemo(
    () => Object.fromEntries(configWindows.map((window) => [window.id, window.label])),
    [configWindows],
  );
  const results = useMemo(
    () => (viewed ? summarizeRuns(runsInSession(log.runs, viewed.id), labels) : []),
    [viewed, log.runs, labels],
  );

  async function copyResults(format: 'markdown' | 'csv') {
    if (!viewed) return;
    const text =
      format === 'csv'
        ? resultsToCsv(results)
        : resultsToMarkdown(results, {
            Session: viewed.name,
            Searches: viewed.searchNames.join(' vs '),
            'Lakehouse size': labelTier(viewed.tier),
            Started: viewed.startedAt,
            'Timed runs per side per window': String(viewed.repetitions),
          });
    const ok = await copyToClipboard(text);
    if (ok) setNotice(`Copied the results as ${format === 'csv' ? 'CSV' : 'Markdown'}.`);
    else setError('The clipboard is unavailable here. Click the page and try again.');
  }

  return (
    <div className={s.page}>
      <h1>Lake vs Lakehouse</h1>
      <p className={s.intro}>
        Time a search over Cribl Lake and the same search over a Lakehouse engine, head to head. Each
        repetition runs both sides against the same absolute window, alternating which goes first, so
        neither side is measured at a quieter moment than the other. Put the same events on both sides
        first with <Link to="/copy">Copy Lake to Lakehouse</Link>, which also creates the pair of
        searches this page uses.
      </p>

      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {notice && <StatusBanner kind="info">{notice}</StatusBanner>}

      <section className={s.card}>
        <h2>What to compare</h2>
        <label htmlFor="pair">Searches</label>
        <select id="pair" value={activePick} disabled={running} onChange={(event) => setPick(event.target.value)}>
          {pairs.map((pair) => (
            <option key={pairKey(pair.lake.id, pair.lakehouse.id)} value={pairKey(pair.lake.id, pair.lakehouse.id)}>
              {pair.lake.name} ↔ {pair.lakehouse.name}
            </option>
          ))}
          <option value={MANUAL}>Choose two searches…</option>
        </select>
        {!pairs.length && library && (
          <small>
            No paired Lake and Lakehouse searches yet. Pair two on <Link to="/searches">Test searches</Link>, make
            a pair from a copy, or choose two below.
          </small>
        )}
        {activePick === MANUAL && (
          <div className={s.row}>
            <div>
              <label htmlFor="lakeSearch">Lake (federated) search</label>
              <select id="lakeSearch" value={manualLake} disabled={running} onChange={(event) => setManualLake(event.target.value)}>
                <option value="">{lakeChoices.length ? 'Choose…' : 'No Lake searches saved yet'}</option>
                {lakeChoices.map((search) => (
                  <option key={search.id} value={search.id}>
                    {search.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="lhSearch">Lakehouse search</label>
              <select
                id="lhSearch"
                value={manualLakehouse}
                disabled={running}
                onChange={(event) => setManualLakehouse(event.target.value)}
              >
                <option value="">{lakehouseChoices.length ? 'Choose…' : 'No Lakehouse searches saved yet'}</option>
                {lakehouseChoices.map((search) => (
                  <option key={search.id} value={search.id}>
                    {search.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        {activePick === MANUAL && (
          <div className={s.fromDatasets}>
            <h3>Or start from two datasets</h3>
            <small>
              Pick the dataset on each side and type the query to time. The app saves it as two paired searches in{' '}
              <Link to="/searches">Test searches</Link> and chooses them here.
            </small>
            <div className={s.row}>
              <div>
                <label htmlFor="pairLakeDs">Lake (federated) dataset</label>
                <select id="pairLakeDs" value={pairLakeDs} disabled={running || pairSaving} onChange={(event) => setPairLakeDs(event.target.value)}>
                  <option value="">{!catalog ? 'Loading datasets…' : sides.lake.length ? 'Choose…' : 'No federated datasets found'}</option>
                  {sides.lake.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="pairLakehouseDs">Lakehouse dataset</label>
                <select
                  id="pairLakehouseDs"
                  value={pairLakehouseDs}
                  disabled={running || pairSaving}
                  onChange={(event) => setPairLakehouseDs(event.target.value)}
                >
                  <option value="">{!catalog ? 'Loading datasets…' : sides.lakehouse.length ? 'Choose…' : 'No Lakehouse datasets found'}</option>
                  {sides.lakehouse.map((id) => (
                    <option key={id} value={id}>
                      {id}
                      {catalog?.get(id)?.engine ? ` · ${catalog.get(id)!.engine}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <label htmlFor="pairQuery">Query after the dataset (no time range: the windows below set it)</label>
            <textarea
              id="pairQuery"
              rows={3}
              value={pairQuery}
              disabled={running || pairSaving}
              placeholder={SEARCH_PLACEHOLDER.split('\n').slice(1).join('\n')}
              onChange={(event) => setPairQuery(event.target.value)}
            />
            {pairProblem && (pairLakeDs || pairLakehouseDs || pairQuery) && <p className={s.problem}>{pairProblem}</p>}
            <div className={s.actions}>
              <button type="button" className={s.primary} disabled={Boolean(pairProblem) || running || pairSaving} onClick={() => void savePairFromDatasets()}>
                {pairSaving ? 'Saving…' : 'Save as a pair and use it'}
              </button>
            </div>
          </div>
        )}
        {lake && lakehouse && (
          <div className={s.row}>
            <pre className={s.query}>{lake.text}</pre>
            <pre className={s.query}>{lakehouse.text}</pre>
          </div>
        )}

        <label htmlFor="engine">Lakehouse engine</label>
        <select id="engine" value={activeEngineId} disabled={running} onChange={(event) => setEngineId(event.target.value)}>
          {engines.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id} · {item.tierSize ? labelTier(canonicalTier(item.tierSize)) : 'size unknown'}
              {item.status && item.status !== 'ready' ? ` · ${item.status}` : ''}
              {item.id === datasetEngine ? ' · this dataset’s engine' : ''}
            </option>
          ))}
        </select>
        <small>
          Runs are filed under this engine&rsquo;s size. To compare several sizes, resize the engine on the{' '}
          <Link to="/">workbench</Link> (Nano to XXLarge) and run again; 3XLarge to 22XLarge are set by Cribl support.
        </small>
      </section>

      <section className={s.card}>
        <h2>Windows and repetitions</h2>
        {copy && (
          <label className={s.check}>
            <input type="checkbox" checked={useCopied} disabled={running} onChange={(event) => setUseCopied(event.target.checked)} />
            Copied range · {formatRange(copy.plan)}
            <span className={s.muted}> — where both sides hold the same events</span>
          </label>
        )}
        {shownWindows.map((window) => (
          <label key={window.id} className={s.check}>
            <input
              type="checkbox"
              checked={pickedIds.includes(window.id)}
              disabled={running}
              onChange={(event) =>
                setWindowIds(
                  event.target.checked ? [...pickedIds, window.id] : pickedIds.filter((id) => id !== window.id),
                )
              }
            />
            {window.id} · {window.label} <span className={s.muted}>{formatBounds(window)}</span>
            {outside.has(window.id) && <span className={s.warnText}> · outside the copied range</span>}
          </label>
        ))}
        <div className={s.row}>
          <div>
            <label htmlFor="reps">Timed runs per side, per window</label>
            <input
              id="reps"
              type="number"
              min={1}
              max={MAX_REPETITIONS}
              value={repetitions}
              disabled={running}
              onChange={(event) => setRepetitions(Number(event.target.value))}
            />
          </div>
          <div>
            <label htmlFor="session">Session name (optional)</label>
            <input id="session" value={sessionName} disabled={running} onChange={(event) => setSessionName(event.target.value)} />
          </div>
        </div>
        <small>
          Each side also gets one warm-up per window, not counted. {MIN_COMPARE_SAMPLES} or more timed runs per side
          gives a significance test.
        </small>

        {problem && <p className={s.problem}>{problem}</p>}
        {warnings.map((warning) => (
          <p key={warning} className={s.warning}>
            {warning}
          </p>
        ))}
        <div className={s.actions}>
          {running ? (
            <button className={s.stop} onClick={() => abortRef.current?.abort()}>
              Stop
            </button>
          ) : (
            <button className={s.primary} disabled={Boolean(problem)} onClick={() => setConfirming(buildPlan())}>
              Run {totalRuns} searches
            </button>
          )}
          {progress && <span className={s.muted}>{progress}</span>}
        </div>
      </section>

      <h2 className={s.listTitle}>Results</h2>
      {!sessions.length ? (
        <p className={s.empty}>No Lake vs Lakehouse runs yet.</p>
      ) : (
        <section className={s.card}>
          <div className={s.resultHead}>
            <select value={viewed?.id ?? ''} onChange={(event) => setViewId(event.target.value)}>
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.name} · {session.outcome}
                </option>
              ))}
            </select>
            <div className={s.actions}>
              <button onClick={() => void copyResults('markdown')} disabled={!results.length}>
                Copy as Markdown
              </button>
              <button onClick={() => void copyResults('csv')} disabled={!results.length}>
                Copy as CSV
              </button>
            </div>
          </div>
          {viewed && (
            <small>
              {viewed.searchNames.join(' vs ')} · Lakehouse on {labelTier(viewed.tier)} · {viewed.repetitions} timed runs per
              side per window. Times are start to finish on the server&rsquo;s clock.
            </small>
          )}
          {!results.length ? (
            <p className={s.empty}>No runs recorded in this session yet.</p>
          ) : (
            <table className={s.results}>
              <thead>
                <tr>
                  <th>Window</th>
                  <th>Lake median</th>
                  <th>Lakehouse median</th>
                  <th>Speedup</th>
                  <th>Shift</th>
                  <th title="Mann-Whitney U, two-sided">p</th>
                  <th title="Cliff's delta: positive when Lakehouse was faster">Effect</th>
                  <th>Events</th>
                  <th title="Federated searches are billed on CPU; Lakehouse on engine size">Lake CPU</th>
                </tr>
              </thead>
              <tbody>
                {results.map((result) => (
                  <tr key={result.windowId}>
                    <td>
                      <b>{result.label}</b>
                      <small>{result.verdict}</small>
                    </td>
                    <td>
                      {formatSec(result.lake.medianMs)}
                      <small>
                        n={result.lake.n}
                        {result.lake.failed ? ` · ${result.lake.failed} failed` : ''} · p90 {formatSec(result.lake.p90Ms)}
                      </small>
                    </td>
                    <td>
                      {formatSec(result.lakehouse.medianMs)}
                      <small>
                        n={result.lakehouse.n}
                        {result.lakehouse.failed ? ` · ${result.lakehouse.failed} failed` : ''} · p90{' '}
                        {formatSec(result.lakehouse.p90Ms)}
                      </small>
                    </td>
                    <td>
                      <b>{formatRatio(result.speedup)}</b>
                      <small>{result.speedup === null ? '' : result.speedup >= 1 ? 'Lakehouse faster' : 'Lake faster'}</small>
                    </td>
                    <td>{result.shiftMs === null ? '—' : `${result.shiftMs <= 0 ? '−' : '+'}${formatSec(Math.abs(result.shiftMs))}`}</td>
                    <td title={result.pReason}>{pValue(result)}</td>
                    <td>
                      {result.effect ?? '—'}
                      <small>{result.delta === null ? '' : `δ ${result.delta.toFixed(2)}`}</small>
                    </td>
                    <td className={result.countsMatch === false ? s.bad : ''}>
                      {result.lake.events?.toLocaleString() ?? '?'} / {result.lakehouse.events?.toLocaleString() ?? '?'}
                      <small>
                        {result.countsMatch === false
                          ? 'differ'
                          : result.countsMatch
                            ? 'match'
                            : !result.lake.countsStable || !result.lakehouse.countsStable
                              ? 'moved between runs'
                              : ''}
                      </small>
                    </td>
                    <td>
                      {formatSec(result.lake.billableCpuMs)}
                      <small>median per run · CV {percent(result.lake.cv)}</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <small>
            Speedup is the Lake median over the Lakehouse median. Shift is the Hodges-Lehmann estimate of how much
            faster (−) or slower (+) Lakehouse runs are. A difference is called only when p &lt; 0.05 and the effect is
            more than negligible. The runs are also on <Link to="/sessions">Sessions</Link>,{' '}
            <Link to="/compare">Compare tiers</Link> and <Link to="/analysis">Analysis</Link>.
          </small>
        </section>
      )}

      {confirming && confirming.lake && confirming.lakehouse && (
        <div className={s.modalScrim} role="presentation" onClick={() => setConfirming(null)}>
          <div
            className={s.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="h2h-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="h2h-title">Run the comparison?</h2>
            <ul>
              <li>
                {planSteps(confirming.windows, confirming.repetitions).length} searches:{' '}
                {confirming.windows.length} {confirming.windows.length === 1 ? 'window' : 'windows'} × 2 sides ×{' '}
                {confirming.repetitions} timed runs, plus one warm-up per side per window.
              </li>
              <li>
                <b>{confirming.lake.name}</b> runs on the federated executors and is billed on CPU, every run.
              </li>
              <li>
                <b>{confirming.lakehouse.name}</b> runs on {activeEngineId} ({labelTier(confirming.engineTier)}). Nothing is
                resized.
              </li>
              {confirming.windows.map((window) => (
                <li key={window.id}>
                  {window.label}: {formatRange(window)}
                </li>
              ))}
            </ul>
            <p>Leaving this page stops the run. Completed runs are kept.</p>
            <div className={s.modalActions}>
              <button onClick={() => setConfirming(null)}>Cancel</button>
              <button className={s.primary} onClick={() => void run(confirming)}>
                Run
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
