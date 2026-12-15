/**
 * Get started: the first page. It answers "what can this do for me, is my
 * workspace ready, and what did I measure last" — then sends you to the right
 * page with the right test selected. Checklist logic is in api/home.ts.
 */

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_CONFIG, loadConfig, loadRunLog, type LabConfig, type RunLog } from '../api/appSettings';
import { readiness, sessionLink, setupChecklist, type CheckStatus } from '../api/home';
import type { EngineInfo } from '../api/lakeCopy';
import { listEngines } from '../api/lakehouseAdmin';
import { loadLibrary, type SearchLibrary } from '../api/searches';
import { TOUR_VERSION, loadUiState } from '../api/tour';
import { useDatasetCatalog } from '../api/useDatasetCatalog';
import PageHeader from '../components/PageHeader';
import { useTour } from '../components/Tour';
import s from './HomePage.module.css';

const STATUS_ICON: Record<CheckStatus, string> = { done: '✓', todo: '!', optional: '–', loading: '…' };
const STATUS_TEXT: Record<CheckStatus, string> = { done: 'Ready', todo: 'Needs attention', optional: 'Optional', loading: 'Checking' };

interface Workflow {
  title: string;
  question: string;
  steps: string[];
  primary: { label: string; to: string };
  secondary?: { label: string; to: string };
  minutes: string;
}

const WORKFLOWS: Workflow[] = [
  {
    title: 'Compare Cribl Lake with Lakehouse',
    question: 'How much faster is the same search on Lakehouse than on Lake, and what does Lake cost in CPU?',
    steps: [
      'Copy a range of Lake data into a Lakehouse dataset (skip if both already hold it).',
      'Type one query, pick both datasets and a time range, and run.',
      'Read the verdict: speedup, whether it is real, and matching event counts.',
    ],
    primary: { label: 'Compare now', to: '/lake-vs-lakehouse' },
    secondary: { label: 'Copy data first', to: '/copy' },
    minutes: 'About 5–15 minutes',
  },
  {
    title: 'Size a Lakehouse engine',
    question: 'Would a bigger (or smaller) engine make our searches meaningfully faster?',
    steps: [
      'Save the searches you care about in Test searches.',
      'On the workbench, choose Lakehouse engine sizes and tick the sizes to measure.',
      'Open Compare sizes and Analysis to see which differences are real.',
    ],
    primary: { label: 'Open the workbench', to: '/workbench?mode=lakehouse' },
    secondary: { label: 'Save searches', to: '/searches' },
    minutes: 'Minutes per size; resizing takes a few each',
  },
  {
    title: 'Time federated search',
    question: 'How long do searches over S3, Azure Blob, GCS or Lake take, and how much CPU do they bill?',
    steps: [
      'Save a search over a federated dataset in Test searches.',
      'On the workbench, choose Federated search and run.',
      'Analysis shows time, billable CPU and any wait for compute.',
    ],
    primary: { label: 'Open the workbench', to: '/workbench?mode=federated' },
    secondary: { label: 'Save searches', to: '/searches' },
    minutes: 'A few minutes',
  },
];

