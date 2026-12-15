/**
 * Lakehouse engine sizes.
 *
 * Shared so the workbench, the comparison view and the chart agree on the order,
 * the labels and — importantly — the color each size wears. Color follows the
 * size, never its rank in a result set, so hiding a size never repaints the
 * others.
 *
 * The list runs Nano (75 GB/day) to 22XLarge (105.6 TB/day), smallest to
 * largest — every size Cribl defines. Only Nano to XXLarge are self-service.
 * 3XLarge to 22XLarge (and XXLarge Plus) are set by Cribl support on request.
 * They are all listed so an engine support put on any of them labels, orders,
 * charts and can be timed correctly — but the app never resizes to one or
 * creates one (see `access`, `offerableTiers`).
 *
 * Two caveats worth knowing before trusting a resize:
 *
 *   - **The API identifiers come from Cribl's source.** Cribl's docs name the
 *     sizes but do not publish the literal `tierSize` strings; Cribl's size list
 *     does. Nano and Micro are `3xsmall` and `2xsmall` on the wire (`apiId`),
 *     kept as `nano` and `micro` here so runs already recorded under those ids
 *     keep their size. `aliases` folds the other spellings onto one id, so a live
 *     engine reporting `xxlarge` or `3xsmall` is not shown as an extra size.
 *     `canonicalTier` does that folding.
 *   - **Not every size is enabled on every org.** A resize to a size the org is
 *     not entitled to is rejected by the control plane, so the UI offers the
 *     documented range and reports the rejection rather than pretending to know
 *     the entitlement.
 *
 * Because of the first caveat, the offered list is a *floor*, not a closed set:
 * `mergeDiscoveredTiers` folds in any `tierSize` the API reports that is not
 * listed here, so the app can never present fewer sizes than the workspace
 * actually has.
 */

export type TierAccess = 'self' | 'support';

export interface TierDef {
  /** The `tierSize` value sent to and received from the API. */
  id: string;
  /** Display name, as Cribl's documentation writes it. */
  label: string;
  /** Documented daily ingest capacity in GB, or null when not published. */
  dailyGb: number | null;
  /**
   * Who can put an engine on this size. `self`: anyone allowed to resize or
   * create engines, in the UI or the API. `support`: only Cribl support can, on
   * request — this app never resizes to one or creates one, but measures an
   * engine Cribl has already put on it.
   */
  access: TierAccess;
  /** Not self-service — `access` is `support`. */
  byRequest: boolean;
  /** Other spellings that mean this same size, folded in by `canonicalTier`. */
  aliases: string[];
  /**
   * The value the engines API takes for this size, when it differs from `id`.
   * `id` stays the key stored in the run log, so runs recorded before this was
   * known keep joining to their size.
   */
  apiId?: string;
  /**
   * Whether this app has observed this exact `id` coming back from the engines
   * endpoint. Unconfirmed ids are still offered — they are the documented sizes
   * — but the UI can warn that a resize may be rejected on the spelling alone.
   */
  confirmed: boolean;
}

/**
 * Every size Cribl defines, from Cribl's own size list (`LocalSearch.engineSizes.ts`
 * in the Cribl source), which is also where the API ids come from. `dailyGb` is
 * the limit each size is sold at, which billing follows. Cribl's public docs round
 * 3XLarge to 6XLarge up to 15, 20, 25 and 30 TB/day.
 */
export const TIERS: TierDef[] = [
  { id: 'nano', label: 'Nano', dailyGb: 75, access: 'self', byRequest: false, aliases: ['3xsmall'], apiId: '3xsmall', confirmed: true },
  { id: 'micro', label: 'Micro', dailyGb: 150, access: 'self', byRequest: false, aliases: ['2xsmall'], apiId: '2xsmall', confirmed: true },
  { id: 'xsmall', label: 'XSmall', dailyGb: 300, access: 'self', byRequest: false, aliases: ['x-small', 'xs', '1xsmall'], confirmed: true },
  { id: 'small', label: 'Small', dailyGb: 600, access: 'self', byRequest: false, aliases: [], confirmed: true },
  { id: 'medium', label: 'Medium', dailyGb: 1200, access: 'self', byRequest: false, aliases: [], confirmed: true },
  { id: 'large', label: 'Large', dailyGb: 2400, access: 'self', byRequest: false, aliases: [], confirmed: true },
  { id: 'xlarge', label: 'XLarge', dailyGb: 4800, access: 'self', byRequest: false, aliases: ['1xlarge'], confirmed: true },
  { id: '2xlarge', label: 'XXLarge', dailyGb: 9600, access: 'self', byRequest: false, aliases: ['xxlarge'], confirmed: true },
  // Cache-sized rather than throughput-sized: the same ingest as XXLarge on more
  // cores. Cribl keeps it off its ordinary ladder; it sits here so an engine on it
  // labels and orders sensibly.
  { id: '2xlarge-plus', label: 'XXLarge Plus', dailyGb: 9600, access: 'support', byRequest: true, aliases: [], confirmed: true },
  { id: '3xlarge', label: '3XLarge', dailyGb: 14_400, access: 'support', byRequest: true, aliases: ['xxxlarge'], confirmed: true },
  { id: '4xlarge', label: '4XLarge', dailyGb: 19_200, access: 'support', byRequest: true, aliases: [], confirmed: true },
  { id: '5xlarge', label: '5XLarge', dailyGb: 24_000, access: 'support', byRequest: true, aliases: [], confirmed: true },
  { id: '6xlarge', label: '6XLarge', dailyGb: 28_800, access: 'support', byRequest: true, aliases: [], confirmed: true },
  ...[33_600, 38_400, 43_200, 48_000, 52_800, 57_600, 62_400, 67_200, 72_000, 76_800, 81_600, 86_400, 91_200, 96_000, 100_800, 105_600].map(
    (dailyGb, index): TierDef => ({
      id: `${index + 7}xlarge`,
      label: `${index + 7}XLarge`,
      dailyGb,
      access: 'support',
      byRequest: true,
      aliases: [],
      confirmed: true,
    }),
  ),
];

