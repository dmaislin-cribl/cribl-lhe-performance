/**
 * The top of every page: what it is for in a sentence or two, and a Help link
 * to the documentation section that explains it. One component so every page
 * opens the same way and nobody has to hunt for help.
 */

import { Link } from 'react-router-dom';
import s from './PageHeader.module.css';

interface Props {
  title: string;
  /** Docs section id, e.g. `h2h`. Renders a Help link to `/docs#<id>`. */
  help?: string;
  /** Small label above the title, e.g. the step this page is in a workflow. */
  eyebrow?: string;
  /** Buttons or badges on the right. */
  actions?: React.ReactNode;
  children?: React.ReactNode;
}

export default function PageHeader({ title, help, eyebrow, actions, children }: Props) {
  return (
    <header className={s.header}>
      <div className={s.text}>
        {eyebrow && <div className={s.eyebrow}>{eyebrow}</div>}
        <h1>{title}</h1>
        {children && <div className={s.lead}>{children}</div>}
      </div>
      {(actions || help) && (
        <div className={s.side}>
          {actions}
          {help && (
            <Link className={s.help} to={`/docs#${help}`} title="Open the documentation for this page">
              <span aria-hidden="true">?</span> Help
            </Link>
          )}
        </div>
      )}
    </header>
  );
}
