/**
 * In-app documentation.
 *
 * This lab produces numbers an SE puts in front of a customer, and the honest
 * reading of those numbers depends on things the UI can only hint at in a
 * sentence: what `totalMs` includes, why a p95 is sometimes withheld, why a
 * resize is confirmed, what a stopped session is and is not evidence of. Handing
 * that to a wiki page means the explanation is somewhere else at the moment it
 * matters, and drifts.
 *
 * Every figure here is **read from the same constant the app enforces** —
 * `P95_MIN_SAMPLES`, `quantileMinSamples`, `MIN_COMPARE_SAMPLES`, `TIERS`,
 * `DEFAULT_WINDOWS`, `MAX_RUNS`, `MAX_SELECTED`. If a limit changes, this page
 * changes with it. Do not retype a number into the prose: that is how docs come
 * to contradict the software they describe.
 *
 * External references are rendered as plain copyable text, not links: the app
 * runs in a sandboxed iframe where popups are blocked, so a link that looks
 * clickable and does nothing is worse than an address the reader can copy.
 */

import { useEffect, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import { useTour } from '../components/Tour';
import { MAX_RUNS } from '../api/appSettings';
import { MIN_COMPARE_SAMPLES, NOISY_CV, REPORTED_PERCENTILES, quantileMinSamples } from '../api/perfStats';
import {
  CHUNK_HOURS,
  CREATE_SIZES,
  ENGINE_READY_TIMEOUT_MS,
  MAX_CHUNKS,
  MAX_CONCURRENCY,
  MAX_COPIES,
  SETTLE_DEADLINE_MS,
} from '../api/lakeCopy';
import { ALPHA, QUERY_TEMPLATES, RANGE_PRESETS, RUNS_PER_SIDE } from '../api/headToHead';
import { MAX_SELECTED } from '../api/searches';
import { P95_MIN_SAMPLES } from '../api/stats';
import { TIERS, describeTier } from '../api/tiers';
import { DEFAULT_WINDOWS, MAX_SPAN_COUNT, MAX_WINDOWS } from '../api/windows';
import s from './DocsPage.module.css';

interface Section {
  id: string;
  title: string;
}

const SECTIONS: Section[] = [
  { id: 'quickstart', title: 'Quick start' },
  { id: 'tutorial-h2h', title: 'Tutorial: Lake vs Lakehouse' },
  { id: 'tutorial-sizing', title: 'Tutorial: size an engine' },
  { id: 'what', title: 'What this measures' },
  { id: 'start', title: 'Running your first test' },
  { id: 'windows', title: 'Time windows' },
  { id: 'repetitions', title: 'Repetitions and the statistics they buy' },
  { id: 'sizes', title: 'Engine sizes and sweeps' },
  { id: 'federated', title: 'Federated search' },
  { id: 'copy', title: 'Copy Lake to Lakehouse' },
  { id: 'h2h', title: 'Lake vs Lakehouse' },
  { id: 'results', title: 'Seeing what a search returned' },
  { id: 'sessions', title: 'Sessions and reading results' },
  { id: 'analysis', title: 'Analysis: is the difference real?' },
  { id: 'defensible', title: 'Before you show a customer' },
  { id: 'limits', title: 'What this app will not tell you' },
  { id: 'trouble', title: 'Troubleshooting' },
  { id: 'glossary', title: 'Glossary' },
];

export default function DocsPage() {
  /** Percentile support floors, straight from the function the app grades with. */
  const floors = useMemo(
    () =>
      REPORTED_PERCENTILES.map((p) => ({
        label: `p${Math.round(p * 100)}`,
        needs: quantileMinSamples(p),
      })),
    [],
  );
  const tour = useTour();
  const { hash } = useLocation();

  // A Help link from another page lands here as /docs#<id>. The router changes
  // the URL but does not scroll, so do it once the section is in the DOM.
  useEffect(() => {
    const id = hash.replace(/^#/, '');
    if (!id) {
      window.scrollTo({ top: 0 });
      return;
    }
    const target = document.getElementById(decodeURIComponent(id));
    target?.scrollIntoView({ block: 'start' });
  }, [hash]);

  return (
    <div className={s.page}>
      <PageHeader title="Documentation" eyebrow="Help" actions={
          <button type="button" className={s.back} onClick={tour.start}>
            Take the tour
          </button>
        }>
        How to run a defensible performance test in Cribl Search, and the reasoning behind every
        readout. Start with the quick start or a tutorial; every threshold quoted below is read from the
        code that enforces it, so it cannot drift out of date.
      </PageHeader>

      <nav className={s.toc} aria-label="On this page" data-tour="docs-toc">
        {SECTIONS.map((section) => (
          <a key={section.id} href={`#${section.id}`}>
            {section.title}
          </a>
        ))}
      </nav>

      <section className={s.block} id="quickstart">
        <h2>Quick start</h2>
        <p>
          The app answers two questions: <b>how much faster is Lakehouse than Lake for my searches</b>,
          and <b>which Lakehouse engine size do I need</b>. The <Link to="/">Get started</Link> page
          checks your workspace is ready for both and links to each workflow. The sidebar is in the
          order you use it:
        </p>
        <ul>
          <li>
            <b>Measure</b> — <Link to="/lake-vs-lakehouse">Lake vs Lakehouse</Link> (one query, two
            datasets, interleaved), <Link to="/copy">Copy Lake to Lakehouse</Link> (put the same events in
            both first) and the <Link to="/workbench">Workbench</Link> (saved searches over fixed windows,
            on one or many engine sizes, or federated).
          </li>
          <li>
            <b>Results</b> — <Link to="/sessions">Sessions</Link> (every run, by named session),{' '}
            <Link to="/compare">Compare sizes</Link> (one search across sizes) and{' '}
            <Link to="/analysis">Analysis</Link> (is a difference real?).
          </li>
          <li>
            <b>Setup</b> — <Link to="/searches">Test searches</Link> and <Link to="/settings">Settings</Link>.
          </li>
        </ul>
        <p>
          New here? <button type="button" className={s.inlineButton} onClick={tour.start}>Take the tour</button>{' '}
          — it walks through each page in about a minute — then follow one of the tutorials below.
          Every page has a <b>Help</b> link at the top right that opens the matching section here.
        </p>
      </section>

      <section className={s.block} id="tutorial-h2h">
        <h2>Tutorial: Lake vs Lakehouse</h2>
        <p>Goal: a defensible &ldquo;Lakehouse is N× faster&rdquo; for one query, on identical data.</p>
        <ol>
          <li>
            <b>Copy the data.</b> Open <Link to="/copy">Copy Lake to Lakehouse</Link>. Pick the Lake
            dataset, keep the query as <code>dataset=&quot;…&quot;</code> or narrow it, choose a range
            (a few hours is plenty), and a Lakehouse dataset — new or existing. Start the copy and wait
            for both counts to match.
          </li>
          <li>
            <b>Open the comparison.</b> On the finished copy card, choose <i>Compare Lake vs Lakehouse</i>.
            The datasets and the copied range are filled in for you.
          </li>
          <li>
            <b>Type the query.</b> Pick a template — <i>Count events</i> is a good first run — or type
            your customer&rsquo;s query without the <code>dataset=</code> term.
          </li>
          <li>
            <b>Run.</b> Confirm the dialog. {RUNS_PER_SIDE} timed runs per side alternate Lake and
            Lakehouse, so neither gets the quieter moment. Progress shows as it goes.
          </li>
          <li>
            <b>Read the verdict.</b> The sentence under the results says whether the difference is
            significant and how large it is. Check that both sides returned the same events, then copy
            the Markdown table into your notes or deck.
          </li>
        </ol>
        <p className={s.note}>
          Already have the same data in both places? Skip step 1 and pick the datasets and range on{' '}
          <Link to="/lake-vs-lakehouse">Lake vs Lakehouse</Link> directly.
        </p>
      </section>

      <section className={s.block} id="tutorial-sizing">
        <h2>Tutorial: size an engine</h2>
        <p>Goal: the smallest Lakehouse engine size that meets a latency target for a set of searches.</p>
        <ol>
          <li>
            <b>Write the test cases.</b> In <Link to="/searches">Test searches</Link>, add the searches
            that matter — the whole KQL with <code>dataset=</code>, no time range. Tick up to {MAX_SELECTED}.
          </li>
          <li>
            <b>Check the windows.</b> <Link to="/settings">Settings</Link> holds the time windows each
            search runs over and the repetitions per window. The defaults are a reasonable start.
          </li>
          <li>
            <b>Sweep the sizes.</b> On the <Link to="/workbench">Workbench</Link>, choose Lakehouse, name
            the session, tick the sizes to sweep and run. The app resizes the engine between sizes, waits
            for it, then times every search on every window.
          </li>
          <li>
            <b>Compare.</b> <Link to="/compare">Compare sizes</Link> shows each search&rsquo;s median per
            size and the speedup over a baseline. <Link to="/analysis">Analysis</Link> tells you whether
            two sizes really differ, or whether the gap is noise.
          </li>
          <li>
            <b>Pick the knee.</b> The right size is usually where the next size up stops buying a
            significant speedup. Restore the engine to its original size when you are done.
          </li>
        </ol>
      </section>

      <section className={s.block} id="what">
        <h2>What this measures</h2>
        <p>
          The headline number is <b>total time</b>: <code>timeCompleted − timeCreated</code> as the
          search API reported it. That is start to finish from the server's point of view,{' '}
          <b>queue wait included</b>, because it is the wait a person actually experiences. It is
          read from the metadata line of the job results, not timed in the browser.
        </p>
        <p>It splits into two parts, both recorded next to it so a slow total can be attributed:</p>
        <ul>
          <li>
            <b>Queue</b> (<code>timeStarted − timeCreated</code>) — how long the job waited before
            the engine began. A large queue on a small engine is a concurrency finding, not a
            scan-speed one.
          </li>
          <li>
            <b>Engine</b> (<code>timeCompleted − timeStarted</code>) — execution only. This is the
            number to use when the question is engine capacity rather than end-to-end wait.
          </li>
        </ul>
        <p className={s.note}>
          Browser wall-clock time is also recorded, but it is never reported as the engine's cost —
          it includes network and iframe overhead that has nothing to do with Lakehouse.
        </p>
      </section>

      <section className={s.block} id="start">
        <h2>Running your first test</h2>
        <ol>
          <li>
            <b>
              <Link to="/searches">Test searches</Link>
            </b>{' '}
            — save the queries you want to time. Searches must carry <b>no time bounds</b>: the lab
            supplies earliest and latest per window, and a bound written into the query would
            override the very thing the experiment varies. You can measure up to {MAX_SELECTED} at
            once.
          </li>
          <li>
            <b>
              <Link to="/settings">Settings</Link>
            </b>{' '}
            — confirm the search worker group, choose the time windows and how many runs each gets,
            and tick the engine sizes to test (or leave them all unticked to measure the size the
            engine is on now).
          </li>
          <li>
            <b>
              <Link to="/workbench">Workbench</Link>
            </b>{' '}
            — name the session before you press run. A name is what makes a result citable later:{' '}
            <i>“before index tuning”</i> against <i>“after”</i> beats two timestamps.
          </li>
          <li>
            Run one window first to check the query returns what you expect, then run the full set.
            Each window does one <b>unmeasured warm-up</b> before its timed runs, so the first
            search's cold-start cost is not counted as the engine's speed.
          </li>
          <li>
            <b>
              <Link to="/sessions">Sessions</Link>
            </b>{' '}
            → <b>Results</b> for the numbers, <b>Analyse</b> for whether a difference is real,{' '}
            <b>Compare sizes</b> for the size-over-size table.
          </li>
        </ol>
      </section>

      <section className={s.block} id="windows">
        <h2>Time windows</h2>
        <p>
          A window is a span of data to search — the default set ramps from{' '}
          {DEFAULT_WINDOWS[0].label} to {DEFAULT_WINDOWS[DEFAULT_WINDOWS.length - 1].label}, roughly
          doubling, which is wide enough to show where a size stops scaling without taking all day.
          Edit, add or delete rows in <Link to="/settings">Settings</Link> (up to {MAX_WINDOWS}); the
          range builder can add daily windows from 1 to {MAX_SPAN_COUNT}, or stepped hour, week and
          month ranges. Weeks are seven days; months follow UTC calendar boundaries. The right ramp
          depends on the dataset, since a 14-day window cannot be measured against four days of
          retention and an hour does not stress a 14 TB/day engine.
        </p>
        <p>Two rules make the windows comparable, and both matter more than they look:</p>
        <ul>
          <li>
            <b>Bounds are absolute and resolved once per run.</b> Every window is converted to fixed
            epoch seconds against a single anchor captured at the start. A relative expression
            re-evaluated per search would mean repetitions either side of an hour boundary searched
            different data and then got averaged together as one sample.
          </li>
          <li>
            <b>Windows end at the last fully-elapsed hour or UTC day</b> (the “snap to” column), so a
            window never includes data still being ingested. Partially-written data is the most
            common reason two identical runs disagree on event count.
          </li>
        </ul>
        <p className={s.note}>
          A window's id is how its runs are recorded. Renaming or deleting an id leaves the runs
          already measured under it in the log but out of the comparison — Settings marks windows
          that have runs with ⚠ for exactly this reason. When you want the old numbers to stay
          comparable, add a new row instead of editing one.
        </p>
      </section>

      <section className={s.block} id="repetitions">
        <h2>Repetitions and the statistics they buy</h2>
        <p>
          Every window runs one warm-up plus N timed repetitions. N is set per window, because the
          windows do not cost the same: 20 runs of a 14-day window on a small engine can be an hour
          of wall clock where 20 runs of the 1-hour window is a couple of minutes.
        </p>
        <p>
          What you can honestly report is a function of N. A nearest-rank percentile over too few
          samples is <b>arithmetically identical to the maximum</b> — reporting it as “p95” would
          overstate what was measured, so the app withholds it instead:
        </p>
        <table className={s.table}>
          <thead>
            <tr>
              <th>Statistic</th>
              <th className={s.num}>Timed runs needed</th>
            </tr>
          </thead>
          <tbody>
            {floors.map((floor) => (
              <tr key={floor.label}>
                <td>{floor.label}</td>
                <td className={s.num}>{floor.needs}</td>
              </tr>
            ))}
            <tr>
              <td>Significance test (per size)</td>
              <td className={s.num}>{MIN_COMPARE_SAMPLES}</td>
            </tr>
          </tbody>
        </table>
        <p>
          Below the floor you get min, median and max — all values that were actually observed — and
          an <code>n too low</code> marker where the percentile would have been. The default of{' '}
          {P95_MIN_SAMPLES} repetitions exists because it is the smallest sample a p95 can be quoted
          from.
        </p>
        <p className={s.note}>
          Spread matters as much as the middle. A coefficient of variation above{' '}
          {Math.round(NOISY_CV * 100)}% means the runs disagreed with each other enough that a
          single median is a weak summary — usually noisy-neighbour load, a cache that warmed
          mid-series, or data still moving. Fix the conditions rather than averaging harder.
        </p>
      </section>

      <section className={s.block} id="sizes">
        <h2>Engine sizes and sweeps</h2>
        <p>
          A sweep measures the same matrix on several engine sizes in one unattended run, resizing
          between them. It always runs <b>smallest to largest</b>: not the cheapest order in
          resizes, but it establishes the cheap end first, discovers a broken query on Nano rather
          than many resizes into the largest size, and reads the same way every time. The table
          lists every size Cribl defines and who can set it.
        </p>
        <table className={s.table}>
          <thead>
            <tr>
              <th>Size</th>
              <th>Daily ingest limit</th>
              <th>Availability</th>
            </tr>
          </thead>
          <tbody>
            {TIERS.map((tier) => (
              <tr key={tier.id}>
                <td>{tier.label}</td>
                <td>{describeTier(tier.id)}</td>
                <td>
                  {tier.access === 'self' ? 'Self-service resize' : 'Set by Cribl support'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          4X-Large and above are deliberately absent: they are support-only upgrades, so offering
          them would put a step in the sweep that is certain to be rejected halfway through a
          multi-hour series.
        </p>
        <ul>
          <li>
            <b>A resize is never silent.</b> It changes live Lakehouse capacity — and the bill — for
            everything using that engine, not just this lab. The app confirms before the first one;
            one confirmation covers the planned series, and the dialog lists every size it will pass
            through.
          </li>
          <li>
            <b>Nothing is timed mid-resize.</b> A run starts only once the engine reports both the
            requested size <i>and</i> ready. Timing during a resize would attribute runs to a size
            that was not in place — a comparison that is silently wrong rather than visibly broken.
          </li>
          <li>
            <b>The original size is restored afterwards</b> by default, so a sweep that ends on the
            largest size does not leave capacity parked at the top until somebody notices.
          </li>
        </ul>
      </section>

      <section className={s.block} id="federated">
        <h2>Federated search</h2>
        <p>
          The workbench runs one of two tests, chosen at the top: <b>Lakehouse engine sizes</b>{' '}
          or <b>Federated search</b>. A federated test measures searches over data that stays
          where it is (S3, Azure Blob, GCS, Cribl Lake, Edge, API and Log Analytics datasets). Those
          searches run on Cribl Search&rsquo;s federated executors, not on a Lakehouse engine. In
          this mode the engine controls disappear, nothing is resized, and engine size plays no
          part in the figures.
        </p>
        <ol>
          <li>Choose <b>Federated search</b> at the top of the workbench.</li>
          <li>
            On each search under <b>Searches being timed</b>, pick the <b>Dataset</b> to test. The
            list groups your workspace&rsquo;s datasets by where they live: Lakehouse, then
            Federated by storage type (Amazon S3, Azure Blob Storage, Google Cloud Storage, Cribl
            Lake …).
          </li>
          <li>Pick a time window and press <b>Time</b>.</li>
        </ol>
        <p>
          On <b>Test searches</b>, each saved search is tagged Lakehouse or Federated from the
          dataset it names, and the list can be filtered to either kind. When writing a search,
          pick its dataset from the grouped <b>Dataset</b> list instead of typing it. The list
          follows the filter, so filtering to Federated offers only federated datasets.
        </p>
        <p>
          Federated search runs on two engines, <b>v1</b> and the newer <b>v2</b>. Each federated
          dataset and search is labelled with its version, and under Federated the list can be
          narrowed to v1 or v2. Built-in datasets that declare no version (Cribl Edge, the
          internal logs, <code>cribl_search_sample</code>) run on v1 according to their own job
          records, so they are labelled v1. The <b>Version</b> column in the results is not read
          from the catalog: it is what each run&rsquo;s job record says the server used.
        </p>
        <p>
          Changing a search&rsquo;s dataset edits the search, unless it already has measured runs.
          Then a copy named for the new dataset takes its place, and the original keeps its runs.
          Otherwise Analysis would pool timings from two datasets under one search.
        </p>
        <ul>
          <li>
            <b>The dataset decides where a search runs, not this app.</b> Nothing sent with a
            search says &ldquo;run this federated&rdquo;. So before a run, each selected search is
            sorted using the dataset catalog. A Lakehouse test runs only the searches over
            Lakehouse datasets, and a federated test runs only the searches over remote ones, so{' '}
            <b>Searches being timed</b> lists only the selected searches of the current type. Ones
            of the other type are hidden, and counted underneath. When none of the current type is
            selected, the card offers your saved searches of that type to choose from. Each
            search&rsquo;s Dataset list likewise offers only datasets of the current type. A search
            that names both kinds, a wildcard, or nothing the catalog knows runs in
            either test, and each run is filed by where the server says it executed.
          </li>
          <li>
            <b>The server&rsquo;s account files the run.</b> After every run the app reads the
            job record. If it reports federated compute (<code>v1</code>/<code>v2</code>), the
            run is filed under Federated. If it reports Lakehouse compute (<code>local</code>), the
            run is filed under the size the engine was on. A catalog that was wrong never puts a
            measurement in the wrong column, and the run&rsquo;s notes say when the filing differed
            from the plan.
          </li>
          <li>
            <b>Cost is recorded with time.</b> Federated searches are billed per CPU-second, so each
            run records <b>billable CPU</b>, the number of <b>executors</b> it fanned out to, the
            provider and compute version, and whether the cache was hit. Lakehouse runs report 0
            billable CPU, because Lakehouse is billed by engine size. Analysis can use billable
            CPU as its metric, so the significance test applies to cost as well as speed. Start-up
            costs money too: the S3 run that waited cost 60&nbsp;CPU-seconds, against about 20
            for each warm run after it.
          </li>
          <li>
            <b>Waiting for compute is measured, not hidden.</b> While a federated job runs, it
            reports how many compute nodes it is still waiting for. The count resets to zero once
            the job finishes, so the app samples it on every status check and records how long
            each run waited. That wait is the largest single source of federated variance: one
            measured S3 search took 29.5&nbsp;s on its first run and about 1.1&nbsp;s afterwards.
            The usual warm-up run absorbs most of it. In Analysis, <b>Compute wait</b> can exclude
            runs that waited, or show only them so you can measure start-up latency on purpose.
            The wait is sampled about twice a second, so a shorter wait can be missed. Lakehouse
            and compute v1 jobs do not report it, and the app records them as &ldquo;not
            reported&rdquo;, never as &ldquo;no wait&rdquo;.
          </li>
          <li>
            <b>Comparing Lakehouse with federated</b> takes two saved searches, one for each copy
            of the data (for example a Lakehouse dataset and the S3 bucket it was archived from).
            Analysis and Compare look at one search at a time, so link the two first: open either
            one on <b>Manage searches</b> and set its <b>Counterpart</b> to the other. Select both,
            then run one session as a Lakehouse test and one as a federated test. Each test
            runs only its half of the pair. In Analysis or Compare (all sessions), pick either
            search and leave <b>Include counterpart</b> on. The pair is then read as one case:
            each target&rsquo;s figures come from whichever search ran there, and the two are
            never blended. Set <b>Compare against</b> to Federated (or to a size) to get the
            head-to-head. If the two copies matched different numbers of events, both views say
            so, because then the two searches did different work and the timings aren&rsquo;t a
            like-for-like comparison.
          </li>
        </ul>
      </section>

      <section className={s.block} id="copy">
        <h2>Copy Lake to Lakehouse</h2>
        <p>
          Lake and Lakehouse can only be compared fairly when both hold the same events. The{' '}
          <Link to="/copy">Copy Lake to Lakehouse</Link> page puts them there: it copies the results
          of a search over Cribl Lake (or any federated dataset) into a Lakehouse dataset, then
          checks the copy by counting both sides.
        </p>
        <ol>
          <li>
            <b>What to copy.</b> Pick the source dataset and, if you like, add filters to the
            search. Choose the range in UTC and a chunk size ({CHUNK_HOURS.map((h) => (h === 24 ? '1 day' : `${h} h`)).join(', ')}).
            The range is copied one chunk per search, at most {MAX_CHUNKS} chunks, up to{' '}
            {MAX_CONCURRENCY} at a time.
          </li>
          <li>
            <b>Where to copy it.</b> An existing Lakehouse dataset, or a new one. A new dataset goes
            on an existing engine or on a new one, created at any self-service size from{' '}
            {CREATE_SIZES[0].label} to {CREATE_SIZES[CREATE_SIZES.length - 1].label}. 3XLarge to
            22XLarge engines are set up by Cribl support: ask for one, then copy into it as an
            existing engine.
          </li>
          <li>
            <b>Confirm.</b> The dialog lists every billable step before anything happens: the
            engine, the dataset, and the number of export searches.
          </li>
          <li>
            <b>Pair.</b> When the copy is checked, <b>Add as paired test searches</b> saves the
            source search and the same search pointed at the copy, set as each other&rsquo;s
            counterpart. Time the Lake one as a federated test and the Lakehouse one as a Lakehouse
            test, then read them together in <Link to="/analysis">Analysis</Link>.
          </li>
        </ol>
        <h3>How the copy works</h3>
        <ul>
          <li>
            Each chunk runs the source search with <code>| export to search &lt;dataset&gt;</code>{' '}
            appended, without <code>tee</code>. With <code>tee=true</code> Cribl caps a Lakehouse
            export at the results limit, and the copy would come up short without saying so.
          </li>
          <li>
            No fields are added to the copied events, so the Lakehouse copy has the same columns as
            the Lake data it is compared with.
          </li>
          <li>
            A new engine is waited for until it reports ready, for up to{' '}
            {ENGINE_READY_TIMEOUT_MS / 60_000} minutes. The app never resizes or deletes the engines
            it creates. Engines are billed by size, so delete one in Cribl when you are done.
          </li>
          <li>
            Afterwards the app counts the source search and the Lakehouse dataset over the same
            range. Lakehouse ingest takes a moment, so the Lakehouse side is counted until two
            readings agree, for up to {SETTLE_DEADLINE_MS / 60_000} minutes. If the totals differ,
            each chunk is counted on both sides and the ones that differ are marked.
          </li>
          <li>
            Each export search also reports how many events it wrote. That figure is shown per
            chunk under <b>Written</b> as a cross-check; the counts are what decide the result.
          </li>
          <li>
            When copying into an existing dataset, the events it already held over the range are
            counted first and left out of the check.
          </li>
        </ul>
        <h3>Stopping, resuming and retrying</h3>
        <p>
          A copy runs in the page, so leaving the page stops it. Its progress is saved, and{' '}
          <b>Resume</b> carries on with the chunks not yet copied. A chunk that failed or was
          stopped part-way may already have written some events, so it is never retried on its own.{' '}
          <b>Retry failed chunks</b> runs those again, and the check then shows any events written
          twice. If counts differ because ingest was still catching up, press <b>Check again</b>. The
          app keeps the last {MAX_COPIES} copies; <b>Remove record</b> forgets one without touching
          its dataset or engine.
        </p>
        <h3>Keeping the comparison fair</h3>
        <ul>
          <li>
            The copy is a snapshot. Lake keeps receiving data and the copy does not, so time windows
            must fall inside the copied range. The copy card warns when one of your windows does not.
          </li>
          <li>
            Copy raw events. A search that aggregates copies the summary rows, which is a different
            dataset from the one Lake holds.
          </li>
          <li>
            Permissions: creating an engine or dataset needs a role allowed to create them, and{' '}
            <code>export to search</code> needs the Search permission to export to a Lakehouse
            dataset. A refused step says so in the copy&rsquo;s log.
          </li>
        </ul>
      </section>

      <section className={s.block} id="h2h">
        <h2>Lake vs Lakehouse</h2>
        <p>
          The <Link to="/lake-vs-lakehouse">Lake vs Lakehouse</Link> page runs the same query on a
          Cribl Lake (or any federated) dataset and on a Lakehouse dataset, head to head. The workbench
          can time both too, but it measures every size first and Federated last, so the two sides are
          timed minutes or hours apart. This page interleaves them: every repetition runs both sides
          over the same absolute range, alternating which goes first, so neither side always gets the
          quieter moment or the warmer cache.
        </p>
        <ol>
          <li>
            <b>Session name.</b> Defaults to <i>Lake vs Lakehouse</i> plus the local date and time as{' '}
            <code>%Y%m%d%H%M</code>, for example <code>Lake vs Lakehouse 202612151430</code>. Edit it if
            you like.
          </li>
          <li>
            <b>Time range.</b> {RANGE_PRESETS.map((preset) => preset.label).join(', ')}, each ending at
            the last complete hour, or a custom range in UTC. When a copy between the two datasets you
            pick has finished, <i>Copied range</i> is offered and chosen: it is the one range where both
            sides are known to hold the same events. Each copy card on{' '}
            <Link to="/copy">Copy Lake to Lakehouse</Link> links here with its datasets and range filled in.
          </li>
          <li>
            <b>Datasets.</b> A federated dataset for the Lake side, a Lakehouse dataset for the other.
            The Lakehouse side runs on the engine its dataset is stored on, and the page shows which. It
            never resizes; to compare sizes, resize on the workbench (Nano to XXLarge) or have Cribl
            support set a larger size, then run again.
          </li>
          <li>
            <b>Query.</b> Typed once, without the <code>dataset=</code> term or a time range. The page
            runs it as <code>dataset=&quot;…&quot; | your query</code> on each side. The template
            buttons fill in a starting point — {QUERY_TEMPLATES.map((template) => template.label).join(', ')}.
          </li>
          <li>
            <b>Run.</b> {RUNS_PER_SIDE} timed runs per side, after one warm-up each that no statistic
            uses — enough for the significance test, which needs {MIN_COMPARE_SAMPLES}. The dialog
            lists the run count and that every Lake run is billed on CPU. Stop at any time; leaving the
            page stops it too. Completed runs are kept.
          </li>
        </ol>
        <p>
          Results, for the session you pick, open with a <b>verdict</b> — a headline (&ldquo;Lakehouse 5.8×
          faster&rdquo;, &ldquo;No clear difference&rdquo; or &ldquo;Not conclusive yet&rdquo;) and one sentence in plain
          time you can read to a customer — and a <b>strip chart</b> with one dot per timed run and a bar at
          each median, so a single slow run is visible rather than hidden in an average. Then the table:
        </p>
        <ul>
          <li>
            <b>Speedup</b> — the Lake median over the Lakehouse median. 6× means the Lakehouse search
            took a sixth of the time.
          </li>
          <li>
            <b>Shift</b> — the Hodges-Lehmann estimate of how much faster (−) or slower (+) the
            Lakehouse runs are, in seconds.
          </li>
          <li>
            <b>p</b> and <b>effect</b> — Mann-Whitney U and Cliff&rsquo;s delta, as on Analysis. A
            difference is called only when p &lt; {ALPHA} and the effect is more than negligible.
          </li>
          <li>
            <b>Events</b> — both sides&rsquo; event counts. If they differ the two searches are not
            reading the same data, and the verdict says so instead of naming a winner.
          </li>
          <li>
            <b>Lake CPU</b> — median billable CPU per Lake run: what the federated side costs, beside
            how long it takes.
          </li>
        </ul>
        <p>
          The runs go into the run log under the session name, so Sessions, Compare sizes and Analysis
          show them as well. The page does not add searches to Test searches. Copy the table as
          Markdown or CSV from the results card.
        </p>
      </section>

      <section className={s.block} id="results">
        <h2>Seeing what a search returned</h2>
        <p>
          Every run in <b>Every run</b> has a <b>View</b> button. It fetches the rows that run
          returned from the server (the first 100, up to 30 columns) and shows them with the total
          row count. <b>Copy rows (CSV)</b> puts them on the clipboard. The app stores no results
          itself, so the run history stays small. The server keeps a job&rsquo;s results for a
          while and then expires them, and the viewer then says so; re-run the search to see them
          again.
        </p>
      </section>

      <section className={s.block} id="sessions">
        <h2>Sessions and reading results</h2>
        <p>
          One session is one press of a run button: the selected searches × the chosen windows ×
          (warm-up + timed runs), across the selected sizes. It is the unit that has a name, and
          names are what make two sets of numbers comparable in a conversation.
        </p>
        <p>
          <Link to="/sessions">Sessions</Link> → <b>Results</b> gives one row per{' '}
          <b>search × window × engine size</b>. Never fewer dimensions than that: a median pooling
          two sizes or two windows is arithmetically fine and physically meaningless.
        </p>
        <ul>
          <li>
            <b>Runs</b> reads <code>done/asked-for</code>, in red when short, with <code>✕n</code>{' '}
            for failures. Failed runs are counted, never averaged in — a failure has no timing to
            contribute.
          </li>
          <li>
            <b>⚠ on the event count</b> means repetitions disagreed about how many events matched.
            The data moved underneath the measurement, so the timings are of different work.
          </li>
          <li>
            A <b>stopped</b> session — interrupted, or the tab was closed — keeps everything it
            measured. Its numbers are real; the set is partial. The coverage line says how partial,
            which is what lets you quote a complete cell from an incomplete session.
          </li>
        </ul>
        <p className={s.note}>
          The run log is capped at {MAX_RUNS.toLocaleString()} runs, newest kept. A session whose
          runs have aged out stays in the list with its name and notes — that reads honestly as a
          benchmark whose measurements have expired, rather than vanishing.
        </p>
      </section>

      <section className={s.block} id="analysis">
        <h2>Analysis: is the difference real?</h2>
        <p>
          Two medians differing is not a finding. <Link to="/analysis">Analysis</Link> tests whether
          the difference survives the noise, using methods that assume nothing about the shape of
          the distribution — latency is right-skewed with a hard floor and an open tail, so
          normality is never assumed anywhere in this app.
        </p>
        <ul>
          <li>
            <b>Mann-Whitney U</b> for significance, with tie and continuity correction. It refuses
            to report a p-value below {MIN_COMPARE_SAMPLES} timed runs per side rather than
            producing one the sample cannot support.
          </li>
          <li>
            <b>Hodges-Lehmann</b> for the shift in milliseconds — “how much faster”, as a median of
            pairwise differences rather than a difference of medians.
          </li>
          <li>
            <b>Cliff's delta</b> for effect size: the probability a run on one size beats a run on
            the other, which is scale-free and reads well to a non-statistician.
          </li>
          <li>
            <b>A budget verdict</b> of pass, fail, or <b>unknown</b>. Unknown never collapses into
            fail: a sample too small to support the chosen percentile has not missed the budget, it
            has failed to test it.
          </li>
        </ul>
      </section>

      <section className={s.block} id="defensible">
        <h2>Before you show a customer</h2>
        <p>Five things to check. Each corresponds to a warning the app will already show you:</p>
        <ol>
          <li>
            <b>One query, one dataset.</b> Mixed query revisions or datasets in the same comparison
            make the table meaningless. Compare flags both.
          </li>
          <li>
            <b>Equal, sufficient samples.</b> Cells short of their repetition count rest on thinner
            evidence than the rest of the table. Say so, or re-run them.
          </li>
          <li>
            <b>Stable event counts.</b> If the count moved between repetitions, the runs did
            different amounts of work.
          </li>
          <li>
            <b>Percentiles you earned.</b> If p95 shows as <code>n too low</code>, quote the median
            and the range instead — do not substitute the maximum.
          </li>
          <li>
            <b>State the conditions.</b> Export with the provenance header (it carries the dataset,
            search group, engine size, window bounds and your session notes). A table without its
            conditions stops being interpretable within about a week.
          </li>
        </ol>
      </section>

      <section className={s.block} id="limits">
        <h2>What this app will not tell you</h2>
        <ul>
          <li>
            <b>Cache state.</b> The app cannot observe or control Lakehouse caching. The cache field
            in Settings is an unverified operator annotation and stays <i>Unknown</i> unless you set
            the state yourself — it is a label on your evidence, not a measurement.
          </li>
          <li>
            <b>Credit cost per search.</b> Deliberately not computed. Lakehouse billing is the
            engine size tier plus retained storage; individual searches over Lakehouse data do not
            carry a per-search charge, so a “credits for this search” figure would be invented
            rather than measured. Size and storage questions belong in the FinOps Center, where the
            org's actual rates are.
          </li>
          <li>
            <b>Bytes scanned.</b> Not exposed by the job metadata this app reads, so cost-per-byte
            cannot be derived. Event count is the volume measure available.
          </li>
          <li>
            <b>Anything about other workloads.</b> Timings reflect the engine as it was, including
            whatever else was running on it. That is a feature for a realism question and a
            confound for a capacity one — run when the org is quiet if the claim is about capacity.
          </li>
        </ul>
      </section>

      <section className={s.block} id="trouble">
        <h2>Troubleshooting</h2>
        <dl className={s.faq}>
          <dt>The engine list is empty.</dt>
          <dd>
            Almost always the wrong search worker group in <Link to="/settings">Settings</Link>. Both
            the search jobs and the engine inventory are read through that group —{' '}
            <code>default_search</code> in a stock Cribl Cloud org.
          </dd>

          <dt>A resize was rejected.</dt>
          <dd>
            The app only resizes between the self-service sizes, Nano to XXLarge, and disables the
            button (hover for the reason) for anything else. 3XLarge to 22XLarge are set by Cribl
            support, and an engine on 3XLarge or larger can&rsquo;t be resized below 3XLarge. A
            rejection that still gets through is reported with the control plane&rsquo;s message.
          </dd>

          <dt>Copy to clipboard did nothing.</dt>
          <dd>
            The app runs in a sandboxed iframe: clipboard access needs a recent click in the page,
            and file downloads are blocked outright. Click the page, then copy again. Every export is
            clipboard-based for this reason.
          </dd>

          <dt>A run failed with no obvious cause.</dt>
          <dd>
            Check the query in Cribl Search directly. A few KQL constructs crash in complex
            pipelines — an inline <code>(?i)</code> regex flag, and{' '}
            <code>summarize → summarize max(iff(...))</code> over real rows — and the failure surfaces
            here as an errored run.
          </dd>

          <dt>The numbers moved and nothing changed.</dt>
          <dd>
            Check the event counts first, then the coefficient of variation. Data still being
            ingested, another workload on the engine, or a cache that warmed mid-series all show up
            as spread rather than as a shifted median.
          </dd>
        </dl>
      </section>

      <section className={s.block} id="glossary">
        <h2>Glossary</h2>
        <dl className={s.faq}>
          <dt>Lake (federated) search</dt>
          <dd>A search that reads data where it lies — Cribl Lake, S3, Azure Blob, GCS — and is billed on CPU.</dd>
          <dt>Lakehouse</dt>
          <dd>Data copied into a Cribl Lakehouse engine, which keeps it indexed for fast search. Billed by engine size.</dd>
          <dt>Engine size</dt>
          <dd>The capacity of a Lakehouse engine, Nano to 22XLarge. Nano to XXLarge are self-service; larger sizes are set by Cribl support.</dd>
          <dt>Session</dt>
          <dd>One named run of the workbench or of Lake vs Lakehouse. Results are grouped, compared and exported by session.</dd>
          <dt>Window</dt>
          <dd>A fixed absolute time range a search runs over, so every repetition reads exactly the same events.</dd>
          <dt>Warm-up run</dt>
          <dd>The first run of each search and window. It fills caches and is never used in a statistic.</dd>
          <dt>Median / p95</dt>
          <dd>The middle run time, and the time 95% of runs beat. A p95 is withheld until there are enough runs to support it.</dd>
          <dt>Speedup</dt>
          <dd>Baseline median ÷ candidate median. 3.0× means the candidate took a third of the time.</dd>
          <dt>p-value</dt>
          <dd>From the Mann-Whitney U test: how likely a difference this large is if the two sides were really the same. Below {ALPHA} counts as significant.</dd>
          <dt>Effect size (Cliff&rsquo;s delta)</dt>
          <dd>How often a run on one side beats a run on the other, from −1 to 1. Negligible, small, medium or large.</dd>
          <dt>Shift (Hodges-Lehmann)</dt>
          <dd>The typical difference in seconds between a run on each side — robust to the odd slow run.</dd>
          <dt>CV (coefficient of variation)</dt>
          <dd>Spread ÷ mean. Above {Math.round(NOISY_CV * 100)}% the runs are noisy and the result deserves a second look.</dd>
        </dl>
      </section>

      <p className={s.footer}>
        Cribl's own documentation for the products this lab drives:{' '}
        <code>docs.cribl.io/lakehouse</code>, <code>docs.cribl.io/search</code>, and the FinOps
        Center for credit and storage figures. Addresses rather than links — this sandboxed iframe
        blocks popups, so a dead link would be worse than an address you can copy.
      </p>
    </div>
  );
}
