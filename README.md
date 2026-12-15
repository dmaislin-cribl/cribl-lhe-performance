# Cribl Performance Testing

Measure how long your Cribl Search searches really take, on Lakehouse engine sizes and on federated search over remote data, with figures you can defend in front of a customer.

## Summary

Cribl Performance Testing is a Cribl Search app for repeatable search benchmarks. It runs your own saved searches over fixed time windows, several times each, and reports how long each one took start to finish, using the server's own clock. It helps you choose a Lakehouse engine size, see what a federated search over S3, Azure Blob, GCS or Cribl Lake costs in time and CPU, and compare the two on the same data. It can also copy data from Cribl Lake into a Lakehouse dataset, creating the engine and dataset if you need them, so both sides of a comparison hold the same events.

## What This App Does

* Primary purpose: repeatable, server-timed performance tests of Cribl Search searches.
* Key capabilities:
  * **Two test types.** *Lakehouse engine sizes* times searches over Lakehouse datasets on one or more engine sizes, resizing between them only after you confirm. *Federated search* times searches over remote data on the federated executors. No engine is used or resized.
  * **Pick the dataset per search,** from a list grouped by where the data lives: Lakehouse, then Federated by storage type (Amazon S3, Azure Blob Storage, Google Cloud Storage, Cribl Lake, Cribl Edge, HTTP API …).
  * **Copy Lake to Lakehouse.** Copy the results of a search over Cribl Lake (or any federated dataset) into a Lakehouse dataset, in time chunks, with `export to search`. The app can create the Lakehouse engine (any self-service size, Nano to XXLarge) and the dataset first, checks the copy by counting both sides, and turns the result into a pair of test searches.
  * **Lake vs Lakehouse.** Type one query and time it on a Cribl Lake dataset and a Lakehouse dataset head to head: interleaved runs over one time range, such as the range a copy wrote. You get the speedup, a significance test, an event-count check that both sides read the same data, and the Lake side's billable CPU.
  * **Server-side timings.** Every run records the total time, split into queue wait and execution. Federated runs also record billable CPU-seconds, executor fan-out, and how long the run waited for compute to start.
  * **Statistics that don't overstate.** Medians, percentiles only once the sample supports them, confidence intervals, and a significance test between sizes, or between Lakehouse and federated.
  * **See what each search returned.** Any recorded run can show the rows its search returned, fetched from the server on demand.
  * **Federated v1 and v2.** Every federated dataset and search is labelled with the search engine version it runs on, the list filters by version, and each run records the version the server actually used.
  * **Named sessions and exports.** Every run session is named and kept. Results copy to the clipboard as CSV or Markdown, with the build and query provenance attached.
* Intended users:
  * Solutions engineers and platform owners sizing or validating Cribl Search.
  * Anyone who needs before-and-after numbers for a configuration change.
* Works with:
  * Cribl Search on Cribl.Cloud: Lakehouse engines and federated datasets.

## When To Use This App

* Choosing a Lakehouse engine size: measure the same searches on several sizes and see whether the difference is real.
* Pricing a federated search: how long a search over S3 or Azure Blob takes, and how many billable CPU-seconds it uses.
* Comparing Lakehouse with federated on the same data: for example a Lakehouse dataset against the S3 bucket it was archived from.
* Comparing Cribl Lake with Lakehouse when the data is only in Lake so far: copy a range into Lakehouse from inside the app, then time both.
* Checking that a change helped: run the same session before and after, and compare.

## Before You Install

