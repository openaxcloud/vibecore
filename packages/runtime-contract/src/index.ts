export type RuntimeMode = 'webcontainer' | 'remote-kubernetes';

export type WorkspaceStatus = 'booting' | 'starting' | 'running' | 'stopped' | 'error';

export type RuntimeCapability =
  | 'filesystem'
  | 'file-watch'
  | 'commands'
  | 'terminal'
  | 'ports'
  | 'preview'
  | 'snapshots'
  | 'zip-import-export'
  | 'logs';

export interface WorkspaceSession {
  id: string;
  runtimeMode: RuntimeMode;
  status: WorkspaceStatus;
  workdir: string;
  createdAt: string;
  updatedAt: string;
  metadata?: Record<string, unknown>;

  /**
   * True when `startWorkspace` adopted a pod that the manager reported as ALREADY
   * running (a warm/reused pod) rather than one it had to cold-provision and poll
   * to readiness. Lets the IDE reattach to a still-serving workspace on reopen
   * instead of wiping + reseeding it. Undefined when the runtime cannot tell warm
   * from cold (treated as NOT reused — the safe, reseed default).
   */
  reused?: boolean;
}

export interface ListFilesOptions {
  /** Forcer la réconciliation stockage → runtime avant de lister (voir `RuntimeAdapter.listFiles`). */
  reparer?: boolean;
}

export interface FileNode {
  path: string;
  name: string;
  type: 'file' | 'directory';
  size?: number;
  content?: string;
  encoding?: 'utf8' | 'base64' | 'binary';
  children?: FileNode[];
  modifiedAt?: string;
}

export interface FileChange {
  path: string;
  type: 'create' | 'update' | 'delete' | 'rename';
  content?: string;
  oldPath?: string;
  binary?: boolean;
  timestamp?: string;
}

export interface FileSearchMatch {
  path: string;
  lineNumber: number;
  line: string;
  startColumn: number;
  endColumn: number;
}

export interface FileSearchOptions {
  includes?: string[];
  excludes?: string[];
  caseSensitive?: boolean;
  isRegex?: boolean;
  resultLimit?: number;
}

/**
 * Literal search keeps the existing whole-line lowercase semantics (including
 * contextual forms like final sigma). Both offsets refer to the original UTF-16
 * text, even when a match covers only part of an expansion such as İ → i + ◌̇.
 */
export function createLiteralSearchMatcher(query: string, caseSensitive = false) {
  const needle = caseSensitive ? query : query.toLowerCase();

  return (line: string): { start: number; length: number } | null => {
    const text = caseSensitive ? line : line.toLowerCase();
    const index = text.indexOf(needle);

    if (index < 0) {
      return null;
    }

    if (text.length === line.length || !needle.length) {
      return { start: index, length: needle.length };
    }

    /*
     * Only walk matching lines whose length changed. Round partial matches
     * outwards to include the original character, without a per-line index map.
     */
    let start = index;
    let end = index + needle.length;
    let offset = 0;

    for (const character of line) {
      if (offset >= end) {
        break;
      }

      const width = character.toLowerCase().length;

      if (width !== character.length) {
        if (start >= offset) {
          start = Math.max(offset, start - (width - character.length));
        }

        end = Math.max(offset + character.length, end - (width - character.length));
      }

      offset += character.length;
    }

    return { start, length: end - start };
  };
}

export interface CommandRequest {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  terminal?: {
    cols: number;
    rows: number;
  };
  timeoutMs?: number;

  /** Preview service: renewed by authenticated port observation, still idle-bounded. */
  lifecycle?: 'preview-service';

  /*
   * True for the IDE's always-on managed shell (the primary "bolt" terminal
   * where the dev server, installs and agent commands run). It is workspace
   * infrastructure — like Replit's built-in Console/Shell — not a user-opened
   * interactive terminal, so it must NOT consume the user-facing
   * `terminals.concurrent` quota. The server honours this on the terminal
   * socket to avoid free-tier IDEs (limit 1) flapping when the managed shell
   * already occupies the single slot and the user shell can never connect.
   */
  managed?: boolean;

