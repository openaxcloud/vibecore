import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { IdePanelHeader, PanelButton, PanelEmptyState, PanelInput } from '~/components/project-ide/PanelPrimitives';
import { Checkbox } from '~/components/ui/Checkbox';
import { toast } from '~/components/ui/use-toast';
import {
  formatLockManagerCopy,
  formatLockManagerPlural,
  getLockManagerCopy,
  resolveLockManagerLanguage,
} from '~/lib/i18n/catalogs/lock-manager';
import { workbenchStore } from '~/lib/stores/workbench';
import { classNames } from '~/utils/classNames';

export interface LockedItem {
  path: string;
  type: 'file' | 'folder';
  lockedByFolder?: string;
  owner?: string;
  duration?: string;
  reason?: string;
}

type LockFilter = 'all' | 'files' | 'folders';

const LoadState = {
  Loading: 'loading',
  Ready: 'ready',
  Error: 'error',
} as const;

function displayLockedPath(path: string): string {
  return path.replace(/^\/home\/project\//u, '');
}

/**
 * Optimistically drop the given path(s) from the locked-items list. Used by both
 * the per-row Unlock button and the bulk "Unlock all" action so the just-unlocked
 * item disappears immediately instead of lingering until the 5s poll refreshes.
 */
export function removeLockedPaths(items: LockedItem[], paths: Set<string> | string): LockedItem[] {
  const toRemove = typeof paths === 'string' ? new Set([paths]) : paths;
  return items.filter((item) => !toRemove.has(item.path));
}

/**
 * Drop a single path from the selected-paths set, returning a new set (mirrors the
 * immutable update pattern used throughout the LockManager component).
 */
export function removeSelectedPath(selected: Set<string>, path: string): Set<string> {
  const next = new Set(selected);
  next.delete(path);

  return next;
}

export function LockDetails({ item, language }: { item: LockedItem; language: string }) {
  const copy = getLockManagerCopy(language);

  return (
    <div
      className="min-w-0 flex-1 text-xs text-bolt-elements-textSecondary"
      style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}
    >
      <div className="font-medium text-bolt-elements-textPrimary" title={item.path}>
        {displayLockedPath(item.path)}
      </div>
      <div>{copy[item.type === 'file' ? 'lockManager.file' : 'lockManager.folder']}</div>
      {item.lockedByFolder && (
        <div>
          {formatLockManagerCopy(copy['lockManager.inherited'], { path: displayLockedPath(item.lockedByFolder) })}
        </div>
      )}
      {(['owner', 'duration', 'reason'] as const).map(
        (key) =>
          item[key] && (
            <div key={key}>
              {copy[`lockManager.${key}`]} · {item[key]}
            </div>
          ),
      )}
    </div>
  );
}

