// Deliberately accept only argv forms we can launch directly, without a shell.
export function importedWebCommand(has: (path: string) => boolean, procfile?: string) {
  const web = procfile?.split(/\r?\n/).filter((line) => /^web\s*:/.test(line));
  const declared = web?.length === 1 ? web[0].slice(web[0].indexOf(':') + 1).trim() : undefined;

  if (procfile !== undefined && !declared) {
    return undefined;
  }

  const npmScript = /^npm (?:run (dev|start)|start)$/.exec(declared ?? '');

  if (npmScript && has('package.json')) {
    return { command: 'npm', args: ['run', npmScript[1] ?? 'start'] };
  }

  const python = /^python3 (app\.py|main\.py)$/.exec(declared ?? '');

  const node = /^node ([A-Za-z0-9_-]+\.(?:js|mjs|cjs))$/.exec(declared ?? '');

  if (node && has(node[1])) {
    return { command: 'node', args: [node[1].startsWith('-') ? `./${node[1]}` : node[1]] };
  }

  if (python && has(python[1])) {
    return { command: 'python3', args: [python[1]] };
  }

  const goTarget = declared === 'go run .' ? '.' : './cmd/server';
  const goEntry = goTarget === '.' ? 'main.go' : 'cmd/server/main.go';
  const go = has('go.mod') && has(goEntry) && (!declared || declared === `go run ${goTarget}`);
  const defaultBin = declared === 'cargo run';
  const rustEntry = defaultBin ? 'src/main.rs' : 'src/bin/server.rs';

  const rust =
    has('Cargo.toml') &&
    has(rustEntry) &&
    !has('rust-toolchain') &&
    !has('rust-toolchain.toml') &&
    (!declared || defaultBin || declared === 'cargo run --bin server');

  if (go && !rust) {
    return {
      command: 'env',
      label: ['go', 'run', goTarget].join(' '),
      args: [
        'GOTOOLCHAIN=local',
        'GOPROXY=off',
        'GONOPROXY=none',
        'GOVCS=*:off',
        'go',
        'run',
        '-mod=readonly',
        goTarget,
      ],
    };
  }

  if (rust && !go) {
    return {
      command: 'env',
      label: ['cargo', 'run', ...(defaultBin ? [] : ['--bin', 'server'])].join(' '),
      args: ['RUSTUP_AUTO_INSTALL=0', 'cargo', 'run', '--offline', ...(defaultBin ? [] : ['--bin', 'server'])],
    };
  }

  return undefined;
}