  /*
   * Stable identity of the terminal PANE, reused across every reconnect and
   * remount. The workspace agent keys its persistent shell on `?sessionId`, so a
   * caller that supplies the same `sessionKey` reattaches to its existing shell
   * (scrollback intact) instead of spawning a new one and burning a slot of the
   * per-workspace session budget.
   *
   * Omit it and the adapter falls back to a random per-call id — correct but
   * non-reattachable, which is what BUG-TERM-002 was: every `openTerminal()`
   * minted a fresh identity, so the IDE piled up orphan shells until the budget
   * ran out and every further terminal was rejected with 429.
   */
  sessionKey?: string;
}

export interface CommandEvent {
  type: 'stdout' | 'stderr' | 'exit' | 'error';
  data?: string;
  exitCode?: number;
  error?: RuntimeError;

  /** Source occurrence time; empty for logs whose source time is unknown. */
  timestamp: string;
  timestampSource?: 'source' | 'unknown';
  receivedAt?: string;
  eventId?: string;
}

export interface CommandResult {
  exitCode: number;
  output: string;
  events: CommandEvent[];
}

export interface TerminalSession {
  id: string;
  processId: string;
  cols: number;
  rows: number;
  write(data: string): void | Promise<void>;
  resize(cols: number, rows: number): void | Promise<void>;
  kill(): void | Promise<void>;
  events: AsyncIterable<CommandEvent>;
}

export interface WorkspaceProcess {
  id: string;
  command: string;
  args?: string[];
  cwd?: string;
  status: 'running' | 'exited' | 'killed';
  startedAt?: string;
  exitCode?: number;
}

export interface WorkspacePort {
  port: number;
  type: 'open' | 'close';
  url?: string;
  ready?: boolean;

  /*
   * BUG-RUNTIME-DIVERGENCE — « ce port SERT-il réellement ? »
   *
   * `ready` répond à une AUTRE question : « cet aperçu est-il sûr à afficher ».
   * Il agrège quatre signaux, dont le statut côté manager et le dernier compte
   * rendu de rendu du client. Ces deux-là sont des vetos légitimes pour décider
   * d'afficher ou de relancer un aperçu — et hors sujet pour décider si l'on
   * peut ADOPTER un pod chaud plutôt que de l'effacer : le statut manager
   * retarde notoirement à la réouverture, et le beacon reflète le rendu de la
   * page PRÉCÉDENTE.
   *
   * `serving` ne porte que les deux signaux qui répondent à la question
   * d'adoption : le port répond à une sonde ET un processus vivant le détient.
   * Absent quand le runtime ne sait pas le calculer (WebContainer, API
   * antérieure) : l'appelant retombe alors sur `ready`.
   */
  serving?: boolean;
}

export interface PreviewRoute {
  port: number;
  url: string;
  ready: boolean;
}

export interface Snapshot {
  id: string;
  workspaceId: string;
  createdAt: string;
  files: FileNode[];
  metadata?: Record<string, unknown>;
}

export interface RuntimePatchOperation {
  type: 'write' | 'delete' | 'rename' | 'move';
  path: string;
  content?: string;
  newPath?: string;
}

export interface RuntimePatch {
  operations: RuntimePatchOperation[];
}

export class RuntimeError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly details?: unknown;

  constructor(message: string, options: { code?: string; status?: number; details?: unknown; cause?: unknown } = {}) {
    super(message, { cause: options.cause });
    this.name = 'RuntimeError';
    this.code = options.code ?? 'RUNTIME_ERROR';
    this.status = options.status;
    this.details = options.details;
  }
}

export interface FileWriteReceipt {
  persistence?: 'manifest' | 'runtime-only';
}

export interface RuntimeAdapter {
  readonly mode: RuntimeMode;
  readonly workdir: string;
  readonly capabilities: RuntimeCapability[];

  /**
   * Whether this adapter is bound to a workspace yet. The remote adapter created
   * as the module singleton (before ProjectWorkspaceProvider.configureRuntime
   * wires the project-scoped adapter) has no workspace id, so starting a file/
   * port watch on it throws "Remote workspace has not been started". Stores probe
   * this to skip watching until a real workspace is configured. Optional —
   * runtimes that are always workspace-bound (WebContainer) may omit it.
   */
  hasWorkspaceId?(): boolean;

