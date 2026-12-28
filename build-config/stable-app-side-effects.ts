import type { Plugin } from 'vite';

/**
 * A relative import can carry package.json's sideEffects=false while a tsconfig
 * alias resolves the very same file with true. Rollup normally keeps whichever
 * resolution finishes first. Preserve the conservative result for mixed imports
 * before tree-shaking. Leave virtual modules, CSS and dependencies alone.
 */
export function stableAppSideEffects(appDir: string): Plugin {
  const seen = new Map<string, boolean>();

  return {
    name: 'vibecore:stable-app-side-effects',
    apply: 'build',
    buildStart() {
      seen.clear();
    },
    moduleParsed(info) {
      for (const { id, moduleSideEffects, external } of [
        ...info.importedIdResolutions,
        ...info.dynamicallyImportedIdResolutions,
      ]) {
        if (external || !id.startsWith(appDir + '/') || !/\.tsx?$/.test(id) || typeof moduleSideEffects !== 'boolean') {
          continue;
        }

        const previous = seen.get(id);

        if (previous === undefined) {
          seen.set(id, moduleSideEffects);
        } else if (previous !== moduleSideEffects) {
          const target = this.getModuleInfo(id);

          if (target?.moduleSideEffects === false) {
            target.moduleSideEffects = true;
          }
        }
      }
    },
  };
}
