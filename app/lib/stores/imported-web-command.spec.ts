import { describe, expect, it } from 'vitest';
import { importedWebCommand } from './imported-web-command';

describe('imported HTTP project entries', () => {
  const resolve = (files: string[], web?: string) => importedWebCommand((path) => files.includes(path), web);
  const go = ['go.mod', 'cmd/server/main.go'];
  const rust = ['Cargo.toml', 'src/bin/server.rs'];

  it('selects only the conventional server target', () => {
    expect(resolve(go)?.args.slice(-3)).toEqual(['run', '-mod=readonly', './cmd/server']);
    expect(resolve(rust)?.args.slice(-4)).toEqual(['run', '--offline', '--bin', 'server']);
    expect(resolve([...go, ...rust])).toBeUndefined();
    expect(resolve([...rust, 'rust-toolchain.toml'])).toBeUndefined();
  });

  it('keeps a leading dash in a Node entry filename from becoming an option', () => {
    expect(resolve(['-server.js'], 'web: node -server.js')).toEqual({ command: 'node', args: ['./-server.js'] });
  });

  it('requires a web declaration for generic entry files', () => {
    expect(resolve(['go.mod', 'main.go'])).toBeUndefined();
    expect(resolve(['Cargo.toml', 'src/main.rs'])).toBeUndefined();
    expect(resolve(['app.py', 'main.py'])).toBeUndefined();
  });

  it('honours an explicit process when both server targets exist', () => {
    expect(resolve([...go, ...rust], 'worker: node jobs.js\nweb: cargo run --bin server')?.label).toBe(
      'cargo run --bin server',
    );
  });
});
