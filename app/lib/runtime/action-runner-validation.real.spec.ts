import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { RuntimeAdapter } from '@vibecore/runtime-contract';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActionRunner } from './action-runner';
import { StreamingMessageParser, type ActionCallbackData } from './message-parser';
import type { BoltShell } from '~/utils/shell';

const healthyApp = 'export default function App() { return "healthy"; }\n';
const invalidApp = 'export default function App() { return <main>unfinished; }';

let directory: string;
let runner: ActionRunner;
let runtime: RuntimeAdapter;
let repairs: ReturnType<typeof vi.fn>;

const action = (id: string, content: string, filePath = 'src/App.tsx'): ActionCallbackData => ({
  messageId: 'isolated-turn',
  artifactId: 'isolated-artifact',
  actionId: id,
  action: { type: 'file', filePath, content },
});

function build() {
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      TMPDIR: directory,
      npm_config_offline: 'true',
      npm_config_cache: join(directory, '.npm-cache'),
    },
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(result.status, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`).toBe(0);
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'validated-generation-'));
  await mkdir(join(directory, 'src'));
  await symlink(resolve('node_modules'), join(directory, 'node_modules'));
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ private: true, type: 'module', scripts: { build: 'vite build' } }),
  );
  await writeFile(
    join(directory, 'index.html'),
    '<div id="root"></div><script type="module" src="/src/main.ts"></script>',
  );
  await writeFile(
    join(directory, 'src/main.ts'),
    'import App from "./App"; import "./styles.css"; document.getElementById("root")!.textContent = App();',
  );
  await writeFile(join(directory, 'src/App.tsx'), healthyApp);
  await writeFile(join(directory, 'src/styles.css'), '.panel { color: red; }\n');

  // Enable Vite's actual PostCSS parser, without installing or invoking any external plugin.
  await writeFile(
    join(directory, 'postcss.config.mjs'),
    'export default {plugins:[{postcssPlugin:"isolated-parser-fixture",Once(){}}]};',
  );
  repairs = vi.fn(async (url: string) => {
    expect(url).toBe('/api/agent/self-repair');
    return new Response(JSON.stringify({ content: invalidApp }), { headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', repairs);
  runtime = {
    workdir: directory,
    createDirectory: vi.fn(async (path: string) => {
      await mkdir(join(directory, path), { recursive: true });
    }),
    writeFile: vi.fn(async (path: string, content: string) => {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), content);
    }),
    readFile: vi.fn(async (path: string) => ({ content: await readFile(join(directory, path), 'utf8') })),
  } as unknown as RuntimeAdapter;
  runner = new ActionRunner(
    runtime,
    () => ({}) as BoltShell,
    undefined,
    undefined,
    undefined,
    undefined,
    'isolated-fixture',
  );
});

afterEach(async () => {
  runner?.abortAll();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

it('preserves a healthy workspace through invalid streaming and final repair exhaustion, then accepts a valid retry', async () => {
  build();

  const invalid = action('invalid', invalidApp);
  runner.addAction(invalid);
  await runner.runAction(invalid, true);
  expect(await readFile(join(directory, 'src/App.tsx'), 'utf8')).toBe(healthyApp);
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(repairs).not.toHaveBeenCalled();
  await runner.runAction(invalid, false);
  expect(repairs).toHaveBeenCalledTimes(2);
  expect(runner.actions.get().invalid.status).toBe('failed');
  expect(runner.consumeConfirmedFileWrite('invalid')).toBeUndefined();
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(await readFile(join(directory, 'src/App.tsx'), 'utf8')).toBe(healthyApp);
  build();

  const valid = action('explicit-retry', 'export default function App(){ return "valid retry"; }');
  runner.addAction(valid);
  await runner.runAction(valid, true);
  expect(runtime.writeFile).not.toHaveBeenCalled();
  await runner.runAction(valid, false);
  expect(runner.actions.get()['explicit-retry'].status).toBe('complete');
  expect(runtime.writeFile).toHaveBeenCalledTimes(1);
  expect(await readFile(join(directory, 'src/App.tsx'), 'utf8')).toContain('valid retry');
  expect(runner.consumeConfirmedFileWrite('explicit-retry')?.filePath).toBe('src/App.tsx');
  expect(runner.consumeConfirmedFileWrite('explicit-retry')).toBeUndefined();
  expect(repairs).toHaveBeenCalledTimes(2);
  build();
});

it('rejects truncated CSS without replacing a complete stylesheet or multiplying the repair budget', async () => {
  const baseline = await readFile(join(directory, 'src/styles.css'), 'utf8');
  repairs.mockImplementation(
    async () =>
      new Response(JSON.stringify({ content: '.panel { color: red;' }), {
        headers: { 'content-type': 'application/json' },
      }),
  );

  const invalid = action('css', '.panel { color: red;', 'src/styles.css');
  runner.addAction(invalid);
  await runner.runAction(invalid, true);
  await runner.runAction(invalid, false);
  expect(runner.actions.get().css.status).toBe('failed');
  expect(repairs).toHaveBeenCalledTimes(2);
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(await readFile(join(directory, 'src/styles.css'), 'utf8')).toBe(baseline);
  expect(runner.consumeConfirmedFileWrite('css')).toBeUndefined();
  build();
});

it('does not roll back a concurrent valid edit after an invalid repair', async () => {
  const concurrent = 'export default function App(){ return "concurrent edit"; }';
  repairs.mockImplementation(async () => {
    await writeFile(join(directory, 'src/App.tsx'), concurrent);
    return new Response(JSON.stringify({ content: invalidApp }), { headers: { 'content-type': 'application/json' } });
  });

  const invalid = action('concurrent', invalidApp);
  runner.addAction(invalid);
  await runner.runAction(invalid, false);
  expect(runner.actions.get().concurrent.status).toBe('failed');
  expect(await readFile(join(directory, 'src/App.tsx'), 'utf8')).toBe(concurrent);
  expect(runtime.writeFile).not.toHaveBeenCalled();
  build();
});

it('does not repair or write repeated source whose final repaired payload was already validated', async () => {
  repairs.mockImplementation(
    async () =>
      new Response(JSON.stringify({ content: healthyApp }), {
        headers: { 'content-type': 'application/json' },
      }),
  );

  const first = action('repaired-first', invalidApp);
  runner.addAction(first);
  await runner.runAction(first, false);
  expect(runner.actions.get()['repaired-first'].status).toBe('complete');
  expect(repairs).toHaveBeenCalledTimes(1);
  expect(runtime.writeFile).toHaveBeenCalledTimes(1);
  expect(runner.consumeConfirmedFileWrite('repaired-first')?.filePath).toBe('src/App.tsx');

  const duplicate = action('repaired-duplicate', invalidApp);
  runner.addAction(duplicate);
  await runner.runAction(duplicate, false);
  expect(repairs).toHaveBeenCalledTimes(1);
  expect(runtime.writeFile).toHaveBeenCalledTimes(1);
  expect(runner.consumeConfirmedFileWrite('repaired-duplicate')).toBeUndefined();
  build();
});

it('validates a nested file before mutating its parent and accepts a corrected action', async () => {
  const path = 'src/pages/Home.tsx';

  const runReply = async (turn: string, source: string) => {
    const closed = vi.fn<(data: ActionCallbackData) => void>();
    const parser = new StreamingMessageParser({ callbacks: { onActionClose: closed } });
    parser.parse(
      turn,
      `<boltArtifact id="portfolio" title="Portfolio"><boltAction type="file" filePath="${path}">${source}</boltAction></boltArtifact>`,
    );
    expect(closed).toHaveBeenCalledTimes(1);

    const [data] = closed.mock.calls[0];
    runner.addAction(data);
    await runner.runAction(data, false);

    return runner.actions.get()[data.actionId].status;
  };

  expect(await runReply('invalid', invalidApp)).toBe('failed');
  await expect(stat(join(directory, 'src/pages'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(runtime.writeFile).not.toHaveBeenCalled();

  // A new runner represents an explicit retry after reopening the workspace.
  runner = new ActionRunner(runtime, () => ({}) as BoltShell);

  const corrected = 'export default function Home() {\n  return <main>Portfolio</main>;\n}\n';
  expect(await runReply('corrected', corrected)).toBe('complete');
  expect(await readFile(join(directory, path), 'utf8')).toBe(corrected);
});

it('preserves a regular file occupying the parent path', async () => {
  const parent = join(directory, 'src/pages');
  await writeFile(parent, 'existing file');

  const data = action('collision', healthyApp, 'src/pages/Home.tsx');
  runner.addAction(data);
  await runner.runAction(data, false);
  expect(runner.actions.get().collision.status).toBe('failed');
  expect(await readFile(parent, 'utf8')).toBe('existing file');
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(runner.consumeConfirmedFileWrite('collision')).toBeUndefined();
});

it('stops before writing when interrupted during parent creation', async () => {
  let entered!: () => void;
  let release!: () => void;

  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(runtime.createDirectory).mockImplementationOnce(async () => {
    entered();
    await resume;
  });

  const data = action('interrupted', healthyApp, 'src/pages/Home.tsx');
  runner.addAction(data);

  const pending = runner.runAction(data, false);
  await started;
  runner.abortAll();
  release();
  await pending;
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(runner.consumeConfirmedFileWrite('interrupted')).toBeUndefined();
});

it.each([402, 403, 503])('stops the repair on a terminal admission refusal (%s)', async (status) => {
  repairs.mockImplementation(async () => new Response(JSON.stringify({ isRetryable: false }), { status }));

  const invalid = action('refused', invalidApp);
  runner.addAction(invalid);
  await runner.runAction(invalid, false);
  expect(repairs).toHaveBeenCalledTimes(1);
  expect(runner.actions.get().refused.status).toBe('failed');
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(await readFile(join(directory, 'src/App.tsx'), 'utf8')).toBe(healthyApp);
});

it('does not resend a repair after the receiver accepted it but the reply was lost', async () => {
  const accepted = vi.fn();
  repairs.mockImplementation(async () => {
    accepted();
    throw new TypeError('synthetic response loss');
  });

  const invalid = action('uncertain', invalidApp);
  runner.addAction(invalid);
  await runner.runAction(invalid, false);
  expect(accepted).toHaveBeenCalledTimes(1);
  expect(runner.actions.get().uncertain.status).toBe('failed');
  expect(runtime.writeFile).not.toHaveBeenCalled();
  expect(await readFile(join(directory, 'src/App.tsx'), 'utf8')).toBe(healthyApp);
});

it('applies the complete filter counter reply and reads both files back from disk', async () => {
  const files = new Map([
    [
      'index.html',
      '<!doctype html>\n<label>Filtre <input id="filter" /></label>\n<output id="count"></output>\n<script type="module" src="/src/filter.js"></script>\n',
    ],
    [
      'src/filter.js',
      `const items = ["rose", "iris", "lis"];
const input = document.querySelector("#filter");
const count = document.querySelector("#count");
function update() {
  const query = input.value.toLowerCase();
  const matches = items.filter((item) => item.includes(query));
  count.textContent = String(matches.length);
}
input.addEventListener("input", update);
update();
`,
    ],
  ]);
  const reply = Array.from(files, ([path, source]) => {
    return `<boltAction type="file" filePath="${path}">${source}</boltAction>`;
  }).join('\n');
  const closed: ActionCallbackData[] = [];
  const parser = new StreamingMessageParser({
    callbacks: {
      onActionOpen: (data) => runner.addAction(data),
      onActionClose: (data) => closed.push(data),
    },
  });
  parser.parse('isolated-turn', `<boltArtifact id="flowers" title="Fleurs">${reply}</boltArtifact>`);
  expect(closed).toHaveLength(files.size);

  const confirmed = [];
  for (const data of closed) {
    runner.addAction(data);
    await runner.runAction(data, false);
    expect(runner.actions.get()[data.actionId].status).toBe('complete');
    confirmed.push(runner.consumeConfirmedFileWrite(data.actionId)?.filePath);
  }

  expect(confirmed).toEqual([...files.keys()]);
  expect(runtime.writeFile).toHaveBeenCalledTimes(files.size);
  expect(repairs).not.toHaveBeenCalled();
  for (const [path, source] of files) {
    expect(await readFile(join(directory, path), 'utf8')).toBe(source);
  }
});
