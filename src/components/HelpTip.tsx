/**
 * An ⓘ next to a label that opens a short explanation in place. Click to open,
 * click again, press Escape or click elsewhere to close. Keyboard reachable and
 * announced, so help is never hover-only.
 */

import { useEffect, useId, useRef, useState } from 'react';
import s from './HelpTip.module.css';

interface Props {
  /** Accessible name, e.g. "About time ranges". */
  label: string;
  children: React.ReactNode;
}

export default function HelpTip({ label, children }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <span className={s.wrap} ref={ref}>
      <button
        type="button"
        className={s.button}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        i
      </button>
      {open && (
        <span id={id} role="note" className={s.pop}>
          {children}
        </span>
      )}
    </span>
  );
}
