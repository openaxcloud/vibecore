import { IDE_PANEL_ALIASES } from '~/lib/ide/panel-registry';
import { WORK_DIR } from '~/utils/constants';

export function matchesToolAlias(id: string, query: string) {
  if (id === 'logs' && ['output', 'sortie', 'console'].includes(query)) {
    return true;
  }

  return (
    Boolean(query) && Object.entries(IDE_PANEL_ALIASES).some(([alias, target]) => target === id && alias === query)
  );
}

// Bound rendered results, not the set of files that can be found.
export function matchingIdeFiles(paths: readonly string[], query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matches: string[] = [];

  for (const path of paths) {
    if (!needle || path.replace(WORK_DIR, '').toLowerCase().includes(needle)) {
      matches.push(path);

      if (matches.length === limit) {
        break;
      }
    }
  }

  return matches;
}

/*
 * Order related tools together in the existing sheet. Unlisted future entries
 * must stay visible. Routing and permission checks remain owned by the registry.
 */
const relatedTools = [
  ['agent', 'studio', 'skills', 'activity'],
  ['preview', 'terminal', 'logs', 'ports', 'problems', 'debugger', 'workflows', 'monitoring'],
  ['deployments', 'domains'],
  ['database', 'object-storage', 'env', 'secrets'],
  ['git', 'snapshots', 'locks', 'packages'],
  ['integrations', 'extensions'],
  ['overview', 'collaborators', 'share', 'security', 'settings', 'commands'],
].flat();

export type ToolRow = {
  id: string;
  section: 'search' | 'tools';
  title: string;
  description: string;
  icon: string;
  tone?: string;
};

export function mobileToolResults(items: readonly ToolRow[], paths: readonly string[], query: string): ToolRow[] {
  const needle = query.trim().toLowerCase();

  const tools = items.filter(
    (item) =>
      !needle ||
      matchesToolAlias(item.id, needle) ||
      [item.id, item.title, item.description].some((field) => field.toLowerCase().includes(needle)),
  );
  const order = (item: ToolRow) => {
    if (item.section === 'search') {
      return -1;
    }

    const index = relatedTools.indexOf(item.id);

    return index === -1 ? relatedTools.length : index;
  };
  tools.sort((a, b) => order(a) - order(b));

  if (!needle) {
    return tools;
  }

  const files = matchingIdeFiles(paths, needle, 8).map((path) => ({
    id: 'file:' + path,
    title: path.replace(WORK_DIR + '/', ''),
    description: path.split('/').pop() ?? path,
    section: 'search' as const,
    icon: 'i-ph:file-code',
  }));

  return [...files, ...tools];
}
