/**
 * Copy Lake to Lakehouse: put the same events in both places, so a Lake search
 * and a Lakehouse search can be timed against like data.
 *
 * The sequence and its safeguards live in lakeCopy.ts; this page collects the
 * plan, confirms every billable step before it happens, runs one copy at a
 * time in the browser, and stores each copy's progress in the KV store so a
 * stopped or interrupted copy can be resumed.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_CONFIG, loadConfig, type LabConfig } from '../api/appSettings';
import { classifyDataset, groupDatasets } from '../api/federated';
import {
  CHUNK_HOURS,
  CREATE_SIZES,
  DEFAULT_CHUNK_HOURS,
  DEFAULT_RETENTION_DAYS,
  MAX_CONCURRENCY,
  MAX_RETENTION_DAYS,
  canResume,
  canRetryFailed,
  chunkCounts,
  describeActions,
  executeCopy,
  formatRange,
  isLargeCreateSize,
  loadCopies,
  makeCopyJob,
  pairError,
  pairFromCopy,
  parityOf,
  recheckCopy,
  saveCopies,
  sourceError,
  sourceWarnings,
  upsertCopy,
  validatePlan,
  windowsOutsideCopy,
  type CopyJob,
  type CopyPlan,
  type EngineInfo,
} from '../api/lakeCopy';
import { criblCopyDeps, listEngines } from '../api/lakehouseAdmin';
import { deriveDataset, loadLibrary, saveLibrary, withDataset } from '../api/searches';
import { labelTier } from '../api/tiers';
import { useDatasetCatalog } from '../api/useDatasetCatalog';
import { resolveWindows } from '../api/windows';
import StatusBanner from '../components/StatusBanner';
import s from './CopyPage.module.css';

const HOUR_MS = 3_600_000;

/** `YYYY-MM-DDTHH:mm` in UTC, for a datetime-local input that the page reads as UTC. */
function toInput(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

function lastHourMs(): number {
  return Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
}

function fromInput(value: string): number {
  const ms = Date.parse(`${value}:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN;
}

const STATUS_LABEL: Record<CopyJob['status'], string> = {
  ready: 'Not started',
  provisioning: 'Preparing engine and dataset',
  copying: 'Copying',
  checking: 'Checking counts',
  completed: 'Copied and checked',
  mismatch: 'Counts differ',
  failed: 'Failed',
  stopped: 'Stopped',
};

type DestMode = 'existing' | 'new';
type EngineMode = 'existing' | 'new';

export default function CopyPage() {
  const [config, setConfig] = useState<LabConfig>(DEFAULT_CONFIG);
  const searchGroup = config.searchGroup;
  const catalog = useDatasetCatalog(searchGroup);
  const [engines, setEngines] = useState<EngineInfo[]>([]);
  const [copies, setCopies] = useState<CopyJob[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [sourceDataset, setSourceDataset] = useState('');
  const [sourceQuery, setSourceQuery] = useState('');
  // Default range: the last 24 complete hours.
  const [start, setStart] = useState(() => toInput(lastHourMs() - 24 * HOUR_MS));
  const [end, setEnd] = useState(() => toInput(lastHourMs()));
  const [chunkHours, setChunkHours] = useState<number>(DEFAULT_CHUNK_HOURS);
  const [concurrency, setConcurrency] = useState(2);
  const [destMode, setDestMode] = useState<DestMode>('new');
  const [existingDest, setExistingDest] = useState('');
  const [newDest, setNewDest] = useState('');
  const [retentionDays, setRetentionDays] = useState(DEFAULT_RETENTION_DAYS);
  const [engineMode, setEngineMode] = useState<EngineMode>('existing');
  const [engineId, setEngineId] = useState('');
  const [newEngineId, setNewEngineId] = useState('');
  const [newEngineSize, setNewEngineSize] = useState('xsmall');
  const [name, setName] = useState('');

  const [confirming, setConfirming] = useState<CopyPlan | null>(null);
  const [activeId, setActiveId] = useState('');
  const [openId, setOpenId] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const saveTimer = useRef<number | null>(null);
  const latest = useRef<CopyJob[]>([]);

  useEffect(() => {
    void loadConfig().then(setConfig);
    void loadCopies().then((stored) => {
      latest.current = stored;
      setCopies(stored);
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listEngines(searchGroup, controller.signal)
      .then((items) => {
        setEngines(items);
        setEngineId((current) => current || items.find((item) => item.status === 'ready')?.id || items[0]?.id || '');
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(`Engine inventory is unavailable: ${cause instanceof Error ? cause.message : String(cause)}`);
      });
    return () => controller.abort();
  }, [searchGroup]);

  // A copy runs in this page. Leaving it stops the copy; it can be resumed.
  useEffect(() => () => abortRef.current?.abort(), []);

  const lakeGroups = useMemo(() => groupDatasets(catalog, 'federated'), [catalog]);
  const lakehouseIds = useMemo(() => groupDatasets(catalog, 'lakehouse').flatMap((group) => group.ids), [catalog]);
  const datasetIds = useMemo(() => (catalog ? new Set(catalog.keys()) : null), [catalog]);

  const pickSource = (id: string) => {
    setSourceDataset(id);
    setSourceQuery((current) => (current.trim() ? withDataset(current, id) : `dataset="${id}"`));
    if (!newDest) setNewDest(`${id}_lhe`.replace(/[^A-Za-z0-9_-]/g, '_'));
  };

  const plan: CopyPlan = useMemo(
    () => ({
      sourceQuery,
      earliestSec: fromInput(start),
      latestSec: fromInput(end),
      chunkHours,
      concurrency,
      destDataset: destMode === 'existing' ? existingDest : newDest.trim(),
      create:
        destMode === 'new'
          ? {
              engineId: engineMode === 'new' ? newEngineId.trim() : engineId,
              newEngineSize: engineMode === 'new' ? newEngineSize : undefined,
              retentionDays,
            }
          : undefined,
    }),
    [sourceQuery, start, end, chunkHours, concurrency, destMode, existingDest, newDest, engineMode, newEngineId, engineId, newEngineSize, retentionDays],
  );

  const planError = validatePlan(plan, { datasetIds, engines });
  const sourceDs = deriveDataset(sourceQuery).split(',')[0]?.trim() ?? '';
  const warnings = sourceError(sourceQuery)
    ? []
    : sourceWarnings(sourceQuery, catalog && sourceDs ? classifyDataset(catalog, sourceDs) : null);
  const chunkTotal =
    Number.isFinite(plan.earliestSec) && plan.latestSec > plan.earliestSec
      ? Math.ceil((plan.latestSec - plan.earliestSec) / (chunkHours * 3600))
      : 0;

  /** Store the newest state of a copy: render it now, write it to KV at most every two seconds. */
  const record = useCallback((job: CopyJob, flush = false) => {
    latest.current = upsertCopy(latest.current, job);
    setCopies(latest.current);
    const write = () => {
      saveTimer.current = null;
      void saveCopies(latest.current).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
    };
    if (flush) {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
      write();
    } else if (saveTimer.current === null) {
      saveTimer.current = window.setTimeout(write, 2000);
    }
  }, []);

  const run = useCallback(
    async (job: CopyJob, mode: 'run' | 'retry' | 'check') => {
      if (activeId) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setActiveId(job.id);
      setOpenId(job.id);
      setError('');
      const deps = criblCopyDeps(searchGroup, (next) => record(next));
      try {
        const done =
          mode === 'check'
            ? await recheckCopy(job, deps, controller.signal)
            : await executeCopy(job, deps, { signal: controller.signal, retryFailed: mode === 'retry' });
        record(done, true);
        if (done.status === 'completed') setNotice(`${done.name}: copied and checked. Add it as paired test searches to time both sides.`);
      } finally {
        abortRef.current = null;
        setActiveId('');
        listEngines(searchGroup).then(setEngines).catch(() => undefined);
      }
    },
    [activeId, record, searchGroup],
  );

  const startConfirmed = () => {
    if (!confirming) return;
    const job = makeCopyJob(confirming, Date.now(), name);
    setConfirming(null);
    record(job, true);
    void run(job, 'run');
  };

  const pair = async (job: CopyJob) => {
    try {
      const library = await loadLibrary();
      const problem = pairError(job, library);
      if (problem) return setError(problem);
      const { library: next, ids } = pairFromCopy(library, job, Date.now());
      if (!ids) return;
      await saveLibrary(next);
      record({ ...job, pairedSearchIds: ids }, true);
      setNotice('Added two paired test searches: the Lake search and its Lakehouse copy. Select them on Test searches, then time each on the workbench.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const remove = (job: CopyJob) => {
    latest.current = latest.current.filter((entry) => entry.id !== job.id);
    setCopies(latest.current);
    void saveCopies(latest.current);
  };

  // The test windows as they resolve now, to warn when one reaches outside a copy.
  const [anchor, setAnchor] = useState(0);
  useEffect(() => {
    setAnchor(Date.now());
    const timer = window.setInterval(() => setAnchor(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const resolved = useMemo(() => (anchor ? resolveWindows(config.windows, anchor) : []), [config.windows, anchor]);

  return (
    <div className={s.page}>
      <h1>Copy Lake to Lakehouse</h1>
      <p className={s.intro}>
        Copy the results of a search over Cribl Lake (or any federated dataset) into a Lakehouse
        dataset, so you can time the same events in both places. The app can create the Lakehouse
        engine and dataset for you, copies the range in chunks with <code>export to search</code>,
        then counts both sides to check nothing was lost. See{' '}
        <Link to="/docs#copy">Documentation</Link> for how it works.
      </p>

      {error && <StatusBanner kind="error">{error}</StatusBanner>}
      {notice && <StatusBanner kind="info">{notice}</StatusBanner>}

      <section className={s.card}>
        <h2>1. What to copy</h2>
        <label htmlFor="srcDataset">Source dataset</label>
        <select id="srcDataset" value={sourceDataset} onChange={(event) => pickSource(event.target.value)}>
          <option value="">Choose a dataset…</option>
          {lakeGroups.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.ids.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <label htmlFor="srcQuery">Search</label>
        <textarea
          id="srcQuery"
          rows={4}
          value={sourceQuery}
          placeholder={'dataset="my_lake_dataset"\n| where sourcetype == "access_combined"'}
          onChange={(event) => setSourceQuery(event.target.value)}
        />
        <small>
          Its results are what gets copied. Keep it to filters on raw events: the app adds{' '}
          <code>| export to search &lt;dataset&gt;</code> itself.
        </small>
        {sourceQuery && sourceError(sourceQuery) && <p className={s.problem}>{sourceError(sourceQuery)}</p>}
        {warnings.map((warning) => (
          <p key={warning} className={s.warning}>{warning}</p>
        ))}

        <div className={s.row}>
          <div>
            <label htmlFor="start">From (UTC)</label>
            <input id="start" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} />
          </div>
          <div>
            <label htmlFor="end">To (UTC)</label>
            <input id="end" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} />
          </div>
          <div>
            <label htmlFor="chunk">Chunk size</label>
            <select id="chunk" value={chunkHours} onChange={(event) => setChunkHours(Number(event.target.value))}>
              {CHUNK_HOURS.map((hours) => (
                <option key={hours} value={hours}>{hours === 24 ? '1 day' : `${hours} hour${hours === 1 ? '' : 's'}`}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="conc">At once</label>
            <select id="conc" value={concurrency} onChange={(event) => setConcurrency(Number(event.target.value))}>
              {Array.from({ length: MAX_CONCURRENCY }, (_, index) => index + 1).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>
        </div>
        <small>
          {chunkTotal} export search{chunkTotal === 1 ? '' : 'es'}. Cover the time windows you will
          test: the copy does not receive data that arrives in Lake later.
        </small>
      </section>

      <section className={s.card}>
        <h2>2. Where to copy it</h2>
        <div className={s.choice}>
          <label><input type="radio" checked={destMode === 'new'} onChange={() => setDestMode('new')} /> New Lakehouse dataset</label>
          <label><input type="radio" checked={destMode === 'existing'} onChange={() => setDestMode('existing')} /> Existing Lakehouse dataset</label>
        </div>

        {destMode === 'existing' ? (
          <>
            <label htmlFor="existingDest">Dataset</label>
            <select id="existingDest" value={existingDest} onChange={(event) => setExistingDest(event.target.value)}>
              <option value="">Choose a Lakehouse dataset…</option>
              {lakehouseIds.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
            <small>
              Events it already holds over this range are counted first and left out of the check.
              For a clean comparison, prefer a new dataset.
            </small>
          </>
        ) : (
          <>
            <div className={s.row}>
              <div>
                <label htmlFor="newDest">Dataset id</label>
                <input id="newDest" value={newDest} onChange={(event) => setNewDest(event.target.value)} placeholder="web_logs_lhe" />
              </div>
              <div>
                <label htmlFor="retention">Keep data for (days)</label>
                <input
                  id="retention"
                  type="number"
                  min={1}
                  max={MAX_RETENTION_DAYS}
                  value={retentionDays}
                  onChange={(event) => setRetentionDays(Number(event.target.value))}
                />
              </div>
            </div>
            <div className={s.choice}>
              <label><input type="radio" checked={engineMode === 'existing'} onChange={() => setEngineMode('existing')} /> On an existing engine</label>
              <label><input type="radio" checked={engineMode === 'new'} onChange={() => setEngineMode('new')} /> On a new engine</label>
            </div>
            {engineMode === 'existing' ? (
              <>
                <label htmlFor="engine">Engine</label>
                <select id="engine" value={engineId} onChange={(event) => setEngineId(event.target.value)}>
                  {!engines.length && <option value="">No engines found</option>}
                  {engines.map((engine) => (
                    <option key={engine.id} value={engine.id}>
                      {engine.id} · {labelTier(engine.tierSize ?? '')} · {engine.status ?? 'unknown'}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <div className={s.row}>
                  <div>
                    <label htmlFor="newEngine">Engine id</label>
                    <input id="newEngine" value={newEngineId} onChange={(event) => setNewEngineId(event.target.value)} placeholder="perf_test" />
                  </div>
                  <div>
                    <label htmlFor="newSize">Size</label>
                    <select id="newSize" value={newEngineSize} onChange={(event) => setNewEngineSize(event.target.value)}>
                      {CREATE_SIZES.map((size) => (
                        <option key={size.id} value={size.id}>
                          {size.label}
                          {size.access === 'sales' ? ' · by request' : size.access === 'operator' ? ' · Cribl operators only' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <small>
                  A new engine is billed by size from the moment it is created, and can take several
                  minutes to be ready. This app never deletes engines; remove it in Cribl when you are done.
                </small>
                {CREATE_SIZES.find((size) => size.id === newEngineSize)?.access === 'sales' && (
                  <p className={s.warning}>This size is enabled by Cribl on request. If your org doesn&rsquo;t have it, Cribl rejects the engine.</p>
                )}
                {CREATE_SIZES.find((size) => size.id === newEngineSize)?.access === 'operator' && (
                  <p className={s.warning}>Only Cribl operators (the cribl_operator role) can create this size. Anyone else is rejected.</p>
                )}
                {isLargeCreateSize(newEngineSize) && (
                  <p className={s.warning}>Engines created at 3XLarge or larger have no metrics Dataset and can&rsquo;t be resized below 3XLarge.</p>
                )}
              </>
            )}
          </>
        )}
      </section>

      <section className={s.card}>
        <label htmlFor="copyName">Name (optional)</label>
        <input id="copyName" value={name} onChange={(event) => setName(event.target.value)} placeholder="web errors, last 24 hours" />
        {planError && sourceQuery && <p className={s.problem}>{planError}</p>}
        <div className={s.actions}>
          <button className={s.primary} disabled={!!planError || !!activeId} onClick={() => setConfirming(plan)}>
            Copy…
          </button>
          {activeId && <small>Another copy is running. One runs at a time.</small>}
        </div>
      </section>

      <h2 className={s.listTitle}>Copies</h2>
      {!copies.length && <p className={s.empty}>No copies yet.</p>}
      {copies.map((job) => {
        const counts = chunkCounts(job);
        const total = job.chunks.length || 1;
        const active = activeId === job.id;
        const parity = parityOf(job.parity?.source, job.parity?.dest);
        const outside = windowsOutsideCopy(resolved, job.plan);
        return (
          <section key={job.id} className={s.card}>
            <div className={s.jobHead}>
              <div>
                <b>{job.name}</b>
                <small>
                  {formatRange(job.plan)} · into <code>{job.plan.destDataset}</code>
                </small>
              </div>
              <span className={`${s.tag} ${job.status === 'completed' ? s.good : job.status === 'failed' || job.status === 'mismatch' ? s.bad : ''}`}>
                {STATUS_LABEL[job.status]}
              </span>
            </div>
            <div className={s.progress}>
              <div style={{ width: `${(counts.done / total) * 100}%` }} />
            </div>
            <small>
              {counts.done} of {job.chunks.length} chunks copied
              {counts.failed ? ` · ${counts.failed} failed` : ''}
              {counts.running ? ` · ${counts.running} running` : ''}
              {job.parity && (
                <>
                  {' '}· Lake {job.parity.source?.toLocaleString() ?? '?'} events, Lakehouse{' '}
                  {job.parity.dest?.toLocaleString() ?? '?'} ({parity === 'match' ? 'match' : parity === 'unknown' ? 'unknown' : 'differ'})
                </>
              )}
            </small>
            {job.pairedSearchIds && <small>Paired test searches added.</small>}
            {(job.status === 'completed' || job.status === 'mismatch') && outside.length > 0 && (
              <p className={s.warning}>
                Test window{outside.length === 1 ? '' : 's'} {outside.join(', ')} reach{outside.length === 1 ? 'es' : ''} outside
                the copied range, so Lake would read events the copy does not hold. Time windows inside the range, or copy a wider one.
              </p>
            )}
            <div className={s.actions}>
              {active && <button className={s.stop} onClick={() => abortRef.current?.abort()}>Stop</button>}
              {!active && canResume(job) && (
                <button disabled={!!activeId} onClick={() => void run(job, 'run')}>{job.status === 'ready' ? 'Start' : 'Resume'}</button>
              )}
              {!active && canRetryFailed(job) && (
                <button disabled={!!activeId} onClick={() => void run(job, 'retry')} title="A failed chunk may have written part of its range; the check shows any duplicates.">
                  Retry failed chunks
                </button>
              )}
              {!active && (job.status === 'completed' || job.status === 'mismatch') && (
                <button disabled={!!activeId} onClick={() => void run(job, 'check')}>Check again</button>
              )}
              {!active && (job.status === 'completed' || job.status === 'mismatch') && !job.pairedSearchIds && (
                <button className={s.primary} onClick={() => void pair(job)}>Add as paired test searches</button>
              )}
              <button onClick={() => setOpenId(openId === job.id ? '' : job.id)}>{openId === job.id ? 'Hide details' : 'Details'}</button>
              {!active && (
                <button onClick={() => remove(job)} title="Removes this record only. The Lakehouse dataset, its data and any engine stay.">
                  Remove record
                </button>
              )}
            </div>
            {openId === job.id && (
              <div className={s.details}>
                <pre className={s.query}>{job.plan.sourceQuery}{'\n'}| export to search {job.plan.destDataset}</pre>
                <table>
                  <thead>
                    <tr><th>Range</th><th>Status</th><th>Written</th><th>Lake</th><th>Lakehouse</th><th>Note</th></tr>
                  </thead>
                  <tbody>
                    {job.chunks.map((chunk) => (
                      <tr key={chunk.earliestSec} className={parityOf(chunk.sourceCount, chunk.destCount) === 'short' || parityOf(chunk.sourceCount, chunk.destCount) === 'over' ? s.off : ''}>
                        <td className={s.mono}>{formatRange(chunk)}</td>
                        <td>{chunk.status}</td>
                        <td>{chunk.exported?.toLocaleString() ?? ''}</td>
                        <td>{chunk.sourceCount?.toLocaleString() ?? ''}</td>
                        <td>{chunk.destCount?.toLocaleString() ?? ''}</td>
                        <td>{chunk.error ?? (chunk.jobId ? <span className={s.mono}>{chunk.jobId}</span> : '')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ol className={s.log}>
                  {job.log.map((line, index) => (
                    <li key={index} className={line.level === 'error' ? s.bad : line.level === 'warn' ? s.warnText : ''}>
                      <span className={s.mono}>{new Date(line.at).toISOString().slice(11, 19)}</span> {line.text}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </section>
        );
      })}

      {confirming && (
        <div className={s.modalScrim} role="presentation" onClick={() => setConfirming(null)}>
          <div className={s.modal} role="dialog" aria-modal="true" aria-labelledby="copy-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="copy-title">Start this copy?</h2>
            <p>This will:</p>
            <ul>
              {describeActions(confirming).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>The copy runs in this page. Leaving the page stops it; you can resume it later.</p>
            <div className={s.modalActions}>
              <button onClick={() => setConfirming(null)}>Cancel</button>
              <button className={s.primary} onClick={startConfirmed}>Start copy</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
