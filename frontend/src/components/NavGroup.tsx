import { ActionIcon, Box, Collapse, NavLink } from '@mantine/core';
import { IconChevronRight } from '@tabler/icons-react';
import { useId, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

export interface NavGroupItem {
  to: string;
  label: string;
  /** Shown at the right of the link, e.g. an icon for something shared with you. */
  rightSection?: ReactNode;
}

function readCollapsed(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}

/**
 * A sidebar tab with its own links underneath (Companies and each company), which can be collapsed.
 * The name opens the tab's page; only the chevron collapses. The choice is saved per tab on this device.
 */
export function NavGroup({
  to,
  label,
  icon,
  items,
  onNavigate,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  items: NavGroupItem[];
  onNavigate: () => void;
}) {
  const { pathname } = useLocation();
  const listId = useId();
  const storageKey = `tallyvio.nav-collapsed${to}`;
  const [collapsed, setCollapsed] = useState(() => readCollapsed(storageKey));
  const toggle = () => {
    setCollapsed(!collapsed);
    try {
      localStorage.setItem(storageKey, String(!collapsed));
    } catch {
      // Storage unavailable: it still collapses, it just isn't remembered.
    }
  };
  const hasItems = items.length > 0;
  // While its links are hidden, the tab itself shows that you're on one of them.
  const active = pathname === to || (collapsed && pathname.startsWith(`${to}/`));

  return (
    <>
      <Box pos="relative" mb={4}>
        <NavLink
          component={Link}
          to={to}
          label={label}
          leftSection={icon}
          active={active}
          onClick={onNavigate}
          pr={hasItems ? 48 : undefined}
          style={{ borderRadius: 'var(--mantine-radius-md)' }}
        />
        {/* Beside the link, not inside it: a button can't be nested in a link. */}
        {hasItems && (
          <ActionIcon
            className="nav-group-toggle"
            variant="subtle"
            color="gray"
            onClick={toggle}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${label}`}
            aria-expanded={!collapsed}
            aria-controls={listId}
          >
            <IconChevronRight size={16} stroke={1.6} data-open={!collapsed || undefined} />
          </ActionIcon>
        )}
      </Box>
      <Collapse in={!collapsed} id={listId}>
        {items.map((item) => (
          <NavLink
            key={item.to}
            component={Link}
            to={item.to}
            label={item.label}
            active={pathname === item.to}
            onClick={onNavigate}
            mb={4}
            pl={44}
            py={6}
            rightSection={item.rightSection}
            style={{ borderRadius: 'var(--mantine-radius-md)' }}
            styles={{ label: { fontSize: 'var(--mantine-font-size-sm)', overflow: 'hidden', textOverflow: 'ellipsis' } }}
          />
        ))}
      </Collapse>
    </>
  );
}
