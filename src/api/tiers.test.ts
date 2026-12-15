import { describe, expect, it } from 'vitest';
import {
  BASELINE_TIER,
  ENGINE_TIERS,
  MAX_CHARTED_TIERS,
  TIERS,
  canonicalTier,
  describeTier,
  labelTier,
  mergeDiscoveredTiers,
  tierColor,
  tierDef,
  tierIndex,
  SELF_SERVICE_TIERS,
  isSupportTier,
  offerableTiers,
  resizeBlock,
} from './tiers';

describe('the tier table', () => {
  it('lists every size Cribl defines, Nano to 22XLarge', () => {
    expect(ENGINE_TIERS.slice(0, 8)).toEqual(['nano', 'micro', 'xsmall', 'small', 'medium', 'large', 'xlarge', '2xlarge']);
    expect(ENGINE_TIERS).toContain('2xlarge-plus');
    for (let n = 3; n <= 22; n += 1) expect(ENGINE_TIERS).toContain(`${n}xlarge`);
    expect(ENGINE_TIERS[ENGINE_TIERS.length - 1]).toBe('22xlarge');
    expect(ENGINE_TIERS).toHaveLength(29);
  });

  it('is ordered smallest to largest by sold capacity', () => {
    const capacities = TIERS.map((tier) => tier.dailyGb ?? Infinity);
    expect(capacities).toEqual([...capacities].sort((a, b) => a - b));
    expect(tierDef('22xlarge')?.dailyGb).toBe(105_600);
  });

  it('includes the default comparison baseline', () => {
    expect(ENGINE_TIERS).toContain(BASELINE_TIER);
  });

  it('gives every size a distinct chart step, so color follows size not rank', () => {
    const colors = ENGINE_TIERS.map(tierColor);
    expect(new Set(colors).size).toBe(ENGINE_TIERS.length);
    // The self-service sizes keep their validated steps.
    expect(tierColor('nano')).toBe('var(--chart-1)');
    expect(tierColor('2xlarge')).toBe('var(--chart-8)');
    expect(tierColor('22xlarge')).toBe('var(--chart-9)');
  });

  it('says who can set each size', () => {
    const byAccess = (access: string) => TIERS.filter((tier) => tier.access === access).map((tier) => tier.id);
    expect(byAccess('self')).toEqual(['nano', 'micro', 'xsmall', 'small', 'medium', 'large', 'xlarge', '2xlarge']);
    expect(byAccess('support')).toEqual(TIERS.filter((tier) => tier.access !== 'self').map((tier) => tier.id));
    expect(byAccess('support')).toContain('3xlarge');
    expect(byAccess('support')).toContain('22xlarge');
    expect(byAccess('support')).toContain('2xlarge-plus');
    expect(SELF_SERVICE_TIERS).toEqual(byAccess('self'));
    for (const tier of TIERS) expect(tier.byRequest).toBe(tier.access !== 'self');
  });

  it('takes every API id from Cribl\'s own size list', () => {
    expect(TIERS.every((tier) => tier.confirmed)).toBe(true);
  });
});

describe('canonicalTier', () => {
  it('folds an alternate spelling onto one id, so one engine is not two sizes', () => {
    expect(canonicalTier('xxlarge')).toBe('2xlarge');
    expect(canonicalTier('1xlarge')).toBe('xlarge');
    expect(canonicalTier('x-small')).toBe('xsmall');
  });

  it('is case- and whitespace-insensitive', () => {
    expect(canonicalTier('  Medium ')).toBe('medium');
  });

  it('returns an unknown value unchanged rather than guessing a match', () => {
    expect(canonicalTier('42xlarge')).toBe('42xlarge');
  });
});

describe('labelTier and describeTier', () => {
  it('labels documented sizes as the docs write them', () => {
    expect(labelTier('2xlarge')).toBe('XXLarge');
    expect(labelTier('xxlarge')).toBe('XXLarge');
  });

  it('falls back to the raw value for an unrecognised size', () => {
    expect(labelTier('42xlarge')).toBe('42xlarge');
    expect(describeTier('42xlarge')).toBe('42xlarge');
    expect(tierDef('42xlarge')).toBeNull();
  });

  it('adds capacity, and flags the sizes Cribl has to enable', () => {
    expect(describeTier('large')).toBe('Large · 2.4 TB/day');
    expect(describeTier('3xlarge')).toBe('3XLarge · 14.4 TB/day · set by Cribl support');
    expect(describeTier('10xlarge')).toBe('10XLarge · 48 TB/day · set by Cribl support');
  });
});

