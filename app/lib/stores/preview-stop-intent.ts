import type { PreviewStopTarget } from '@vibecore/runtime-contract';

export interface PendingPreviewStop {
  workspaceId?: string;
  mode: string;
  requiresTarget: boolean;
  targets?: PreviewStopTarget[];
}

/**
 * Session journal, separate from the sticky "do not auto-start" preference.
 * Never persist command lines or runtime credentials. Keep a single unresolved
 * stop per project so another workspace cannot discharge it with an empty list.
 */
export class PreviewStopJournal {
  #pending = new Map<string, PendingPreviewStop>();

  get(project: string) {
    if (!this.#pending.has(project) && project) {
      let raw: string | null = null;

      try {
        raw = sessionStorage.getItem('vibecore.preview-pending:' + project);
      } catch {
        // Storage can be unavailable in a private browser context.
      }

      if (raw) {
        try {
          const item: PendingPreviewStop = JSON.parse(raw);

          if (
            typeof item.mode !== 'string' ||
            typeof item.requiresTarget !== 'boolean' ||
            (item.targets !== undefined &&
              (!Array.isArray(item.targets) ||
                !item.targets.every((target) => typeof target.id === 'string' && target.id)))
          ) {
            this.#pending.set(project, { mode: 'unknown', requiresTarget: true });
          } else {
            this.#pending.set(project, item);
          }
        } catch {
          this.#pending.set(project, { mode: 'unknown', requiresTarget: true });
        }
      }
    }

    return this.#pending.get(project);
  }

  set(project: string, item?: PendingPreviewStop) {
    if (item) {
      this.#pending.set(project, item);
    } else {
      this.#pending.delete(project);
    }

    if (!project) {
      return;
    }

    try {
      const key = 'vibecore.preview-pending:' + project;

      if (item) {
        sessionStorage.setItem(key, JSON.stringify(item));
      } else {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Navigation in the same store remains protected when storage is unavailable.
    }
  }
}
