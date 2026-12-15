/**
 * Lake vs Lakehouse: the same query on a Cribl Lake (federated) dataset and on
 * a Lakehouse dataset, timed head to head over one time range.
 *
 * The operator names the session, picks the range and the two datasets, and
 * types the query once. The Lakehouse engine is the one the dataset is stored
 * on, and the run count is fixed (`RUNS_PER_SIDE`), so there is nothing else to
 * choose. Run order and statistics live in headToHead.ts; one run is recorded
 * by recordRun.ts exactly as the workbench records it, into the shared run log
 * under a session of its own.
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
  ALPHA,
  COPIED_WINDOW_ID,
  CUSTOM_WINDOW_ID,
  RANGE_PRESETS,
  RUNS_PER_SIDE,
  QUERY_TEMPLATES,
  SESSION_NOTE,
  copyBetween,
  datasetsBySide,
  defaultSessionName,
  formatRatio,
  headToHeadSessions,
  plainVerdict,
  planSteps,
  resolveRange,
  resultsToCsv,
  resultsToMarkdown,
  runInputError,
  sideSearch,
  summarizeRuns,
  validatePlan,
  type H2HPlan,
  type RangeChoice,
  type WindowResult,
} from '../api/headToHead';
import { datasetOptionLabel } from '../api/federated';
import { formatRange, loadCopies, type CopyJob, type EngineInfo } from '../api/lakeCopy';
import { listEngines } from '../api/lakehouseAdmin';
import { runTimedQuery } from '../api/perfRun';
import { recordTimedRun } from '../api/recordRun';
import { endSession, makeSession, runsInSession, uniqueSessionName, upsertSession } from '../api/sessions';
import { formatSec } from '../api/stats';
import { FEDERATED, canonicalTier, labelTier } from '../api/tiers';
import { useDatasetCatalog } from '../api/useDatasetCatalog';
import HelpTip from '../components/HelpTip';
import PageHeader from '../components/PageHeader';
import StatusBanner from '../components/StatusBanner';
import StripChart from '../components/StripChart';
import s from './HeadToHeadPage.module.css';

const HOUR_MS = 3_600_000;

/** `YYYY-MM-DDTHH:mm` in UTC, for a datetime-local input the page reads as UTC. */
function toInput(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

function fromInput(value: string): number {
  const ms = Date.parse(`${value}:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
}

function percent(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`;
}

function pValue(result: WindowResult): string {
  if (result.p === null) return 'n/a';
  return result.p < 0.001 ? '< 0.001' : result.p.toFixed(3);
}

interface PendingRun {
  plan: H2HPlan;
  engineId: string;
  sessionName: string;
}

export default function HeadToHeadPage() {
  const [params] = useSearchParams();
  const [config, setConfig] = useState<LabConfig>(DEFAULT_CONFIG);
  const searchGroup = config.searchGroup;
  const catalog = useDatasetCatalog(searchGroup);
  const [engines, setEngines] = useState<EngineInfo[]>([]);
  const [copies, setCopies] = useState<CopyJob[]>([]);
  const [log, setLog] = useState<RunLog>(EMPTY_RUN_LOG);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [sessionName, setSessionName] = useState(() => defaultSessionName());
  // '' until the operator picks: then the copied range when there is one, else the last hour.
  const [rangeId, setRangeId] = useState(() => (params.get('range') === 'copy' ? COPIED_WINDOW_ID : ''));
  const [customStart, setCustomStart] = useState(() => toInput(Math.floor(Date.now() / HOUR_MS) * HOUR_MS - HOUR_MS));
  const [customEnd, setCustomEnd] = useState(() => toInput(Math.floor(Date.now() / HOUR_MS) * HOUR_MS));
  const [lakeDataset, setLakeDataset] = useState(() => params.get('lake') ?? '');
  const [lakehouseDataset, setLakehouseDataset] = useState(() => params.get('lakehouse') ?? '');
  const [query, setQuery] = useState(() => params.get('query') ?? '');
  // Fixed when the page opens, so the bounds shown do not move under the reader;
  // a run resolves its range again when it is confirmed.
  const [anchorMs] = useState(() => Date.now());

  const [confirming, setConfirming] = useState<PendingRun | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [viewId, setViewId] = useState(() => params.get('session') ?? '');
  const abortRef = useRef<AbortController | null>(null);
  const logRef = useRef<RunLog>(EMPTY_RUN_LOG);

  useEffect(() => {
    void loadConfig().then(setConfig);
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

  const sides = useMemo(() => datasetsBySide(catalog), [catalog]);
  const copy = useMemo(() => copyBetween(copies, lakeDataset, lakehouseDataset), [copies, lakeDataset, lakehouseDataset]);
  const activeRange = rangeId === COPIED_WINDOW_ID && !copy ? 'L1H' : rangeId || (copy ? COPIED_WINDOW_ID : 'L1H');

  const choice = useCallback((): RangeChoice => {
    if (activeRange === COPIED_WINDOW_ID && copy) {
      return { kind: 'copy', earliestSec: copy.plan.earliestSec, latestSec: copy.plan.latestSec };
    }
    if (activeRange === CUSTOM_WINDOW_ID) {
      return { kind: 'custom', earliestSec: fromInput(customStart), latestSec: fromInput(customEnd) };
    }
    return { kind: 'preset', id: activeRange };
  }, [activeRange, copy, customStart, customEnd]);
  const shownRange = resolveRange(choice(), anchorMs);

  // The engine is the one the Lakehouse dataset is stored on: that is where its searches run.
  const engineId = lakehouseDataset ? (catalog?.get(lakehouseDataset)?.engine ?? '') : '';
  const engine = engines.find((item) => item.id === engineId) ?? null;
  const engineTier = engine?.tierSize ? canonicalTier(engine.tierSize) : '';

  const input = { lakeDataset, lakehouseDataset, query };
  const problem =
    runInputError(input) ??
    (!shownRange ? 'The time range ends before it starts.' : undefined) ??
    (!engineId
      ? `Can't tell which engine ${lakehouseDataset} is stored on.`
      : !engineTier
        ? `Engine ${engineId} is not in the engine list, so its size is unknown.`
        : undefined);

  function buildPlan(nowMs: number): H2HPlan {
    const window = resolveRange(choice(), nowMs);
    return {
      lake: sideSearch('lake', lakeDataset, query),
      lakehouse: sideSearch('lakehouse', lakehouseDataset, query),
      windows: window ? [window] : [],
      repetitions: RUNS_PER_SIDE,
      engineTier,
    };
  }

  /** Persist a change to the shared run log. Reads the ref so concurrent appends never drop a run. */
  const writeLog = useCallback((update: (current: RunLog) => RunLog) => {
    const next = update(logRef.current);
    logRef.current = next;
    setLog(next);
    void saveRunLog(next);
  }, []);

  const run = useCallback(
    async ({ plan, engineId: runEngine, sessionName: wanted }: PendingRun) => {
      setConfirming(null);
      if (!plan.lake || !plan.lakehouse) return;
      const sidesToRun = { lake: plan.lake, lakehouse: plan.lakehouse };
      const controller = new AbortController();
      abortRef.current = controller;
      setRunning(true);
      setError('');
      setNotice('');
      // Start from what is stored, so runs another tab recorded are not overwritten.
      const fresh = await loadRunLog();
      logRef.current = fresh;
      setLog(fresh);

      const session = makeSession({
        name: uniqueSessionName(fresh.sessions, wanted.trim() || defaultSessionName()),
        tier: plan.engineTier,
        windowIds: plan.windows.map((window) => window.id),
        searchNames: [plan.lake.name, plan.lakehouse.name],
        repetitions: plan.repetitions,
        notes: `${SESSION_NOTE}: ${plan.lake.name} vs ${plan.lakehouse.name} on ${runEngine} (${labelTier(plan.engineTier)}), interleaved.`,
      });
      writeLog((current) => ({ ...current, sessions: upsertSession(current.sessions, session) }));
      setViewId(session.id);

      const window = plan.windows[0];
      const steps = planSteps(plan.windows, plan.repetitions);
      try {
        for (const [index, step] of steps.entries()) {
          const search = sidesToRun[step.side];
          setProgress({
            done: index,
            total: steps.length,
            label: `${step.side === 'lake' ? 'Lake' : 'Lakehouse'} · ${
              step.measured ? `run ${step.repetition} of ${plan.repetitions}` : 'warm-up'
            }`,
          });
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
        // A fresh default for the next run, so it is not renamed to "… 2".
        setSessionName(defaultSessionName());
        setProgress(null);
        setRunning(false);
        abortRef.current = null;
      }
    },
    [searchGroup, writeLog],
  );

  const sessions = useMemo(() => headToHeadSessions(log.sessions), [log.sessions]);
  const viewed = sessions.find((session) => session.id === viewId) ?? sessions[0] ?? null;
  const labels = useMemo(
    () => ({
      ...Object.fromEntries(config.windows.map((window) => [window.id, window.label])),
      ...Object.fromEntries(RANGE_PRESETS.map((preset) => [preset.id, preset.label])),
      [CUSTOM_WINDOW_ID]: 'Custom range',
    }),
    [config.windows],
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
            'Timed runs per side': String(viewed.repetitions),
          });
    const ok = await copyToClipboard(text);
    if (ok) setNotice(`Copied the results as ${format === 'csv' ? 'CSV' : 'Markdown'}.`);
    else setError('The clipboard is unavailable here. Click the page and try again.');
  }

  const totalRuns = planSteps([{ id: 'x' }], RUNS_PER_SIDE).length;

  return (
    <div className={s.page}>
      <PageHeader title="Lake vs Lakehouse" eyebrow="Measure · step 2 of 2" help="h2h">
        Time one query on a Cribl Lake dataset and on a Lakehouse dataset, head to head. Runs alternate
        sides over the same time range, so neither side gets a quieter moment. No same data in both yet?{' '}
        <Link to="/copy">Copy Lake to Lakehouse</Link> first.
      </PageHeader>

      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {notice && <StatusBanner kind="info">{notice}</StatusBanner>}

      <section className={s.card} data-tour="h2h-form">
        <h2 className={s.step}>
          <span className={s.stepNo}>1</span> Name the session
        </h2>
        <label htmlFor="session">Session name</label>
        <input id="session" value={sessionName} disabled={running} onChange={(event) => setSessionName(event.target.value)} />
        <small>Shown on Sessions, Analysis and every export. Rename it later if the result earns a better name.</small>

        <h2 className={s.step}>
          <span className={s.stepNo}>2</span> Choose the time range
          <HelpTip label="About the time range">
            Both sides search exactly the same absolute range. Use <b>Copied range</b> after a copy — it is the one
            range where both datasets are known to hold the same events. Presets end at the last complete hour so
            data still arriving does not skew the count.
          </HelpTip>
        </h2>
        <label htmlFor="range">Time range</label>
        <select id="range" value={activeRange} disabled={running} onChange={(event) => setRangeId(event.target.value)}>
          {copy && <option value={COPIED_WINDOW_ID}>Copied range (recommended)</option>}
          {RANGE_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
          <option value={CUSTOM_WINDOW_ID}>Custom…</option>
        </select>
        {activeRange === CUSTOM_WINDOW_ID && (
          <div className={s.row}>
            <div>
              <label htmlFor="start">From (UTC)</label>
              <input id="start" type="datetime-local" value={customStart} disabled={running} onChange={(event) => setCustomStart(event.target.value)} />
            </div>
            <div>
              <label htmlFor="end">To (UTC)</label>
              <input id="end" type="datetime-local" value={customEnd} disabled={running} onChange={(event) => setCustomEnd(event.target.value)} />
            </div>
          </div>
        )}
        <small>
          {shownRange ? formatRange(shownRange) : 'Choose a range that ends after it starts.'}
          {activeRange === COPIED_WINDOW_ID
            ? ' — the range copied from Lake, where both sides hold the same events.'
            : activeRange !== CUSTOM_WINDOW_ID
              ? ' — ends at the last complete hour, resolved again when you run.'
              : ''}
        </small>

        <h2 className={s.step}>
          <span className={s.stepNo}>3</span> Pick the two datasets
          <HelpTip label="About the datasets">
            The Lake side is any federated dataset — Cribl Lake, S3, Azure Blob, GCS. The Lakehouse side runs on the
            engine its dataset is stored on; this page never resizes it. To compare sizes, use the Workbench.
          </HelpTip>
        </h2>
        <div className={s.row}>
          <div>
            <label htmlFor="lakeDs">Lake (federated) dataset</label>
            <select id="lakeDs" value={lakeDataset} disabled={running} onChange={(event) => setLakeDataset(event.target.value)}>
              <option value="">{!catalog ? 'Loading datasets…' : sides.lake.length ? 'Choose…' : 'No federated datasets found'}</option>
              {sides.lake.map((id) => (
                <option key={id} value={id}>
                  {datasetOptionLabel(catalog, id)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="lakehouseDs">Lakehouse dataset</label>
            <select
              id="lakehouseDs"
              value={lakehouseDataset}
              disabled={running}
              onChange={(event) => setLakehouseDataset(event.target.value)}
            >
              <option value="">{!catalog ? 'Loading datasets…' : sides.lakehouse.length ? 'Choose…' : 'No Lakehouse datasets found'}</option>
              {sides.lakehouse.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
        </div>
        {lakehouseDataset && (
          <small>
            {engineId
              ? `Runs on ${engineId}${engineTier ? ` (${labelTier(engineTier)})` : ''}, the engine this dataset is stored on.`
              : 'The catalog does not say which engine this dataset is on.'}
          </small>
        )}
        {catalog && !sides.lakehouse.length && (
          <small>
            No Lakehouse dataset yet? <Link to="/copy">Copy Lake to Lakehouse</Link> can create the engine and dataset.
          </small>
        )}

        <h2 className={s.step}>
          <span className={s.stepNo}>4</span> Write the query
          <HelpTip label="About the query">
            Type the query once, without <code>dataset=</code> or a time range. The page runs it as{' '}
            <code>dataset=&quot;…&quot; | your query</code> on each side, so both sides do exactly the same work.
          </HelpTip>
        </h2>
        <div className={s.templates} role="group" aria-label="Query templates">
          <span className={s.muted}>Start from:</span>
          {QUERY_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className={query.trim() === template.query ? s.chipOn : s.chip}
              disabled={running}
              title={`${template.hint}\n${template.query}`}
              onClick={() => setQuery(template.query)}
            >
              {template.label}
            </button>
          ))}
        </div>
        <label htmlFor="query">Query (runs on both datasets)</label>
        <textarea
          id="query"
          rows={4}
          value={query}
          disabled={running}
          spellCheck={false}
          placeholder="summarize events = count()"
          onChange={(event) => setQuery(event.target.value)}
        />
        {lakeDataset && lakehouseDataset && query.trim() && (
          <small>
            Lake runs <code>{sideSearch('lake', lakeDataset, query).text.replace('\n', ' ')}</code>.
          </small>
        )}

        {problem && (lakeDataset || lakehouseDataset || query) && <p className={s.problem}>{problem}</p>}
        <div className={s.actions}>
          {running ? (
            <button className={s.stop} onClick={() => abortRef.current?.abort()}>
              Stop
            </button>
          ) : (
            <button
              className={s.primary}
              disabled={Boolean(problem)}
              onClick={() => {
                const plan = buildPlan(Date.now());
                const invalid = validatePlan(plan);
                if (invalid) setError(invalid);
                else setConfirming({ plan, engineId, sessionName });
              }}
            >
              Run {totalRuns} searches
            </button>
          )}
          {!running && (
            <span className={s.muted}>
              {RUNS_PER_SIDE} timed runs per side, after one uncounted warm-up each — enough for a significance test.
            </span>
          )}
        </div>
        {progress && (
          <div className={s.progressBlock} aria-live="polite">
            <div
              className={s.progress}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              aria-label="Run progress"
            >
              <div style={{ width: `${(progress.done / progress.total) * 100}%` }} />
            </div>
            <small>
              {progress.done} of {progress.total} done · now running {progress.label}. Results update below as each run
              lands.
            </small>
          </div>
        )}
      </section>

      <section data-tour="h2h-results">
        <h2 className={s.listTitle}>Results</h2>
        {!sessions.length ? (
          <div className={s.emptyCard}>
            <b>No Lake vs Lakehouse runs yet.</b>
            <span>Fill in the four steps above and press Run. The verdict, timings and a chart of every run appear here.</span>
          </div>
        ) : (
          <section className={s.card}>
            <div className={s.resultHead}>
              <label className={s.inline} htmlFor="viewSession">
                Session
              </label>
              <select id="viewSession" value={viewed?.id ?? ''} onChange={(event) => setViewId(event.target.value)}>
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
                {viewed.searchNames.join(' vs ')} · Lakehouse on {labelTier(viewed.tier)} · {viewed.repetitions} timed runs
                per side. Times are start to finish on the server&rsquo;s clock.
              </small>
            )}
            {!results.length ? (
              <p className={s.empty}>No runs recorded in this session yet.</p>
            ) : (
              <>
                {results.map((result) => (
                  <div key={result.windowId} className={`${s.verdict} ${s[`tone_${result.tone}`] ?? ''}`}>
                    <div className={s.verdictHead}>
                      <span className={s.verdictBig}>
                        {result.tone === 'lakehouse' || result.tone === 'lake'
                          ? `${result.tone === 'lakehouse' ? 'Lakehouse' : 'Lake'} ${formatRatio(
                              result.tone === 'lakehouse' ? result.speedup : result.speedup ? 1 / result.speedup : null,
                            )} faster`
                          : result.tone === 'even'
                            ? 'No clear difference'
                            : 'Not conclusive yet'}
                      </span>
                      <span className={s.muted}>{result.label}</span>
                    </div>
                    <p>{plainVerdict(result)}</p>
                    <StripChart
                      series={[
                        { label: 'Lake', values: result.lakeTimesMs, color: 'var(--cds-color-warning, #b26b00)' },
                        { label: 'Lakehouse', values: result.lakehouseTimesMs, color: 'var(--cds-color-accent, #2563eb)' },
                      ]}
                    />
                  </div>
                ))}
                <table className={s.results}>
                  <thead>
                    <tr>
                      <th>Time range</th>
                      <th>Lake median</th>
                      <th>Lakehouse median</th>
                      <th>Speedup</th>
                      <th title="Hodges-Lehmann: how much faster (−) or slower (+) a Lakehouse run typically is">Shift</th>
                      <th title="Mann-Whitney U, two-sided: below 0.05 counts as significant">p</th>
                      <th title="Cliff's delta: positive when Lakehouse was faster">Effect</th>
                      <th title="Both sides must return the same events for the comparison to be fair">Events</th>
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
              </>
            )}
            <small>
              Speedup is the Lake median over the Lakehouse median. A difference is called only when p &lt; {ALPHA} and the
              effect is more than negligible. The runs are also on <Link to={`/sessions?session=${viewed?.id ?? ''}`}>Sessions</Link>{' '}
              and <Link to="/analysis">Analysis</Link>. <Link to="/docs#h2h">How to read these results</Link>.
            </small>
          </section>
        )}
      </section>

      {confirming && confirming.plan.lake && confirming.plan.lakehouse && (
        <div className={s.modalScrim} role="presentation" onClick={() => setConfirming(null)}>
          <div
            className={s.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="h2h-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="h2h-title">Run “{confirming.sessionName.trim() || 'Lake vs Lakehouse'}”?</h2>
            <ul>
              <li>
                {planSteps(confirming.plan.windows, confirming.plan.repetitions).length} searches: 2 sides ×{' '}
                {confirming.plan.repetitions} timed runs, plus one warm-up per side.
              </li>
              <li>
                <b>{confirming.plan.lake.name}</b> runs on the federated executors and is billed on CPU, every run.
              </li>
              <li>
                <b>{confirming.plan.lakehouse.name}</b> runs on {confirming.engineId} (
                {labelTier(confirming.plan.engineTier)}). Nothing is resized.
              </li>
              {confirming.plan.windows.map((window) => (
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