/** Size ids, smallest to largest. */
export const ENGINE_TIERS: string[] = TIERS.map((tier) => tier.id);

/**
 * Default comparison baseline — the size other sizes are reported *against* in the
 * analysis view. It is a starting point for a reader, not a gate: any size can be
 * measured on its own, in any order, and the baseline is switchable per view.
 */
export const BASELINE_TIER = 'medium';

const BY_ID = new Map<string, TierDef>();
for (const tier of TIERS) {
  BY_ID.set(tier.id, tier);
  for (const alias of tier.aliases) BY_ID.set(alias, tier);
}

/**
 * Fold an API-reported size onto the id this app uses, so one engine does not
 * appear as two sizes because the control plane spells it differently. Unknown
 * values are returned lowercased and unchanged — better an honest unrecognised
 * size than a wrong match.
 */
export function canonicalTier(value: string): string {
  const key = value.trim().toLowerCase();
  return BY_ID.get(key)?.id ?? key;
}

/**
 * The federated search engine, as a measurement target beside the LHE sizes.
 *
 * Not a size, and deliberately not in `TIERS`: nothing resizes it, it has no
 * daily capacity, and `tierDef` returns null for it so every resize code path
 * treats it as "not a Lakehouse engine" without a special case. It lives in the
 * same `RunRecord.engine` field as the sizes so the run log, Compare, Analysis
 * and Sessions all read it the same way — that is what lets a Lakehouse search
 * and a federated search over the same data sit in one comparison.
 *
 * Federated execution is decided by the datasets a query names, not by any
 * switch this app sends — see federated.ts for how runs are attributed.
 */
export const FEDERATED = 'federated';

export function isFederated(target: string): boolean {
  return target.trim().toLowerCase() === FEDERATED;
}

/** Every target a run can be measured on: the LHE sizes, then federated. */
export const MEASURE_TARGETS: string[] = [...ENGINE_TIERS, FEDERATED];

/** The `tierSize` to send the engines API for a size. */
export function apiTierSize(tier: string): string {
  return tierDef(tier)?.apiId ?? tier;
}

export function tierDef(tier: string): TierDef | null {
  return BY_ID.get(tier.trim().toLowerCase()) ?? null;
}

export function labelTier(tier: string): string {
  if (isFederated(tier)) return 'Federated';
  return tierDef(tier)?.label ?? tier;
}

/** "XLarge · 4.8 TB/day" for a picker, or just the label when capacity is unknown. */
export function describeTier(tier: string): string {
  if (isFederated(tier)) return 'Federated · searches remote data in place';
  const def = tierDef(tier);
  if (!def) return tier;
  // Below a terabyte, say GB. "0.075 TB/day" for Nano is technically right and
  // unreadable; the docs write these sizes in GB and so does the picker.
  const capacity =
    def.dailyGb === null
      ? ''
      : def.dailyGb < 1000
        ? ` · ${def.dailyGb.toLocaleString()} GB/day`
        : ` · ${(def.dailyGb / 1000).toLocaleString()} TB/day`;
  return `${def.label}${capacity}${accessNote(def)}`;
}

/** " · set by Cribl support" for sizes that are not self-service. */
export function accessNote(def: Pick<TierDef, 'access'> | null): string {
  return def && def.access === 'support' ? ' · set by Cribl support' : '';
}

/** True for a size only Cribl support can put an engine on. */
export function isSupportTier(tier: string): boolean {
  return tierDef(tier)?.access === 'support';
}

/** Sizes the app can resize to or create at: Nano to XXLarge. */
export const SELF_SERVICE_TIERS: string[] = TIERS.filter((tier) => tier.access === 'self').map((tier) => tier.id);

/**
 * Sizes the workbench lists: the self-service ones, plus any size an engine in
 * this workspace is actually on (a support size Cribl provisioned, or one this
 * app has never heard of), in size order. Listing all 29 would bury the eight
 * anyone can choose under 21 nobody here can.
 */
