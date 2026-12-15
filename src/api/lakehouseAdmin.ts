/**
 * The Cribl calls the Lake → Lakehouse copy makes, bound to one search group.
 *
 * Kept apart from lakeCopy.ts so that module stays pure and testable against
 * fakes. Request shapes follow the Search Splitter app, which creates engines
 * and Lakehouse datasets the same way:
 *
 *   - `POST /m/<group>/search/local_search/engines` `{ id, tierSize, description }`
 *   - `POST /m/<group>/search/datasets`
 *     `{ id, provider: 'lakehouse', type: 'cribl_search', engine, retentionPeriod, description }`
 *
 * Cribl answers a duplicate with 409, or with 400 and "already exists", so both
 * read as "it is already there" rather than as a failure.
 */

import { apiUrl } from './cribl';
import type { CopyDeps, EngineInfo, SearchOutcome } from './lakeCopy';
import { runTimedQuery, searchBase } from './perfRun';

function url(group: string, path: string): string {
  return `${apiUrl().replace(/\/$/, '')}${searchBase(group)}${path}`;
}

async function post(group: string, path: string, body: unknown, what: string): Promise<boolean> {
  const response = await fetch(url(group, path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.status === 409) return false;
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    if (response.status === 400 && /already exists/i.test(text)) return false;
    if (response.status === 403) {
      throw new Error(`Creating the ${what} was refused (403). Your Cribl role needs permission to create it; see Documentation → Copy Lake to Lakehouse.`);
    }
    throw new Error(`Creating the ${what} failed (${response.status}): ${text.slice(0, 300)}`);
  }
  return true;
}

export async function listEngines(group: string, signal?: AbortSignal): Promise<EngineInfo[]> {
  const response = await fetch(url(group, '/local_search/engines?offset=0&limit=50'), { signal });
  if (!response.ok) throw new Error(`Engine inventory failed (${response.status})`);
  const body = (await response.json()) as { items?: Record<string, unknown>[] };
  return (body.items ?? [])
    .filter((item) => typeof item.id === 'string')
    .map((item) => ({
      id: String(item.id),
      tierSize: typeof item.tierSize === 'string' ? item.tierSize : undefined,
      status: typeof item.status === 'string' ? item.status.toLowerCase() : undefined,
    }));
}

export function criblCopyDeps(group: string, update: CopyDeps['update']): CopyDeps {
  return {
    listEngines: (signal) => listEngines(group, signal),
    createEngine: (id, tierSize, description) =>
      post(group, '/local_search/engines', { id, tierSize, description }, `engine ${id}`),
    createDataset: (id, engine, retentionDays, description) =>
      post(
        group,
        '/datasets',
        { id, provider: 'lakehouse', type: 'cribl_search', engine, retentionPeriod: retentionDays, description },
        `dataset ${id}`,
      ),
    async runSearch(query, earliestSec, latestSec, timeoutMs, signal): Promise<SearchOutcome> {
      const run = await runTimedQuery(query, { earliestSec, latestSec, sampleRows: 5, timeoutMs, searchGroup: group, signal });
      return { jobId: run.jobId, rows: run.rows };
    },
    update,
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('Stopped'));
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('Stopped'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    now: () => Date.now(),
  };
}