export function LockManager() {
  const { i18n } = useTranslation();
  const language = resolveLockManagerLanguage(i18n?.resolvedLanguage ?? i18n?.language);
  const copy = getLockManagerCopy(language);
  const [lockedItems, setLockedItems] = useState<LockedItem[]>([]);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<LockFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');

  const [descending, setDescending] = useState(false);
  const [status, setStatus] = useState<(typeof LoadState)[keyof typeof LoadState]>(LoadState.Loading);
  const statusLabel = copy[`lockManager.${status}`];

  const loadLockedItems = useCallback(() => {
    try {
      const items: LockedItem[] = [];

      for (const [path, item] of Object.entries(workbenchStore.files.get())) {
        if (item?.isLocked && (item.type === 'file' || item.type === 'folder')) {
          items.push({ path, type: item.type, lockedByFolder: item.lockedByFolder });
        }
      }

      setLockedItems((prev) => (JSON.stringify(prev) === JSON.stringify(items) ? prev : items));
      setStatus(LoadState.Ready);
    } catch {
      setStatus(LoadState.Error);
    }
  }, []);

  useEffect(() => {
    loadLockedItems();

    const intervalId = setInterval(loadLockedItems, 5000);

    return () => clearInterval(intervalId);
  }, [loadLockedItems]);

  // Filter and sort the locked items
  const filteredAndSortedItems = lockedItems
    .filter((item) => {
      // Apply type filter
      if (filter === 'files' && item.type !== 'file') {
        return false;
      }

      if (filter === 'folders' && item.type !== 'folder') {
        return false;
      }

      // Apply search filter
      if (searchTerm && !displayLockedPath(item.path).toLowerCase().includes(searchTerm.toLowerCase())) {
        return false;
      }

      return true;
    })
    .sort((a, b) => {
      return a.path.localeCompare(b.path, language) * (descending ? -1 : 1);
    });

  // Handle selecting/deselecting a single item
  const handleSelectItem = (path: string) => {
    const newSelectedItems = new Set(selectedItems);

    if (newSelectedItems.has(path)) {
      newSelectedItems.delete(path);
    } else {
      newSelectedItems.add(path);
    }

    setSelectedItems(newSelectedItems);
  };

  // Handle selecting/deselecting all visible items
  const handleSelectAll = (checked: boolean | 'indeterminate') => {
    if (checked === true) {
      // Select all filtered items
      const allVisiblePaths = new Set(filteredAndSortedItems.map((item) => item.path));
      setSelectedItems(allVisiblePaths);
    } else {
      // Deselect all (clear selection)
      setSelectedItems(new Set());
    }
  };

  const unlock = (item: LockedItem) => {
    try {
      return item.type === 'file' ? workbenchStore.unlockFile(item.path) : workbenchStore.unlockFolder(item.path);
    } catch {
      return false;
    }
  };

  const selectedVisible = filteredAndSortedItems.filter((item) => selectedItems.has(item.path));

  const handleUnlockSelected = () => {
    if (
      !window.confirm(formatLockManagerCopy(copy['lockManager.confirmSelected'], { count: selectedVisible.length }))
    ) {
      return;
    }

    const confirmed = new Set(selectedVisible.filter(unlock).map((item) => item.path));

    if (confirmed.size !== selectedVisible.length) {
      toast.error(copy['lockManager.toast.failed']);
    }

    if (confirmed.size) {
      toast.success(
        formatLockManagerPlural(language, confirmed.size, {
          one: copy['lockManager.toast.selected_one'],
          other: copy['lockManager.toast.selected_other'],
        }),
      );

      // A folder unlock can also release inherited locks outside the visible selection.
      if (selectedVisible.some((item) => item.type === 'folder' && confirmed.has(item.path))) {
        loadLockedItems();
      }

      setLockedItems((prev) => removeLockedPaths(prev, confirmed));
      setSelectedItems((prev) => new Set([...prev].filter((path) => !confirmed.has(path))));
    }
  };

  const itemCount = formatLockManagerPlural(language, filteredAndSortedItems.length, {
    one: copy['lockManager.count.items_one'],
    other: copy['lockManager.count.items_other'],
  });
  const selectedCount = formatLockManagerPlural(language, selectedVisible.length, {
    one: copy['lockManager.count.selected_one'],
    other: copy['lockManager.count.selected_other'],
  });

  // Determine the state of the "Select All" checkbox
  const isAllSelected = filteredAndSortedItems.length > 0 && selectedVisible.length === filteredAndSortedItems.length;
  const isSomeSelected = selectedVisible.length > 0 && selectedVisible.length < filteredAndSortedItems.length;

  const selectAllCheckedState: boolean | 'indeterminate' = isAllSelected
    ? true
    : isSomeSelected
      ? 'indeterminate'
      : false;

  return (
    <div className="flex h-full min-w-0 flex-col overflow-auto">
      {/* UNIF-06 (audit H1) : Locks n'avait AUCUNE tête de panneau — il adopte
          l'en-tête commun (même icône que l'onglet/rail, mêmes paddings). */}
      <IdePanelHeader icon="i-ph:lock" title={copy['lockManager.panel.title']} />
      {status !== LoadState.Ready ? (
        <div className="p-3 text-sm text-bolt-elements-textPrimary">
          {status === LoadState.Loading ? (
            <p role="status">{statusLabel}</p>
          ) : (
            <>
              <p role="alert">{statusLabel}</p>
              <PanelButton type="button" variant="outline" onClick={loadLockedItems}>
                {copy['lockManager.retry']}
              </PanelButton>
            </>
          )}
        </div>
      ) : (
        <>
          {/* Controls */}
          <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-bolt-elements-borderColor px-2 py-2">
            {/* Search Input */}
            <div className="relative min-w-0 flex-1 basis-36">
              <span
                className="i-ph:magnifying-glass pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-bolt-elements-textTertiary"
                aria-hidden
              />
              {/* UNIF lot 5 : chrome partagé PanelInput (bordure/fond/focus communs) ; les
              `!` gardent la hauteur tactile 44px (spec a11y) et la place de l'icône
              face au h-9/px-2 du gabarit md. */}
              <PanelInput
                type="text"
                placeholder={copy['lockManager.search.placeholder']}
                aria-label={copy['lockManager.search.ariaLabel']}
                className="!h-11 w-full !pl-7 pr-2 !text-xs"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            {/* Filter Select */}
            <select
              aria-label={copy['lockManager.filter.ariaLabel']}
              className="h-11 min-w-0 rounded border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-2 py-2 text-xs text-bolt-elements-textPrimary focus:outline-none focus:ring-2 focus:ring-bolt-elements-focus sm:max-w-40"
              value={filter}
              onChange={(event) => {
                const nextFilter = event.target.value;

                if (nextFilter === 'all' || nextFilter === 'files' || nextFilter === 'folders') {
                  setFilter(nextFilter);
                }
              }}
            >
              <option value="all">{copy['lockManager.filter.all']}</option>
              <option value="files">{copy['lockManager.filter.files']}</option>
              <option value="folders">{copy['lockManager.filter.folders']}</option>
            </select>
            <PanelButton
              type="button"
              variant="outline"
              className="!h-11"
              aria-label={copy['lockManager.sort']}
              title={copy['lockManager.sort']}
              aria-pressed={descending}
              onClick={() => setDescending(!descending)}
            >
              {descending ? copy['lockManager.descending'] : copy['lockManager.ascending']}
            </PanelButton>
            {(searchTerm || filter !== 'all') && (
              <PanelButton
                type="button"
                variant="outline"
                className="!h-auto min-h-11 whitespace-normal"
                onClick={() => {
                  setSearchTerm('');
                  setFilter('all');
                }}
              >
                {copy['lockManager.back']}
              </PanelButton>
            )}
          </div>

          {/* Header Row with Select All */}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 py-2 text-xs text-bolt-elements-textSecondary">
            <div className="flex min-h-11 items-center">
              <Checkbox
                checked={selectAllCheckedState}
                onCheckedChange={handleSelectAll}
                className="mr-2 h-4 w-4 rounded border-bolt-elements-borderColor"
                aria-label={copy['lockManager.selectAll.ariaLabel']}
                disabled={filteredAndSortedItems.length === 0} // Disable if no items to select
              />
              <span>{copy['lockManager.selectAll.label']}</span>
            </div>
            {/* UNIF lot 5 : « Unlock selected » = PanelButton outline partagé (action
            secondaire) ; min-h-11 conserve la cible tactile 44px (spec a11y). */}
            {selectedVisible.length > 0 && (
              <PanelButton
                type="button"
                variant="outline"
                className="!h-auto ml-auto min-h-11 min-w-0 whitespace-normal py-2 text-xs"
                onClick={handleUnlockSelected}
                title={copy['lockManager.unlockSelected.title']}
              >
                {copy['lockManager.unlockSelected']}
              </PanelButton>
            )}
          </div>

          {/* List of locked items */}
          <div className="min-h-32 flex-1 overflow-auto modern-scrollbar px-1 py-1">
            {/* UNIF lot 4 (audit E1) — état vide canonique partagé. */}
            {filteredAndSortedItems.length === 0 ? (
              <div className="flex h-full items-center justify-center px-2">
                <PanelEmptyState
                  icon="i-ph:lock-open"
                  title={lockedItems.length ? copy['lockManager.noMatch'] : copy['lockManager.empty']}
                  className="w-full"
                />
              </div>
            ) : (
              <ul aria-label={statusLabel} className="space-y-1">
                {filteredAndSortedItems.map((item) => (
                  <li
                    key={item.path}
                    className={classNames(
                      'group flex min-w-0 items-center gap-2 rounded px-2 py-1 text-bolt-elements-textTertiary transition-colors hover:bg-bolt-elements-background-depth-2',
                      selectedItems.has(item.path) ? 'bg-bolt-elements-background-depth-2' : '',
                    )}
                  >
                    <Checkbox
                      checked={selectedItems.has(item.path)}
                      onCheckedChange={() => handleSelectItem(item.path)}
                      className="h-4 w-4 rounded border-bolt-elements-borderColor"
                      aria-label={displayLockedPath(item.path)}
                    />
                    <span
                      className={classNames(
                        'shrink-0 text-bolt-elements-textTertiary text-xs',
                        item.type === 'file' ? 'i-ph:file-text-duotone' : 'i-ph:folder-duotone',
                      )}
                      aria-hidden
                    />
                    <LockDetails item={item} language={language} />
                    <button
                      type="button"
                      aria-label={formatLockManagerCopy(copy['lockManager.unlockItem.ariaLabel'], {
                        path: displayLockedPath(item.path),
                      })}
                      className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded bg-transparent px-2 py-2 text-xs hover:bg-bolt-elements-background-depth-3"
                      onClick={() => {
                        if (
                          !window.confirm(
                            formatLockManagerCopy(copy['lockManager.confirm'], { path: displayLockedPath(item.path) }),
                          )
                        ) {
                          return;
                        }

                        if (!unlock(item)) {
                          toast.error(copy['lockManager.toast.failed']);
                          return;
                        }

                        if (item.type === 'folder') {
                          loadLockedItems();
                        }

                        setLockedItems((prev) => removeLockedPaths(prev, item.path));
                        setSelectedItems((prev) => removeSelectedPath(prev, item.path));

                        toast.success(
                          formatLockManagerCopy(copy['lockManager.toast.item'], {
                            path: displayLockedPath(item.path),
                          }),
                        );
                      }}
                      title={copy['lockManager.unlockItem.title']}
                    >
                      <span className="i-ph:lock-open text-xs" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Footer */}
          <div className="flex min-w-0 flex-wrap items-center justify-between border-t border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-2 py-2 text-xs text-bolt-elements-textTertiary">
            <div className="break-words">
              {formatLockManagerCopy(copy['lockManager.footer'], { items: itemCount, selected: selectedCount })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
