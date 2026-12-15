import { NavLink } from 'react-router-dom';
import { useState } from 'react';
import s from './Sidebar.module.css';

interface NavItem {
  label: string;
  to: string;
  end?: boolean;
  icon: React.ReactNode;
}

const ICON_PROPS = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const items: NavItem[] = [
  {
    label: 'Overview', to: '/', end: true,
    icon: <svg {...ICON_PROPS}><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /></svg>,
  },
  {
    label: 'Test searches', to: '/searches',
    icon: <svg {...ICON_PROPS}><circle cx="11" cy="11" r="7" /><line x1="16.5" y1="16.5" x2="21" y2="21" /></svg>,
  },
  {
    label: 'Sessions', to: '/sessions',
    icon: <svg {...ICON_PROPS}><path d="M4 5h16" /><path d="M4 12h16" /><path d="M4 19h10" /><circle cx="18.5" cy="19" r="2.5" /></svg>,
  },
  {
    label: 'Compare tiers', to: '/compare',
    icon: <svg {...ICON_PROPS}><polyline points="3 17 9 11 13 15 21 7" /><polyline points="15 7 21 7 21 13" /></svg>,
  },
  {
    // A box plot: the analysis view is the distribution, not the trend.
    label: 'Analysis', to: '/analysis',
    icon: <svg {...ICON_PROPS}><rect x="4" y="9" width="6" height="7" /><line x1="7" y1="4" x2="7" y2="9" /><line x1="7" y1="16" x2="7" y2="21" /><rect x="14" y="6" width="6" height="9" /><line x1="17" y1="3" x2="17" y2="6" /><line x1="17" y1="15" x2="17" y2="20" /></svg>,
  },
  {
    // Two stacked cylinders with an arrow: data copied from one store to another.
    label: 'Copy Lake to Lakehouse', to: '/copy',
    icon: <svg {...ICON_PROPS}><ellipse cx="7" cy="6" rx="4" ry="2" /><path d="M3 6v8c0 1.1 1.8 2 4 2s4-.9 4-2V6" /><ellipse cx="17" cy="10" rx="4" ry="2" /><path d="M13 10v8c0 1.1 1.8 2 4 2s4-.9 4-2v-8" /><path d="M10 20h3" /></svg>,
  },
  {
    // Two bars side by side: one search, timed on each store.
    label: 'Lake vs Lakehouse', to: '/lake-vs-lakehouse',
    icon: <svg {...ICON_PROPS}><line x1="4" y1="20" x2="20" y2="20" /><rect x="6" y="6" width="4" height="14" /><rect x="14" y="12" width="4" height="8" /></svg>,
  },
];

/**
 * Below the divider with Settings, not in the main list: these are the things you
 * reach for while working, not steps in the workflow the list above describes.
 */
const docsItem: NavItem = {
  label: 'Documentation', to: '/docs',
  icon: <svg {...ICON_PROPS}><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z" /><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z" /></svg>,
};

const settingsItem: NavItem = {
  label: 'Settings', to: '/settings',
  icon: <svg {...ICON_PROPS}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>,
};

function SidebarItem({ item, collapsed }: { item: NavItem; collapsed: boolean }) {
  return (
    <NavLink
      to={item.to}
      end={item.end}
      className={({ isActive }) => `${s.item} ${isActive ? s.itemActive : ''}`}
      title={collapsed ? item.label : undefined}
    >
      <span className={s.itemIcon}>{item.icon}</span>
      {!collapsed && <span className={s.itemLabel}>{item.label}</span>}
    </NavLink>
  );
}

export default function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <nav className={`${s.sidebar} ${collapsed ? s.sidebarCollapsed : ''}`}>
      <div className={s.section}>
        {items.map((item) => (
          <SidebarItem key={item.to} item={item} collapsed={collapsed} />
        ))}
      </div>

      <div className={s.spacer} />

      <div className={s.divider} />
      <div className={s.section}>
        <SidebarItem item={docsItem} collapsed={collapsed} />
        <SidebarItem item={settingsItem} collapsed={collapsed} />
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