export function offerableTiers(observed: string[]): string[] {
  const seen = new Set(SELF_SERVICE_TIERS);
  const extra: string[] = [];
  for (const value of observed) {
    const id = canonicalTier(value);
    if (!id || seen.has(id) || isFederated(id)) continue;
    seen.add(id);
    extra.push(id);
  }
  return [...SELF_SERVICE_TIERS, ...extra].sort((a, b) => tierIndex(a) - tierIndex(b));
}

/**
 * Why the app will not move an engine to `tier`, or '' when it may. Support
 * sizes are never a resize target, and an engine's own bounds (`minimumTierSize`
 * / `maximumTierSize` from the engines API — an engine created at 3XLarge or
 * larger can't go back below 3XLarge) are respected rather than discovered by a
 * rejection.
 */
export function resizeBlock(tier: string, bounds: { minimumTierSize?: string; maximumTierSize?: string } = {}): string {
  const def = tierDef(tier);
  if (def?.access === 'support') return `${def.label} is set by Cribl support. Ask support to put the engine on it, then measure it from here.`;
  const index = tierIndex(tier);
  if (bounds.minimumTierSize && index < tierIndex(bounds.minimumTierSize)) {
    return `This engine can't go below ${labelTier(canonicalTier(bounds.minimumTierSize))}.`;
  }
  if (bounds.maximumTierSize && index > tierIndex(bounds.maximumTierSize)) {
    return `This engine can't go above ${labelTier(canonicalTier(bounds.maximumTierSize))}.`;
  }
  return '';
}

export function tierIndex(tier: string): number {
  // After every size but ahead of unrecognised ones: it is a known target, just
  // not a point on the size ramp.
  if (isFederated(tier)) return ENGINE_TIERS.length;
  const index = ENGINE_TIERS.indexOf(canonicalTier(tier));
  // Unknown sizes sort last rather than first, so a surprise value from the API
  // does not claim to be smaller than Small.
  return index === -1 ? ENGINE_TIERS.length + 1 : index;
}

/**
 * Sizes to offer: the documented list plus anything the API actually reported.
 * Keeps the documented order and appends unrecognised sizes at the end.
 */
export function mergeDiscoveredTiers(observed: string[]): string[] {
  const extra: string[] = [];
  for (const value of observed) {
    const id = canonicalTier(value);
    if (!id || BY_ID.has(id) || isFederated(id) || extra.includes(id)) continue;
    extra.push(id);
  }
  return [...ENGINE_TIERS, ...extra];
}

/**
 * Ordinal ramp step per size — light for the smallest engine, dark for the
 * largest, because engine size is an ordered quantity. This is a **sequential**
 * palette, so the check that applies is monotonic lightness, not the adjacent
 * pair separation a categorical palette owes; nine levels of one hue cannot
 * meet a categorical floor and should not be judged against it. Identity is
 * never color-alone regardless: the chart always ships a legend, end labels
 * where they fit, a naming tooltip, and the comparison table beside it.
 *
 * Defined as CSS custom properties so dark mode substitutes its own steps
 * validated against the dark surface, rather than inverting these.
 *
 * Adding a size means **re-stepping the whole ramp**, not appending to it: the
 * light end is already at the 2:1 contrast floor against the surface, so a new
 * step has to come out of the interior lightness budget.
 */
const TIER_COLORS: Record<string, string> = {
  nano: 'var(--chart-1)',
  micro: 'var(--chart-2)',
  xsmall: 'var(--chart-3)',
  small: 'var(--chart-4)',
  medium: 'var(--chart-5)',
  large: 'var(--chart-6)',
  xlarge: 'var(--chart-7)',
  '2xlarge': 'var(--chart-8)',
};

/**
 * The self-service sizes keep their own validated steps: they are the ones most
 * often compared with each other. Everything larger shares the last interval of
 * the ramp, mixed from step 8 to step 9 in size order, so each still has its own
 * colour, the ramp stays monotonic, and dark mode follows because the mix is of
 * the same custom properties.
 */
const LARGE_TIERS = TIERS.map((tier) => tier.id).filter((id) => !(id in TIER_COLORS));
LARGE_TIERS.forEach((id, index) => {
  const share = Math.round(((index + 1) / LARGE_TIERS.length) * 100);
  TIER_COLORS[id] = share === 100 ? 'var(--chart-9)' : `color-mix(in oklch, var(--chart-9) ${share}%, var(--chart-8))`;
});

export function tierColor(tier: string): string {
  // A separate hue, not a ramp step: federated is a different kind of target,
  // not a size bigger or smaller than the others.
  if (isFederated(tier)) return 'var(--chart-federated)';
  return TIER_COLORS[canonicalTier(tier)] ?? 'var(--cds-color-fg-muted)';
}

/**
 * Plotting every size at once is unreadable — nine steps of one hue are
 * genuinely hard to tell apart, and the remedy is fewer series rather than more
 * hues. The comparison view uses this to cap what it draws and to tell the
 * operator to narrow the selection; the table still shows everything.
 */
export const MAX_CHARTED_TIERS = 4;