export default function HomePage() {
  const tour = useTour();
  const [config, setConfig] = useState<LabConfig>(DEFAULT_CONFIG);
  const catalog = useDatasetCatalog(config.searchGroup);
  const [engines, setEngines] = useState<EngineInfo[] | null>(null);
  const [enginesError, setEnginesError] = useState('');
  const [library, setLibrary] = useState<SearchLibrary | null>(null);
  const [log, setLog] = useState<RunLog | null>(null);
  const [tourSeen, setTourSeen] = useState(true);

  useEffect(() => {
    void loadConfig().then(setConfig);
    void loadLibrary().then(setLibrary);
    void loadRunLog().then(setLog);
    void loadUiState().then((state) => setTourSeen(state.tourSeenVersion >= TOUR_VERSION));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listEngines(config.searchGroup, controller.signal)
      .then((items) => {
        setEngines(items);
        setEnginesError('');
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setEnginesError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, [config.searchGroup]);

  const checklist = useMemo(
    () =>
      setupChecklist({
        searchGroup: config.searchGroup,
        catalog,
        engines,
        enginesError,
        savedSearches: library ? library.searches.length : null,
        runs: log ? log.runs.length : null,
      }),
    [config.searchGroup, catalog, engines, enginesError, library, log],
  );
  const ready = readiness(checklist);
  const recent = useMemo(
    () => (log ? [...log.sessions].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 5) : []),
    [log],
  );

  return (
    <div className={s.page}>
      <PageHeader title="Get started" eyebrow={`Cribl Performance Testing · v${__APP_VERSION__}`} help="quickstart">
        Repeatable, server-timed performance tests for Cribl Search: compare Cribl Lake with Lakehouse on the same
        data, size Lakehouse engines, and time federated search — with statistics that say when a difference is
        real.
      </PageHeader>

      {!tourSeen && (
        <div className={s.welcome}>
          <div>
            <b>New here?</b> A one-minute tour shows where everything is and how a comparison flows.
          </div>
          <div className={s.welcomeActions}>
            <button type="button" className={s.primary} onClick={tour.start}>
              Take the tour
            </button>
            <button type="button" onClick={() => setTourSeen(true)}>
              Not now
            </button>
          </div>
        </div>
      )}

      <h2 className={s.sectionTitle}>What do you want to find out?</h2>
      <div className={s.workflows} data-tour="home-workflows">
        {WORKFLOWS.map((workflow) => (
          <article key={workflow.title} className={s.workflow}>
            <h3>{workflow.title}</h3>
            <p className={s.question}>{workflow.question}</p>
            <ol>
              {workflow.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <div className={s.minutes}>{workflow.minutes}</div>
            <div className={s.cardActions}>
              <Link className={s.primaryLink} to={workflow.primary.to}>
                {workflow.primary.label}
              </Link>
              {workflow.secondary && (
                <Link className={s.secondaryLink} to={workflow.secondary.to}>
                  {workflow.secondary.label}
                </Link>
              )}
            </div>
          </article>
        ))}
      </div>

      <div className={s.columns}>
        <section className={s.card} data-tour="home-checklist">
          <div className={s.cardHead}>
            <h2>Workspace readiness</h2>
            <span className={`${s.badge} ${ready.done === ready.total ? s.badgeGood : ''}`}>
              {ready.done} of {ready.total} ready
            </span>
          </div>
          <ul className={s.checklist}>
            {checklist.map((item) => (
              <li key={item.id} className={s[item.status]}>
                <span className={s.mark} aria-label={STATUS_TEXT[item.status]}>
                  {STATUS_ICON[item.status]}
                </span>
                <div>
                  <b>{item.label}</b>
                  <small>
                    {item.detail}
                    {item.to && item.action && item.status !== 'loading' && (
                      <>
                        {' '}
                        <Link to={item.to}>{item.action} →</Link>
                      </>
                    )}
                  </small>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className={s.card}>
          <div className={s.cardHead}>
            <h2>Recent sessions</h2>
            <Link to="/sessions">All sessions →</Link>
          </div>
          {!log ? (
            <p className={s.muted}>Loading…</p>
          ) : !recent.length ? (
            <p className={s.muted}>
              Nothing measured yet. The quickest first result is a{' '}
              <Link to="/lake-vs-lakehouse">Lake vs Lakehouse</Link> comparison.
            </p>
          ) : (
            <ul className={s.recent}>
              {recent.map((session) => (
                <li key={session.id}>
                  <Link to={sessionLink(session)}>{session.name}</Link>
                  <small>
                    {new Date(session.startedAt).toLocaleString()} · {session.outcome}
                  </small>
                </li>
              ))}
            </ul>
          )}
          <div className={s.learn}>
            <h3>Learn</h3>
            <ul>
              <li>
                <Link to="/docs#tutorial-h2h">Tutorial: Lake vs Lakehouse, end to end</Link>
              </li>
              <li>
                <Link to="/docs#tutorial-sizing">Tutorial: size a Lakehouse engine</Link>
              </li>
              <li>
                <Link to="/docs#defensible">Before you show a customer</Link>
              </li>
              <li>
                <Link to="/docs#glossary">Glossary of every number on screen</Link>
              </li>
              <li>
                <button type="button" className={s.linkButton} onClick={tour.start}>
                  Replay the tour
                </button>
              </li>
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
