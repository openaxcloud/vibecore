interface Tab {
  id: string;
  panel: string;
  filePath?: string;
}

/** Reuse the active editor slot unless the fallback already has a tab in this pane. */
export function restoreMissingPngTab<T extends Tab>(
  tabs: T[],
  activeTabId: string | undefined,
  missing: string,
  fallback: string,
) {
  const active = tabs.find((tab) => tab.id === activeTabId);

  if (active?.panel !== 'editor' || active.filePath !== missing || !/\.png$/i.test(missing) || missing === fallback) {
    return undefined;
  }

  const existing = tabs.find((tab) => tab.panel === 'editor' && tab.filePath === fallback);

  if (existing) {
    return { tabs: tabs.filter((tab) => tab !== active), activeTabId: existing.id };
  }

  return {
    tabs: tabs.map((tab) => (tab === active ? { ...tab, filePath: fallback } : tab)),
    activeTabId: active.id,
  };
}
