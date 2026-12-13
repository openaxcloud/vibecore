import assert from 'node:assert/strict';
import { latestModelOutput } from '~/lib/model-output-evidence';

export function acceptance(env: NodeJS.ProcessEnv) {
  assert.equal(env.VC_AUTHORIZED_LIVE_GENERATION, '1', 'An authorized real model trial is required');

  const values = ['VC_TRIAL_PROMPT', 'VC_TRIAL_BUTTON', 'VC_TRIAL_BEFORE', 'VC_TRIAL_AFTER'].map((key) => {
    const value = env[key]?.trim();
    assert(value && value.length <= 8000, 'Missing or oversized trial input: ' + key);

    return value;
  });

  const [prompt, button, before, after] = values;
  assert.notEqual(before, after);

  return { prompt, button, before, after };
}

export function completedFiles(stream: string, baseline: Set<string>) {
  const annotations = [];

  let text = '';

  for (const line of stream.split('\n')) {
    if (line.startsWith('8:')) {
      annotations.push(...JSON.parse(line.slice(2)));
    }

    if (line.startsWith('3:')) {
      throw new Error('Chat stream returned an error');
    }

    if (line.startsWith('0:')) {
      text += JSON.parse(line.slice(2));
    }
  }

  const terminal = annotations.filter((a) => a.type === 'streamTerminal');
  assert.equal(terminal.length, 1);

  const [end] = terminal;
  assert(end.status === 'complete' && end.fileActions > 0 && end.messageId);
  assert(latestModelOutput(annotations, end.messageId), 'Missing model text output receipt');

  const paths = new Set<string>();

  for (const [, attrs] of text.matchAll(/<boltAction\b([^>]*)>/g)) {
    if (!/\btype=["']file["']/.test(attrs)) {
      continue;
    }

    const path = /\bfilePath=["']([^"']+)["']/.exec(attrs)?.[1]?.replace(/^\.\//, '');

    if (path && !baseline.has(path) && /\.(?:jsx?|tsx?|html|vue|svelte)$/.test(path)) {
      paths.add(path);
    }
  }
  assert(paths.size, 'No new application source in the completed model turn');

  return paths;
}

export function projectRelativePath(path: string) {
  return path.split('/').every((part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..');
}

export function editableSource(path: string, text: string, label: string) {
  return projectRelativePath(path) && label.length > 0 && text.split(label).length === 2;
}
