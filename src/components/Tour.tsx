/**
 * The guided tour overlay. `TourProvider` wraps the app shell; `useTour()` gives
 * any page or the sidebar `start()`. Steps and placement live in api/tour.ts.
 *
 * Each step navigates to its route, waits briefly for its `data-tour` target to
 * render, scrolls it into view and spotlights it. Escape closes, the arrow keys
 * step, and focus moves to the popover so a keyboard user is never stranded
 * behind the overlay.
 */

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TOUR_STEPS, markTourSeen, placePopover, stepAfter } from '../api/tour';
import s from './Tour.module.css';

interface TourApi {
  start: () => void;
  active: boolean;
}

const TourContext = createContext<TourApi>({ start: () => undefined, active: false });

// eslint-disable-next-line react-refresh/only-export-components
export function useTour(): TourApi {
  return useContext(TourContext);
}

type Rect = { top: number; left: number; width: number; height: number };

const PAD = 6;
const WAIT_MS = 1500;

export function TourProvider({ children }: { children: React.ReactNode }) {
  const [index, setIndex] = useState<number | null>(null);
  const start = useCallback(() => setIndex(0), []);
  const api = useMemo(() => ({ start, active: index !== null }), [start, index]);
  const close = useCallback(() => {
    setIndex(null);
    void markTourSeen();
  }, []);
  return (
    <TourContext.Provider value={api}>
      {children}
      {index !== null && <TourOverlay index={index} setIndex={setIndex} close={close} />}
    </TourContext.Provider>
  );
}

function TourOverlay({
  index,
  setIndex,
  close,
}: {
  index: number;
  setIndex: (index: number) => void;
  close: () => void;
}) {
  const step = TOUR_STEPS[index];
  const navigate = useNavigate();
  const location = useLocation();
  const [rect, setRect] = useState<Rect | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const popRef = useRef<HTMLDivElement | null>(null);

  // Go to the step's page.
  useEffect(() => {
    if (location.pathname !== step.route) navigate(step.route);
  }, [step.route, location.pathname, navigate]);

  // Find the target once it renders, and keep the spotlight on it.
  useEffect(() => {
    let frame = 0;
    let element: Element | null = null;
    const startedAt = performance.now();
    const measure = () => {
      if (!element) return;
      const box = element.getBoundingClientRect();
      setRect({ top: box.top - PAD, left: box.left - PAD, width: box.width + PAD * 2, height: box.height + PAD * 2 });
    };
    const find = () => {
      element = document.querySelector(`[data-tour="${step.target}"]`);
      if (element) {
        element.scrollIntoView({ block: 'center', behavior: 'auto' });
        measure();
      } else if (performance.now() - startedAt < WAIT_MS) {
        frame = requestAnimationFrame(find);
      } else {
        setRect(null);
      }
    };
    setRect(null);
    frame = requestAnimationFrame(find);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [step.target, location.pathname]);

  // Place the popover beside the spotlight.
  useLayoutEffect(() => {
    const box = popRef.current?.getBoundingClientRect();
    setPos(
      placePopover(
        rect,
        { width: box?.width ?? 360, height: box?.height ?? 200 },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [rect, index]);

  useEffect(() => {
    popRef.current?.focus();
  }, [index]);

  const go = useCallback(
    (direction: 1 | -1) => {
      const next = stepAfter(index, direction);
      if (next === null) {
        if (direction === 1) close();
        return;
      }
      setIndex(next);
    },
    [index, setIndex, close],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
      else if (event.key === 'ArrowRight') go(1);
      else if (event.key === 'ArrowLeft') go(-1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close, go]);

  const last = index === TOUR_STEPS.length - 1;
  return (
    <div className={s.layer}>
      {rect ? (
        <div className={s.spot} style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />
      ) : (
        <div className={s.dim} />
      )}
      <div
        ref={popRef}
        className={s.pop}
        style={{ top: pos.top, left: pos.left }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        tabIndex={-1}
      >
        <div className={s.count}>
          Step {index + 1} of {TOUR_STEPS.length}
        </div>
        <h2 id="tour-title">{step.title}</h2>
        <p>{step.body}</p>
        <div className={s.dots} aria-hidden="true">
          {TOUR_STEPS.map((entry, position) => (
            <span key={entry.id} className={position === index ? s.dotOn : ''} />
          ))}
        </div>
        <div className={s.actions}>
          <button type="button" className={s.skip} onClick={close}>
            {last ? 'Close' : 'Skip tour'}
          </button>
          <span className={s.grow} />
          {index > 0 && (
            <button type="button" onClick={() => go(-1)}>
              Back
            </button>
          )}
          <button type="button" className={s.next} onClick={() => go(1)}>
            {last ? 'Finish' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