describe('support sizes', () => {
  it('offers self-service sizes, plus any size the workspace already has', () => {
    expect(offerableTiers([])).toEqual(SELF_SERVICE_TIERS);
    expect(offerableTiers(['medium', '4xlarge'])).toEqual([...SELF_SERVICE_TIERS, '4xlarge']);
    expect(offerableTiers(['42xlarge'])).toEqual([...SELF_SERVICE_TIERS, '42xlarge']);
  });

  it('never resizes to a support size, and respects the engine bounds', () => {
    expect(resizeBlock('large')).toBe('');
    expect(resizeBlock('3xlarge')).toMatch(/Cribl support/);
    expect(resizeBlock('22xlarge')).toMatch(/Cribl support/);
    expect(resizeBlock('2xlarge', { maximumTierSize: 'xlarge' })).toMatch(/above XLarge/);
    expect(resizeBlock('nano', { minimumTierSize: '2xsmall' })).toMatch(/below Micro/);
    expect(isSupportTier('6xlarge')).toBe(true);
    expect(isSupportTier('2xlarge')).toBe(false);
  });

  it('writes sub-terabyte capacity in GB, since 0.075 TB/day is unreadable', () => {
    expect(describeTier('nano')).toBe('Nano · 75 GB/day');
    expect(describeTier('small')).toBe('Small · 600 GB/day');
  });
});

describe('tierIndex', () => {
  it('orders by size', () => {
    expect(tierIndex('small')).toBeLessThan(tierIndex('medium'));
    expect(tierIndex('2xlarge')).toBeLessThan(tierIndex('3xlarge'));
    expect(tierIndex('nano')).toBeLessThan(tierIndex('micro'));
  });

  it('sorts an unknown size last, never below Small', () => {
    // After Federated too, which takes ENGINE_TIERS.length.
    expect(tierIndex('42xlarge')).toBe(ENGINE_TIERS.length + 1);
    expect(tierIndex('42xlarge')).toBeGreaterThan(tierIndex('22xlarge'));
  });
});

describe('mergeDiscoveredTiers', () => {
  it('is the documented list when the API reports nothing new', () => {
    expect(mergeDiscoveredTiers(['medium', 'large'])).toEqual(ENGINE_TIERS);
    expect(mergeDiscoveredTiers([])).toEqual(ENGINE_TIERS);
  });

  it('appends a size this app has never heard of, so the list is a floor', () => {
    expect(mergeDiscoveredTiers(['42xlarge'])).toEqual([...ENGINE_TIERS, '42xlarge']);
  });

  it('does not append an aliased size as a duplicate', () => {
    expect(mergeDiscoveredTiers(['xxlarge'])).toEqual(ENGINE_TIERS);
  });

  it('reports one unknown size once, however often the API repeats it', () => {
    expect(mergeDiscoveredTiers(['42xlarge', '42XLARGE', ''])).toEqual([...ENGINE_TIERS, '42xlarge']);
  });
});

describe('MAX_CHARTED_TIERS', () => {
  it('is below the number of sizes, since plotting all of one hue is unreadable', () => {
    expect(MAX_CHARTED_TIERS).toBeLessThan(ENGINE_TIERS.length);
  });
});

describe('federated target', () => {
  it('labels, orders and colours Federated apart from the sizes', async () => {
    const { FEDERATED, MEASURE_TARGETS, labelTier, tierIndex, tierColor, tierDef, mergeDiscoveredTiers } =
      await import('./tiers');
    expect(labelTier(FEDERATED)).toBe('Federated');
    expect(MEASURE_TARGETS[MEASURE_TARGETS.length - 1]).toBe(FEDERATED);
    expect(tierIndex(FEDERATED)).toBeGreaterThan(tierIndex('3xlarge'));
    expect(tierIndex(FEDERATED)).toBeLessThan(tierIndex('some-unknown-size'));
    expect(tierColor(FEDERATED)).toBe('var(--chart-federated)');
    // Not a size: nothing in the resize path may treat it as one.
    expect(tierDef(FEDERATED)).toBeNull();
    expect(mergeDiscoveredTiers([FEDERATED])).not.toContain(FEDERATED);
  });
});

describe('API spelling of the smallest sizes', () => {
  it('sends Nano and Micro as 3xsmall and 2xsmall, and reads them back as the same sizes', async () => {
    const { apiTierSize, canonicalTier } = await import('./tiers');
    expect(apiTierSize('nano')).toBe('3xsmall');
    expect(apiTierSize('micro')).toBe('2xsmall');
    expect(apiTierSize('medium')).toBe('medium');
    expect(canonicalTier('3xsmall')).toBe('nano');
    expect(canonicalTier('2xsmall')).toBe('micro');
  });
});
