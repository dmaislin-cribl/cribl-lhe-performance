/**
 * The guided tour: an ordered walk through the app, one highlighted element per
 * step, moving between pages as it goes.
 *
 * Steps point at elements by `data-tour` attribute rather than by class or id,
 * so restyling a page cannot silently break the tour — and `tour.test.ts`
 * checks every target is actually present in the source. A step whose target is
 * not on screen still shows, centred, so the tour never stalls.
 *
 * Whether the tour has been seen is kept in the app's KV store (key `ui`), so it
 * is offered once per workspace user rather than once per browser.
 */

import { kvGet, kvPut } from './kv';

export interface TourStep {
  id: string;
  /** Route the step is shown on; the tour navigates there first. */
  route: string;
  /** `data-tour` value of the element to highlight. */
  target: string;
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    route: '/',
    target: 'home-workflows',
    title: 'Start from what you want to find out',
    body: 'Pick a goal here: compare Cribl Lake with Lakehouse, size a Lakehouse engine, or time federated search. Each card walks you to the right page with the right test selected.',
  },
  {
    id: 'checklist',
    route: '/',
    target: 'home-checklist',
    title: 'Check the workspace is ready',
    body: 'This list is read live: datasets and engines the app can see, the searches you have saved, and whether anything has been measured yet. Anything missing links straight to where you fix it.',
  },
  {
    id: 'nav-measure',
    route: '/',
    target: 'nav-measure',
    title: 'Measure',
    body: 'The three ways to take measurements. Lake vs Lakehouse times one query on both stores. Copy Lake to Lakehouse puts the same events on both sides first. The workbench times saved searches on engine sizes or on federated search.',
  },
  {
    id: 'h2h-setup',
    route: '/lake-vs-lakehouse',
    target: 'h2h-form',
    title: 'Lake vs Lakehouse, top to bottom',
    body: 'Name the session, choose a time range, pick a Lake dataset and a Lakehouse dataset, and type the query once. Run takes care of the rest: a warm-up and ten timed runs per side, interleaved so neither side gets the quieter moment.',
  },
  {
    id: 'h2h-results',
    route: '/lake-vs-lakehouse',
    target: 'h2h-results',
    title: 'Read the verdict',
    body: 'Results lead with one plain sentence — which side was faster, by how much, and whether the difference is real — then the chart of every run and the statistics behind it. Copy it as Markdown or CSV for a report.',
  },
  {
    id: 'copy',
    route: '/copy',
    target: 'copy-form',
    title: 'Same events on both sides',
    body: 'A comparison is only fair when both stores hold the same data. This copies a Lake search into a Lakehouse dataset in chunks, creating the engine and dataset if you ask, and checks the copy by counting both sides.',
  },
  {
    id: 'workbench',
    route: '/workbench',
    target: 'workbench-mode',
    title: 'The workbench',
    body: 'For deeper studies: time up to three saved searches across several time windows, on one or more Lakehouse engine sizes, or on federated search. Every run is recorded with its query and provenance.',
  },
  {
    id: 'results',
    route: '/sessions',
    target: 'nav-results',
    title: 'Results live here',
    body: 'Sessions lists every named run. Compare sizes puts engine sizes side by side. Analysis tells you whether a difference is real or noise, and refuses to quote a statistic the sample cannot support.',
  },
  {
    id: 'help',
    route: '/docs',
    target: 'docs-toc',
    title: 'Help is one click away',
    body: 'Every page has a Help button that opens its section here, including tutorials, a glossary of every statistic, and troubleshooting. You can replay this tour from the sidebar at any time.',
  },
];

/** Index of the next step in `direction`, or null past either end. */
export function stepAfter(index: number, direction: 1 | -1, count = TOUR_STEPS.length): number | null {
  const next = index + direction;
  return next < 0 || next >= count ? null : next;
}

/**
 * Where to put the popover beside a highlighted rectangle: below it when there
 * is room, else above, else beside — clamped inside the viewport so it is never
 * cut off. Null `rect` centres it.
 */
export function placePopover(
  rect: { top: number; left: number; width: number; height: number } | null,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 12,
): { top: number; left: number } {
  const clampLeft = (left: number) => Math.max(gap, Math.min(left, viewport.width - size.width - gap));
  const clampTop = (top: number) => Math.max(gap, Math.min(top, viewport.height - size.height - gap));
  if (!rect) {
    return { top: clampTop((viewport.height - size.height) / 2), left: clampLeft((viewport.width - size.width) / 2) };
  }
  const below = rect.top + rect.height + gap;
  if (below + size.height <= viewport.height - gap) return { top: below, left: clampLeft(rect.left) };
  const above = rect.top - gap - size.height;
  if (above >= gap) return { top: above, left: clampLeft(rect.left) };
  const right = rect.left + rect.width + gap;
  if (right + size.width <= viewport.width - gap) return { top: clampTop(rect.top), left: right };
  return { top: clampTop(rect.top), left: clampLeft(rect.left - gap - size.width) };
}

const UI_KEY = 'ui';
/** Bump when the tour changes enough to be worth offering again. */
export const TOUR_VERSION = 1;

export interface UiState {
  tourSeenVersion: number;
}

export async function loadUiState(): Promise<UiState> {
  const stored = await kvGet<Partial<UiState>>(UI_KEY);
  return { tourSeenVersion: typeof stored?.tourSeenVersion === 'number' ? stored.tourSeenVersion : 0 };
}

export async function markTourSeen(): Promise<void> {
  const stored = (await kvGet<Record<string, unknown>>(UI_KEY)) ?? {};
  await kvPut(UI_KEY, { ...stored, tourSeenVersion: TOUR_VERSION });
}