  boot(): Promise<void>;
  startWorkspace(session?: Partial<WorkspaceSession>): Promise<WorkspaceSession>;
  stopWorkspace(workspaceId?: string): Promise<void>;
  restartWorkspace(workspaceId?: string): Promise<WorkspaceSession>;
  getWorkspaceStatus(workspaceId?: string): Promise<WorkspaceSession>;

  /**
   * `reparer` — BUG-IDE-007 : un « Actualiser les fichiers » demandé par
   * l'utilisateur est une demande de RÉPARATION, pas une simple relecture. Le
   * runtime distant force alors la réconciliation stockage durable → pod (les
   * fichiers que le projet possède et que le pod n'a pas) avant de lister.
   * Les runtimes locaux, qui n'ont pas de second exemplaire, l'ignorent.
   */
  listFiles(path?: string, options?: ListFilesOptions): Promise<FileNode[]>;

  /**
   * Request base64 explicitly for downloads to preserve every byte, including a UTF-8 BOM.
   * Reject a text response in this mode if an older server ignores the request.
   * By default, binary files (images/fonts/wasm) come back base64-
   * encoded with `encoding: 'base64'`; text comes back as utf8 (encoding 'utf8'
   * or omitted). Callers that only handle text take `.content`; callers that
   * hydrate a file-store entry must set `isBinary` from `encoding === 'base64'`.
   */
  readFile(path: string, options?: { encoding: 'base64' }): Promise<{ content: string; encoding?: 'utf8' | 'base64' }>;

  /** Save an editor buffer only while the previously read text still matches. */
  writeFileIfCurrent?(path: string, content: string, previous: string, receipt?: FileWriteReceipt): Promise<void>;

  /**
   * Le troisième paramètre est UNION et non remplacé, pour ne pas casser le
   * chemin des binaires : les adaptateurs locaux y reçoivent déjà un encodage
   * (`'base64'` pour les images, décodé avant écriture — un test le garde).
   *
   * La forme OBJET porte le marqueur de BUG-CREATE-010 : `streaming: true` sur
   * une écriture émise pendant le flux de génération. L'API rend l'archive du
   * projet durable sur une écriture humaine et PAS sur une écriture de flux, où
   * il y a une requête par fragment et par fichier. Une implémentation qui
   * ignore le marqueur reste correcte : l'écriture est alors traitée comme
   * humaine, ce qui est le défaut sûr.
   */
  writeFile(
    path: string,
    content: string,
    options?: 'utf8' | 'base64' | { streaming?: boolean },
    receipt?: FileWriteReceipt,
  ): Promise<void>;
  createFile(path: string, content?: string): Promise<void>;
  createDirectory(path: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  renameFile(path: string, newPath: string): Promise<void>;
  moveFile(path: string, newPath: string): Promise<void>;
  searchFiles(query: string, options?: FileSearchOptions): Promise<FileSearchMatch[]>;
  watchFiles(paths: string[], onChange: (change: FileChange) => void): Promise<() => void>;
  applyPatch(patch: RuntimePatch): Promise<FileChange[]>;

  runCommand(request: CommandRequest): Promise<CommandResult>;
  streamCommand(request: CommandRequest): AsyncIterable<CommandEvent>;
  openTerminal(request?: Partial<CommandRequest>): Promise<TerminalSession>;
  resizeTerminal(terminalId: string, cols: number, rows: number): Promise<void>;
  killProcess(processId: string): Promise<void>;
  listProcesses(): Promise<WorkspaceProcess[]>;

  listPorts(): Promise<WorkspacePort[]>;
  watchPorts(onChange: (port: WorkspacePort) => void): Promise<() => void>;
  getPreviewUrl(port: number): Promise<PreviewRoute>;

  createSnapshot(label?: string): Promise<Snapshot>;
  restoreSnapshot(snapshotId: string): Promise<void>;
  exportZip(path?: string): Promise<Uint8Array>;

  /** Bootstrap from the current project, without replacing existing runtime files. */
  seedProjectZip?(data: Uint8Array): Promise<void>;
  importZip(data: Uint8Array, targetPath?: string): Promise<void>;
}

const HEAD_TAIL_OBSOLETE = /\b(head|tail)\s+-(\d+)(?=[\s;|&)]|$)/g;
const POSIX_SHELLS = new Set(['ash', 'bash', 'jsh', 'sh', 'zsh']);

