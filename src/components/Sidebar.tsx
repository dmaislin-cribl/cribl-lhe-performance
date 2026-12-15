import { NavLink } from 'react-router-dom';
import { useState } from 'react';
import { useTour } from './Tour';
import s from './Sidebar.module.css';

interface NavItem {
  label: string;
  to: string;
  end?: boolean;
  icon: React.ReactNode;
  /** One line shown as the tooltip, so a collapsed sidebar still explains itself. */
  hint: string;
}

interface NavGroup {
  title: string;
  /** `data-tour` target for the guided tour. */
  tour?: string;
  items: NavItem[];
}

const ICON_PROPS = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const ICON_H2H = <svg {...ICON_PROPS}><line x1="4" y1="20" x2="20" y2="20" /><rect x="6" y="6" width="4" height="14" /><rect x="14" y="12" width="4" height="8" /></svg>;
const ICON_COPY = <svg {...ICON_PROPS}><ellipse cx="7" cy="6" rx="4" ry="2" /><path d="M3 6v8c0 1.1 1.8 2 4 2s4-.9 4-2V6" /><ellipse cx="17" cy="10" rx="4" ry="2" /><path d="M13 10v8c0 1.1 1.8 2 4 2s4-.9 4-2v-8" /><path d="M10 20h3" /></svg>;
const ICON_WORKBENCH = <svg {...ICON_PROPS}><circle cx="12" cy="13" r="8" /><path d="M12 13l4-3" /><path d="M9 2h6" /><path d="M12 2v3" /></svg>;
const ICON_SESSIONS = <svg {...ICON_PROPS}><path d="M4 5h16" /><path d="M4 12h16" /><path d="M4 19h10" /><circle cx="18.5" cy="19" r="2.5" /></svg>;
const ICON_COMPARE = <svg {...ICON_PROPS}><polyline points="3 17 9 11 13 15 21 7" /><polyline points="15 7 21 7 21 13" /></svg>;
const ICON_ANALYSIS = <svg {...ICON_PROPS}><rect x="4" y="9" width="6" height="7" /><line x1="7" y1="4" x2="7" y2="9" /><line x1="7" y1="16" x2="7" y2="21" /><rect x="14" y="6" width="6" height="9" /><line x1="17" y1="3" x2="17" y2="6" /><line x1="17" y1="15" x2="17" y2="20" /></svg>;
const ICON_SEARCHES = <svg {...ICON_PROPS}><circle cx="11" cy="11" r="7" /><line x1="16.5" y1="16.5" x2="21" y2="21" /></svg>;
const ICON_SETTINGS = <svg {...ICON_PROPS}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>;
const ICON_DOCS = <svg {...ICON_PROPS}><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z" /><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z" /></svg>;
const ICON_TOUR = <svg {...ICON_PROPS}><circle cx="12" cy="12" r="9" /><polygon points="16 8 13.5 13.5 8 16 10.5 10.5 16 8" /></svg>;

/**
 * Grouped by what you are doing, in workflow order: start, take measurements,
 * read the results, and the setup that feeds them.
 */
const groups: NavGroup[] = [
  {
    title: 'Start',
    items: [
      {
        label: 'Get started', to: '/', end: true, hint: 'Choose a goal, check the workspace is ready, and see recent results',
        icon: <svg {...ICON_PROPS}><path d="M3 11l9-7 9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" /></svg>,
      },
    ],
  },
  {
    title: 'Measure',
    tour: 'nav-measure',
    items: [
      { label: 'Lake vs Lakehouse', to: '/lake-vs-lakehouse', hint: 'Time one query on a Lake dataset and a Lakehouse dataset, head to head', icon: ICON_H2H },
      { label: 'Copy Lake to Lakehouse', to: '/copy', hint: 'Put the same events in a Lakehouse dataset so both sides compare like data', icon: ICON_COPY },
      { label: 'Workbench', to: '/workbench', hint: 'Time saved searches on Lakehouse engine sizes or on federated search', icon: ICON_WORKBENCH },
    ],
  },
  {
    title: 'Results',
    tour: 'nav-results',
    items: [
      { label: 'Sessions', to: '/sessions', hint: 'Every named run session, and what it measured', icon: ICON_SESSIONS },
      { label: 'Compare sizes', to: '/compare', hint: 'One search across engine sizes and federated, side by side', icon: ICON_COMPARE },
      { label: 'Analysis', to: '/analysis', hint: 'Is the difference real? Distributions, tests and effect sizes', icon: ICON_ANALYSIS },
    ],
  },
  {
    title: 'Setup',
    items: [
      { label: 'Test searches', to: '/searches', hint: 'Save the queries the workbench times', icon: ICON_SEARCHES },
      { label: 'Settings', to: '/settings', hint: 'Search group, time windows, repetitions and engine sizes', icon: ICON_SETTINGS },
    ],
  },
];

const docsItem: NavItem = {
  label: 'Documentation', to: '/docs', hint: 'Tutorials, how each readout works, glossary and troubleshooting',
  icon: ICON_DOCS,
};

function SidebarItem({ item, collapsed }: { item: NavItem; collapsed: boolean }) {
  return (
    <NavLink
      to={item.to}
      end={item.end}
      className={({ isActive }) => `${s.item} ${isActive ? s.itemActive : ''}`}
      title={collapsed ? `${item.label}: ${item.hint}` : item.hint}
    >
      <span className={s.itemIcon}>{item.icon}</span>
      {!collapsed && <span className={s.itemLabel}>{item.label}</span>}
    </NavLink>
  );
}

export default function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const tour = useTour();
  return (
    <nav className={`${s.sidebar} ${collapsed ? s.sidebarCollapsed : ''}`} aria-label="Main">
      {groups.map((group) => (
        <div key={group.title} className={s.section} data-tour={group.tour}>
          {collapsed ? <div className={s.divider} /> : <div className={s.groupTitle}>{group.title}</div>}
          {group.items.map((item) => (
            <SidebarItem key={item.to} item={item} collapsed={collapsed} />
          ))}
        </div>
      ))}

      <div className={s.spacer} />

      <div className={s.divider} />
      <div className={s.section}>
        <SidebarItem item={docsItem} collapsed={collapsed} />
        <button
          type="button"
          className={s.item}
          onClick={tour.start}
          title={collapsed ? 'Take the tour: a one-minute walk through the app' : 'A one-minute walk through the app'}
        >
          <span className={s.itemIcon}>{ICON_TOUR}</span>
          {!collapsed && <span className={s.itemLabel}>Take the tour</span>}
        </button>
      </div>

      <button
        className={s.collapseBtn}
        onClick={() => setCollapsed(!collapsed)}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      >
        <svg className={`${s.collapseIcon} ${collapsed ? s.collapseIconFlipped : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="11 17 6 12 11 7" />
          <polyline points="18 17 13 12 18 7" />
        </svg>
        {!collapsed && 'Collapse'}
      </button>
    </nav>
  );
}
