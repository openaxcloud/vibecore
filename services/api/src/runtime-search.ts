import { createRequire } from 'node:module';

/*
 * Lazy-loaded RE2 (Google's linear-time regex engine). User-supplied search
 * patterns are run with RE2 instead of JS RegExp so a catastrophic-backtracking
 * pattern (e.g. (a+)+$) can't pin the single-threaded event loop and DoS every
 * tenant — RE2 has no backtracking and is linear-time. It's a native N-API addon
 * (CJS); load it via createRequire and FAIL SOFT: if it can't load, callers fall
 * back to the capped JS RegExp so search still works.
 */
const requireNative = createRequire(import.meta.url);

let re2Engine:
  | (new (
      pattern: string,
      flags?: string,
    ) => {
      lastIndex: number;
      unicode: boolean;
      exec(input: string): RegExpExecArray | null;
      test(input: string): boolean;
    })
  | null
  | undefined;

export function loadRe2() {
  if (re2Engine !== undefined) {
    return re2Engine;
  }

  try {
    re2Engine = requireNative('re2');
  } catch (error) {
    console.warn('re2 unavailable; falling back to capped JS RegExp for search', error);
    re2Engine = null;
  }

  return re2Engine;
}

/*
 * Build a regex matcher for a user-supplied pattern. Prefers RE2 (ReDoS-immune);
 * falls back to JS RegExp only if re2 didn't load (callers still cap input length
 * as defense-in-depth). Throws on an invalid pattern so the route can 400.
 */
function createUserPatternMatcher(pattern: string, caseInsensitive: boolean) {
  const RE2 = loadRe2();

  if (RE2) {
    return new RE2(pattern, caseInsensitive ? 'gi' : 'g');
  }

  return new RegExp(pattern, caseInsensitive ? 'gi' : 'g');
}

interface SearchMatch {
  path: string;
  lineNumber: number;
  line: string;
  startColumn: number;
  endColumn: number;
}

// Bound the entire uncompressed JSON array to one workspace file's nominal size.
const MAX_SEARCH_RESPONSE_BYTES = 2 * 1024 * 1024;

export function createRuntimeSearch(
  query: string,
  { isRegex, caseSensitive, resultLimit = 500 }: { isRegex?: boolean; caseSensitive?: boolean; resultLimit?: number },
  byteBudget = MAX_SEARCH_RESPONSE_BYTES,
) {
  const matches: SearchMatch[] = [];
  const matcher = isRegex ? createUserPatternMatcher(query, !caseSensitive) : undefined;
  const needle = caseSensitive || matcher ? query : query.toLowerCase();

  // Reserve both array brackets. Only an internal caller can lower the budget.
  let remainingBytes = Math.min(byteBudget, MAX_SEARCH_RESPONSE_BYTES) - 2;

  // Return true as soon as the caller must stop scanning the tree.
  function scanLine(path: string, lineNumber: number, line: string): boolean {
    if (!query || remainingBytes <= 0 || matches.length >= resultLimit) {
      return true;
    }

    const haystack = caseSensitive || matcher ? line : line.toLowerCase();

    let cursor = 0;

    if (matcher) {
      matcher.lastIndex = 0;
    }

    while (matches.length < resultLimit) {
      const match = matcher?.exec(line);
      const start = matcher ? (match?.index ?? -1) : haystack.indexOf(needle, cursor);

      if (start < 0) {
        return false;
      }

      const length = match?.[0].length ?? query.length;
      const row = { path, lineNumber, line, startColumn: start + 1, endColumn: start + length + 1 };

      // Count each complete row once, including JSON escapes, UTF-8 and the separating comma.
      remainingBytes -= Buffer.byteLength(JSON.stringify(row)) + (matches.length ? 1 : 0);

      if (remainingBytes < 0) {
        return true;
      }

      matches.push(row);

      if (remainingBytes === 0) {
        return true;
      }

      if (!matcher) {
        cursor = start + needle.length;
      } else if (!length) {
        // A global exec does not advance after an empty match. RE2 consumes whole code points.
        if (start === line.length) {
          break;
        }

        matcher.lastIndex = start + (matcher.unicode && line.codePointAt(start)! > 0xffff ? 2 : 1);
      }
    }

    return matches.length >= resultLimit;
  }

  return { matches, scanLine };
}