* Required Cribl product or deployment type: Cribl Search on Cribl.Cloud.
* Required permissions or roles: users need permission to run searches. Engine-size tests also need permission to read and resize Lakehouse engines. Copying Lake to Lakehouse needs permission to export to a Lakehouse dataset, plus permission to create engines and datasets if you want the app to create them. See [Permissions](#permissions).
* Required external systems or APIs: none.
* Required configuration values: none. You add your own test searches after install.
* Known limits or prerequisites:
  * Engine-size tests resize a live Lakehouse engine. That changes capacity and billing for everything using that engine, so the app always asks first and can restore the original size afterwards.
  * Copying Lake to Lakehouse can create a Lakehouse engine, which is billed by size from the moment it exists. The app asks first and never deletes engines, so delete it in Cribl when you are done.
  * Engine sizes run from Nano to 22XLarge. Nano to XXLarge are self-service, and the app can resize and create engines at them. 3XLarge to 22XLarge are set by Cribl support: ask support to put an engine on one, and the app measures it where it is but never resizes to or from it. An engine on 3XLarge or larger can't be resized back below 3XLarge.

## Installation

There are three ways to install. All of them install the same package.

| Option | When to use it | What you need |
|---|---|---|
| 1. Import from Git | Cribl can reach GitHub, and you want to upgrade from one fixed address | The `cribl-lhe-performance-app` repository URL |
| 2. Import from URL | Cribl can reach GitHub, and you want one exact version | The release `.tgz` link |
| 3. Import from file | Cribl can't reach GitHub | The release `.tgz`, downloaded |

### Option 1: Import from Git

In Cribl, go to **Apps**, choose **Add App → Import from Git**, and paste:

```
https://github.com/dmaislin-cribl/cribl-lhe-performance-app
```

Leave the branch or tag empty. [cribl-lhe-performance-app](https://github.com/dmaislin-cribl/cribl-lhe-performance-app) holds only the packaged app and is updated with every release, so it always has the latest version. Don't use this repository, `cribl-lhe-performance`: it holds the source code, which Cribl can't install ("App is missing static/index.html").

### Option 2: Import from URL

1. Open the [Releases](https://github.com/dmaislin-cribl/cribl-lhe-performance/releases) page.
2. Under **Assets** of the version you want, copy the link to `cribl-lhe-performance-<version>.tgz`.
3. In Cribl, go to **Apps**, choose **Import from URL**, and paste it.

### Option 3: Import from file

1. Download `cribl-lhe-performance-<version>.tgz` from the [Releases](https://github.com/dmaislin-cribl/cribl-lhe-performance/releases) page.
2. In Cribl, go to **Apps** and choose **Import from file**.
3. Upload the `.tgz`.

With every option, review the declared permissions, complete the install, and share the app with the users who should run it.

### Upgrading

* **Import from Git:** upgrade from the same `cribl-lhe-performance-app` URL.
* **Import from URL or file:** import the newer `.tgz` over the installed app.

Settings, test searches, run history and copy records are kept in the app's KV store, so they survive an upgrade.

## Configuration

Nothing is required before first use. Everything below has a working default and is changed in the app.

| Setting | Required | Description | Example | Scope |
|---|---|---|---|---|
| Test searches | Yes, before running | The searches to measure: complete KQL with its `dataset=` term and no time bounds. The app ships with none on purpose. | `dataset="criblcoffee_pos" \| summarize c=count()` | Shared (per app) |
| Test type | No | *Lakehouse engine sizes* or *Federated search*. | Federated search | Shared |
| Time windows | No | The time ranges every search is measured over. Defaults to eight, from 1 hour to 14 days. | T1 · 1 hour | Shared |
| Repetitions | No | Timed runs per search per window, plus one warm-up. Defaults to 20, which is the smallest sample a p95 can be quoted from. | 20 | Shared |
| Engine sizes to test | No | Sizes a Lakehouse test sweeps. Leave empty to measure only the size the engine is on now, without resizing. | XSmall, Medium | Shared |
| Search worker group | No | Worker group the searches run in. | `default_search` | Shared |
| Acceptance budget | No | A time a percentile must stay under, graded pass or fail in Analysis. | p95 ≤ 5 s | Shared |

## How To Use

### Finding your way around
The app opens on **Get started**: three workflow cards, a live readiness checklist for your workspace (Search reachable, Lake data, a Lakehouse dataset, engines, saved searches, a first measurement — each with a link to fix it), and your recent sessions. On first visit it offers a one-minute guided **tour**; replay it any time from **Take the tour** at the bottom of the sidebar.

The sidebar is grouped in the order you use it:

* **Measure** — **Lake vs Lakehouse**, **Copy Lake to Lakehouse** and the **Workbench** (saved searches over fixed windows, on engine sizes or federated).
* **Results** — **Sessions**, **Compare sizes** and **Analysis**.
* **Setup** — **Test searches** and **Settings**.

Every page opens with a one-line explanation and a **Help** link to the matching section of **Documentation**, which also has a quick start, two step-by-step tutorials (Lake vs Lakehouse, sizing an engine) and a glossary.

### Typical Workflow (Workbench)
1. Open **Test searches** and add the searches you want to measure. Each is tagged Lakehouse or Federated, the list filters by kind, and the editor's **Dataset** list offers your workspace's datasets grouped by where they live.
2. On the **Workbench**, choose a test type: **Lakehouse engine sizes** or **Federated search**.
3. On each search, pick the **Dataset** to test. For a federated test, choose one under a "Federated" group.
4. Pick a time window, or press **All windows**, and press **Time**.
5. Read the timings on the workbench, and press **View** on any run to see the rows it returned. Then open **Analysis** to see whether differences are real and **Compare** for every window side by side.

### First-Run Checklist
* Add at least one test search, and tick it to include it in the next session.
* Choose the test type first. *Searches being timed* then lists only the selected searches of that type, and each search's Dataset list only that type's datasets. If none of that type is selected, the card offers your saved ones to pick from.
* Run one window with a few repetitions first to check the search, then the full set.

### Comparing Lakehouse with federated
1. Save two searches, one for each copy of the data, and set each one's **Counterpart** to the other in **Test searches**.
2. Run one session as a Lakehouse test and one as a federated test.
3. In **Analysis**, pick either search, keep **Include counterpart** on, and set **Compare against** to Federated.

### Comparing Cribl Lake with Lakehouse on the same data
If the same events are already on both sides, skip to step 4. Otherwise, copy them first:

1. Open **Copy Lake to Lakehouse**. Pick the Lake dataset, add any filters to the search, and choose the range (UTC) and chunk size. The copy is a snapshot: data that arrives in Lake later isn't copied.
2. Choose the destination: an existing Lakehouse dataset, or a new one on an existing or new engine.
3. Press **Copy…**, read the list of what will be created and run, and press **Start copy**. Stay on the page while it runs. Leaving stops the copy, and **Resume** carries on later. When the card says **Copied and checked**, press **Compare Lake vs Lakehouse** on it.
4. On **Lake vs Lakehouse**, fill in the form from the top:
   * **Session name**: defaults to `Lake vs Lakehouse` plus the local time as `%Y%m%d%H%M`, for example `Lake vs Lakehouse 202612151430`.
   * **Time range**: the last hour, 4 hours, 24 hours or 7 days (each ending at the last complete hour), a custom UTC range, or **Copied range** when a copy between the two datasets exists.
   * **Lake (federated) dataset** and **Lakehouse dataset**. The Lakehouse side runs on the engine its dataset is stored on, and the page shows which.
   * **Query**: typed once, without the dataset term or a time range, or start from a template (Count events, Events over time, Top values, Filter and count, Raw events). It runs as `dataset="…" | your query` on each side.
5. Press **Run**, and confirm. Each side gets one warm-up and 10 timed runs, and each repetition alternates which side goes first. A progress bar shows how far it has got.
6. Read the verdict: a headline such as *Lakehouse 5.8× faster*, *No clear difference* or *Not conclusive yet*, one plain-language sentence, and a chart with a dot per run. Below it, the table: speedup, how much faster or slower in seconds, the p-value and effect size, whether both sides returned the same events, and the Lake side's billable CPU. **Copy as Markdown** or **Copy as CSV** to share it.

The runs also land in **Sessions**, **Compare sizes** and **Analysis**. To compare engine sizes, resize the engine on the workbench (Nano to XXLarge), or have Cribl support set a larger size, and run the comparison again.

## Permissions

The app runs in **Open** API access mode (strict mode off). It acts with the permissions of the user who opens it, plus the grants declared in `policies.yml` for users an admin has shared the app with. A user without permission to resize engines can still run federated tests, and Lakehouse tests on the engine's current size.

### Cribl API Endpoints Used

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/v1/m/{group}/search/jobs` | Starts each timed search. |
| GET | `/api/v1/m/{group}/search/jobs` | Reads each finished job's billable CPU and executor counts, which only the job list reports. |
| GET | `/api/v1/m/{group}/search/jobs/{id}` | Polls a running job for its status and compute-node wait. |
| GET | `/api/v1/m/{group}/search/jobs/{id}/results` | Reads the server's own timings and event count. |
| DELETE | `/api/v1/m/{group}/search/jobs/{id}` | Cancels a job when a session is stopped. |
| GET | `/api/v1/m/{group}/search/datasets` | Reads the dataset catalog for the dataset picker and to tell Lakehouse from federated searches. |
| GET | `/api/v1/m/{group}/search/local_search/engines` | Reads Lakehouse engine sizes and status. |
| PATCH | `/api/v1/m/{group}/search/local_search/engines/{id}` | Resizes an engine, only after you confirm in the app. |
| POST | `/api/v1/m/{group}/search/local_search/engines` | Copy Lake to Lakehouse: creates a Lakehouse engine, only when you choose a new engine and confirm. Never deletes one. |
| POST | `/api/v1/m/{group}/search/datasets` | Copy Lake to Lakehouse: creates the Lakehouse dataset, only after you confirm. Never edits or deletes one. |
| GET | `/api/v1/m/{group}/search/srr/exportToSearchEngine` | The permission Cribl checks before `export to search`, which each copy search ends with. |

## External API Access

### Default Configuration
* `default/proxies.yml`: empty. The app calls no external services.
* `default/policies.yml`: the Cribl Search endpoints listed above.

### External Endpoints
None. The app talks only to the Cribl Search API of the workspace it is installed in.

## Data And Storage

* Search results are not stored: **View** fetches them from the server when asked, and they are available only as long as the server keeps the job's results.
* The app keeps five records in its app-scoped KV store: `settings` (configuration), `searches` (the test-search library), `runs` (run history and named sessions), `lakeCopies` (the last 20 Lake-to-Lakehouse copies and their progress) and `ui` (whether you have seen the tour).
* Copied data lives in the Lakehouse dataset you chose, under that dataset's retention. Removing a copy record in the app does not delete the dataset, its data or its engine.
* Data is shared by everyone who uses the app in the workspace.
* Run history is capped at the most recent 2,000 runs.
* Nothing is stored outside the workspace. Exports go to your clipboard only.

## Support

### Internal Only
This app is built by Cribl Solutions Engineering for performance testing, demos and proofs of value. It is not a generally supported production app. For questions or problems, contact the maintainer, David Maislin, or open an issue on the app's GitHub repository.

## Known Limitations

* Compute-wait time is sampled about twice a second, so a shorter wait can be missed. Compute v1 federated datasets do not report it at all; their runs show it as "not reported".
* Engine-size API identifiers come from Cribl's own size list. Nano and Micro are sent as `3xsmall` and `2xsmall`. The app only resizes or creates engines at Nano to XXLarge. 3XLarge to 22XLarge are set by Cribl support; an engine already on one is listed and measured, never resized.
* Lake vs Lakehouse runs in the browser page too. Leaving it stops the run; completed runs are kept.
* A Lake-to-Lakehouse copy runs in the browser page. Leaving the page stops it; its progress is saved and **Resume** continues. A chunk that failed part-way may have written some events, so it is only retried when you ask, and the count check then shows any duplicates.
* The copy is a snapshot of the range you chose. Data that arrives in Lake later is not copied.
* A search over a wildcard or several datasets can't be classified up front. It runs in either test, and each run is filed by where the server says it executed.

## Troubleshooting

### The App Opens But Some Features Do Not Work
Possible causes:
* Missing permissions: resizing needs engine write access, and searching needs search access.
* No test searches yet, or none selected.
* No search of the current test type is selected. The workbench offers your saved searches of that type, or you can add one in **Test searches**.

### A Lake-to-Lakehouse Copy Fails Or Counts Differ
* **Creating the engine or dataset was refused (403):** your role can't create them. Ask an admin, or choose an existing engine or dataset.
* **"Not allowed to export data to lakehouse engine dataset":** your role lacks the Search permission to export to a Lakehouse dataset.
* **The new engine stays provisioning:** the copy waits up to 60 minutes, then stops. Press **Resume** once Cribl shows the engine as ready.
* **Counts differ just after the copy:** Lakehouse ingest may still be catching up. Press **Check again** after a few minutes. If a chunk is still short, open **Details**: the chunks that differ are highlighted, and **Retry failed chunks** reruns any that failed.

### The App Cannot Connect To An API Or Service
Check:
* That the search worker group in Settings exists in this workspace.
* That your user can run searches in Cribl Search directly.

### The App Works Locally But Not In Cribl
Check:
* The installed version, shown next to the app's title, matches the one you expect.
* The app's API access mode on its Permissions tab.

## Releasing

Releases are cut from this repository by pushing a `vX.Y.Z` tag. See `CLAUDE.md` for the pre-tag checks. The **Release** workflow builds and attests the `.tgz`, publishes the GitHub Release, and refreshes [cribl-lhe-performance-app](https://github.com/dmaislin-cribl/cribl-lhe-performance-app) with the unpacked package and this README, which is the repository Import from Git reads. That last step needs the `APP_REPO_TOKEN` secret: a fine-grained token with Contents read and write on `cribl-lhe-performance-app` only. Without it, the step is skipped with a warning. To refresh the app repository by hand:

```bash
V=X.Y.Z
git clone git@github.com:dmaislin-cribl/cribl-lhe-performance-app.git /tmp/lhe-app
find /tmp/lhe-app -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
tar -xzf build/cribl-lhe-performance-$V.tgz -C /tmp/lhe-app
cp README.md /tmp/lhe-app/README.md
cd /tmp/lhe-app && git add -A && git commit -m "Cribl Performance Testing $V" && git push origin HEAD:main
```
