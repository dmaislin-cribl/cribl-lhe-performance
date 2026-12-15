import { describe, expect, it } from 'vitest';
import { TOUR_STEPS, placePopover, stepAfter } from './tour';
import app from '../App.tsx?raw';
import sidebar from '../components/Sidebar.tsx?raw';
import copyPage from '../routes/CopyPage.tsx?raw';
import docs from '../routes/DocsPage.tsx?raw';
import h2h from '../routes/HeadToHeadPage.tsx?raw';
import home from '../routes/HomePage.tsx?raw';
import main from '../main.tsx?raw';

const SOURCES = [app, sidebar, copyPage, docs, h2h, home].join('\n');

describe('TOUR_STEPS', () => {
  it('points every step at an element the app renders', () => {
    for (const step of TOUR_STEPS) {
      // Literal attributes, or the sidebar's `tour: '…'` group field rendered as data-tour.
      const found = SOURCES.includes(`data-tour="${step.target}"`) || sidebar.includes(`tour: '${step.target}'`);
      expect(found, `no data-tour="${step.target}" for step ${step.id}`).toBe(true);
    }
  });

  it('only visits routes that exist', () => {
    for (const step of TOUR_STEPS) {
      if (step.route === '/') continue;
      expect(main).toContain(`path="${step.route.slice(1)}"`);
    }
  });

  it('has unique ids', () => {
    expect(new Set(TOUR_STEPS.map((step) => step.id)).size).toBe(TOUR_STEPS.length);
  });
});

describe('stepAfter', () => {
  it('moves within the tour and stops at either end', () => {
    expect(stepAfter(0, 1, 3)).toBe(1);
    expect(stepAfter(2, 1, 3)).toBeNull();
    expect(stepAfter(0, -1, 3)).toBeNull();
    expect(stepAfter(2, -1, 3)).toBe(1);
  });
});

describe('placePopover', () => {
  const size = { width: 300, height: 150 };
  const viewport = { width: 1200, height: 800 };

  it('centres without a target', () => {
    expect(placePopover(null, size, viewport)).toEqual({ top: 325, left: 450 });
  });

  it('goes below when there is room', () => {
    expect(placePopover({ top: 100, left: 200, width: 400, height: 50 }, size, viewport)).toEqual({ top: 162, left: 200 });
  });

  it('goes above when below would overflow', () => {
    expect(placePopover({ top: 600, left: 200, width: 400, height: 100 }, size, viewport)).toEqual({ top: 438, left: 200 });
  });

  it('goes beside a target too tall for above or below', () => {
    expect(placePopover({ top: 20, left: 10, width: 200, height: 760 }, size, viewport)).toEqual({ top: 20, left: 222 });
  });

  it('stays inside the viewport', () => {
    const at = placePopover({ top: 100, left: 1100, width: 80, height: 40 }, size, viewport);
    expect(at.left + size.width).toBeLessThanOrEqual(viewport.width - 12);
  });
});