/**
 * Normalize known shell dialect quirks before commands reach WebContainer jsh,
 * BusyBox, or the remote workspace-agent. The rewrite is intentionally narrow:
 * obsolete `head -20` / `tail -20` syntax is converted to the POSIX form while
 * quoted user text remains byte-for-byte unchanged.
 */
export function normalizeShellCommand(command: string): string {
  if (!command || typeof command !== 'string') {
    return command;
  }

  let normalized = '';
  let unquoted = '';
  let quote: '"' | "'" | null = null;
  let escape = false;

  const flushUnquoted = () => {
    normalized += unquoted.replace(
      HEAD_TAIL_OBSOLETE,
      (_match, utility: string, count: string) => `${utility} -n ${count}`,
    );
    unquoted = '';
  };

  for (const char of command) {
    if (escape) {
      if (quote) {
        normalized += char;
      } else {
        unquoted += char;
      }

      escape = false;
      continue;
    }

    if (char === '\\') {
      if (quote) {
        normalized += char;
      } else {
        unquoted += char;
      }

      escape = true;
      continue;
    }

    if (quote) {
      normalized += char;

      if (char === quote) {
        quote = null;
      }

      continue;
    }

    if (char === '"' || char === "'") {
      flushUnquoted();
      quote = char;
      normalized += char;
      continue;
    }

    unquoted += char;
  }

  flushUnquoted();

  return normalized;
}

export function splitPipeSegments(command: string): string[] {
  const segments: string[] = [];

  let buffer = '';
  let quote: '"' | "'" | null = null;
  let escape = false;

  for (const char of command) {
    if (escape) {
      buffer += char;
      escape = false;
      continue;
    }

    if (char === '\\') {
      buffer += char;
      escape = true;
      continue;
    }

    if (quote) {
      buffer += char;

      if (char === quote) {
        quote = null;
      }

      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
      continue;
    }

    if (char === '|') {
      segments.push(buffer.trim());
      buffer = '';
      continue;
    }

    buffer += char;
  }

  if (buffer.trim()) {
    segments.push(buffer.trim());
  }

  return segments;
}

export function normalizeShellCommandArgs(command: string, args: string[] = []): string[] {
  if (!args.length) {
    return args;
  }

  const shellIndex = findShellInvocationIndex(command, args);

  if (shellIndex === null) {
    return args;
  }

  const commandFlagIndex = args.findIndex((arg, index) => index >= shellIndex && /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));

  if (commandFlagIndex === -1 || typeof args[commandFlagIndex + 1] !== 'string') {
    return args;
  }

  const normalizedCommand = normalizeShellCommand(args[commandFlagIndex + 1]);

  if (normalizedCommand === args[commandFlagIndex + 1]) {
    return args;
  }

  const normalizedArgs = [...args];
  normalizedArgs[commandFlagIndex + 1] = normalizedCommand;

  return normalizedArgs;
}

export function normalizeShellCommandRequest<T extends { command: string; args?: string[] }>(request: T): T {
  const originalArgs = request.args ?? [];
  const normalizedArgs = normalizeShellCommandArgs(request.command, originalArgs);

  if (normalizedArgs === originalArgs) {
    return request;
  }

  return { ...request, args: normalizedArgs };
}

function findShellInvocationIndex(command: string, args: string[]): number | null {
  const commandName = baseCommandName(command);

  if (POSIX_SHELLS.has(commandName)) {
    return 0;
  }

  if (commandName !== 'env') {
    return null;
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (!arg || arg === '-' || arg.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
      continue;
    }

    return POSIX_SHELLS.has(baseCommandName(arg)) ? index : null;
  }

  return null;
}

function baseCommandName(command: string): string {
  return command.split(/[\\/]/).pop()?.toLowerCase() ?? command.toLowerCase();
}
