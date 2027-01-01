import { Check, Copy, Play, Table2, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useFetcher } from 'react-router';
import { CreateTableForm } from './CreateTableForm';
import { InsertRowForm, hasInsertMetadata } from './InsertRowForm';
import { QueryHistoryControl } from './QueryHistoryControl';
import { clearQueryHistory, readQueryHistory, recordQueryHistory, removeQueryHistory } from './query-history';
import { formatQueryCell, normalizeRows, type QueryResult } from './query-result';
import { columnLookupKey, quoteIdentifier, rowUpdateSql, tableSql } from './sql-grid';
import { colonnesDuSchema, tablesDuSchema, type ColonneDuSchema, type TableDuSchema } from './tables-du-schema';
import { ConfirmationDialog } from '~/components/ui/Dialog';
import { EmptyState } from '~/components/ui/EmptyState';
import Popover from '~/components/ui/Popover';
import { formatDatabaseStudioCopy, getDatabaseStudioCopy } from '~/lib/i18n/catalogs/database-studio';
import { classNames } from '~/utils/classNames';

/*
 * DatabaseStudio — the "My Data" surface of the Replit-parity Database panel,
 * wired to the REAL infra routes via the IDE database panel proxy:
 *   GET  /api/projects/:id/ide-panel/database              → connections
 *   GET  /api/projects/:id/ide-panel/database?schemaKey=K  → schema (tables/cols)
 *   POST /api/projects/:id/ide-panel/database {intent:query, connectionKey, query}
 * Native DB (key=DATABASE_URL) and external (Supabase/Neon) connections use the
 * same API. Zero mock. Rendering is defensive about the exact payload shape so it
 * survives backend field naming differences.
 */

type Conn = { key: string; label: string; kind: string; declaredKind?: string };

/* La taille de page de Replit, reprise telle quelle : « 50 / 0 » sous la grille. */
const LIGNES_PAR_PAGE = 50;

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Pull a connections list out of the (envelope-wrapped) panel payload, tolerant of shapes. */
export function readConnections(data: unknown): Conn[] {
  const root = (data && typeof data === 'object' ? (data as Record<string, unknown>) : {}) as Record<string, unknown>;
  const container = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;

  /*
   * ⚠️ `databases ?? connections` a l'air juste et ne l'est pas : `??` ne
   * retombe que sur `null` / `undefined`, JAMAIS sur un tableau VIDE. Or la
   * route rend `databases: []` dans le cas NORMAL — cette clé ne porte qu'une
   * instance en cours de provisionnement. `connections`, la vraie liste,
   * n'était donc jamais lue.
   *
   * Conséquence mesurée le 09/09 : `connectionKey` restait vide, le studio ne
   * demandait aucun schéma, et « Mes données » affichait « aucune table » sur
   * une base qui en a 127. Le panneau ne se plaignait de rien — il n'avait
   * simplement rien demandé.
   *
   * `connections` d'abord ; `databases` seulement s'il n'y a pas de connexion,
   * c'est-à-dire pendant le provisionnement.
   */
  const reelles = asArray(container.connections);
  const raw = reelles.length ? reelles : asArray(container.databases);

  const conns = raw
    .map((d) => {
      const o = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
      const key = String(o.key ?? o.connectionKey ?? o.id ?? o.name ?? '');
      const label = String(o.label ?? o.name ?? o.displayName ?? key);

      return key
        ? {
            key,
            label,
            kind: String(o.kind ?? 'postgres'),
            ...(typeof o.kind === 'string' ? { declaredKind: o.kind } : {}),
          }
        : null;
    })
    .filter((c): c is Conn => Boolean(c));

  /*
   * Return the REAL connections only. This used to fabricate a default
   * [{ key: 'DATABASE_URL' }] when empty ("always expose the native connection"),
   * so the SQL editor offered a connection — and ran queries — against a
   * DATABASE_URL that may not exist (same false-state class as the fake
   * "Production Database" card). The My Data tab is only reachable from a real
   * database now, so an empty list means "no connection" and must render as such.
   */
  return conns;
}

/*
 * RP-DB-06 — la lecture du schéma vivait ICI, en double du module partagé, et
 * avec le MÊME défaut que celui corrigé dans l'onglet Aperçu : elle cherchait
 * `table.name` et `table.columns`, alors que l'API rend `table_name` et une
 * liste de colonnes PLATE, commune à toutes les tables. Les deux formes ne se
 * rencontraient jamais. Mesuré le 09/09 sur une vraie base : 127 tables et
 * 1000 colonnes dans la charge utile, ZÉRO table dans le rail.
 *
 * Corriger la première occurrence sans chercher la seconde, c'était corriger
 * un symptôme. Il n'y a plus qu'un lecteur : `tables-du-schema.ts`.
 */
/*
 * Pragmatic destructive-statement detector: strip string literals ('…' with ''
 * escapes), quoted identifiers ("…"), and comments (`--`, C-style) BEFORE testing for
 * destructive keywords, so `SELECT 'DROP TABLE'` or a `-- delete later` comment
 * does not prompt. Known limits: dollar-quoted strings ($$…$$), backslash
 * escapes, and dialect-specific quoting are NOT stripped — a destructive word
 * inside those can still over-prompt, which fails safe (extra confirmation).
 */
const DESTRUCTIVE_SQL_KEYWORDS = /\b(DROP|DELETE|TRUNCATE|ALTER|UPDATE)\b/i;

function isDestructiveSql(query: string): boolean {
  const stripped = query
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');

  return DESTRUCTIVE_SQL_KEYWORDS.test(stripped);
}

/*
 * Serialize a result grid to RFC-4180 CSV (quote fields with comma/quote/newline;
 * escape quotes by doubling). BigInts/objects fall back to String()/JSON.
 */
function toCsv(columns: string[], rows: unknown[][]): string {
  const cell = (value: unknown): string => {
    if (value == null) {
      return '';
    }

    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);

    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };

  return [columns.map(cell).join(','), ...rows.map((row) => row.map(cell).join(','))].join('\n');
}

function downloadCsv(columns: string[], rows: unknown[][]): void {
  const blob = new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'query-result.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

/*
 * G15 — full-value popover for truncated result cells.
 * The results <td> clips at max-w-[280px] via `truncate`; at the table's 12px mono
 * type (~7.5px/char) minus the px-3 padding that is roughly 35 characters, so only
 * values longer than this threshold — the ones actually being cut off — get the
 * click-to-expand affordance. NULL/empty cells keep their plain rendering.
 */
const CELL_TRUNCATION_THRESHOLD = 35;

function CopyCellValueButton({ value }: { value: string }) {
  const { i18n } = useTranslation();
  const copy = getDatabaseStudioCopy(i18n.resolvedLanguage ?? i18n.language);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return undefined;
    }

    const timer = window.setTimeout(() => setCopied(false), 1500);

    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => {});
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-bolt-elements-borderColor px-2 py-1 text-[11px] text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
    >
      {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
      {copied ? copy['databaseStudio.copied'] : copy['databaseStudio.copy']}
    </button>
  );
}

/** Read-mode cell value: plain text, or a popover exposing the full value when truncated. */
function CellValue({ value }: { value: string }) {
  const { i18n } = useTranslation();
  const copy = getDatabaseStudioCopy(i18n.resolvedLanguage ?? i18n.language);

  if (value.length <= CELL_TRUNCATION_THRESHOLD) {
    return <>{value}</>;
  }

  return (
    <Popover
      side="bottom"
      align="start"
      testId="db-cell-full-value"
      contentClassName="w-[420px]"
      trigger={
        <button
          type="button"
          title={copy['databaseStudio.showFullValue']}
          className="block w-full cursor-pointer truncate text-left underline decoration-dotted underline-offset-2 hover:text-bolt-elements-textPrimary"
        >
          {value}
        </button>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-bolt-elements-textTertiary">
            {copy['databaseStudio.fullValue']}
          </span>
          <CopyCellValueButton value={value} />
        </div>
        <pre
          className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md bg-bolt-elements-background-depth-1 p-2 text-[12px] leading-relaxed text-bolt-elements-textPrimary"
          style={{ fontFamily: 'var(--vc-font-code)' }}
        >
          {value}
        </pre>
      </div>
    </Popover>
  );
}

type DatabaseStudioProps = {
  projectId: string;
  schemaFourni?: unknown;
  connexionFournie?: string;

  /** Inspection failed. Only the owning workbench may retry this connection. */
  onRetrySchema?: () => void;
};

export function DatabaseStudio(props: DatabaseStudioProps) {
  return <DatabaseSession key={`${props.projectId}:${props.connexionFournie ?? ''}`} {...props} />;
}

function DatabaseSession(props: DatabaseStudioProps) {
  const [connection, setConnection] = useState(props.connexionFournie);

  return (
    <ConnectionStudio
      key={connection ?? ''}
      {...props}
      connexionFournie={connection}
      schemaFourni={connection === props.connexionFournie ? props.schemaFourni : undefined}
      onConnectionChange={setConnection}
    />
  );
}

function ConnectionStudio({
  projectId,
  schemaFourni,
  connexionFournie,
  onConnectionChange,
  onRetrySchema,
}: DatabaseStudioProps & { onConnectionChange: (key: string) => void }) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getDatabaseStudioCopy(language);

  const text = (template: string, values: Readonly<Record<string, string | number>> = {}) =>
    formatDatabaseStudioCopy(template, values);

  const base = `/api/projects/${encodeURIComponent(projectId)}/ide-panel/database`;
  const connFetcher = useFetcher();
  const inspectionFailed = Boolean(onRetrySchema);
  const schemaFetcher = useFetcher();

  /*
   * The ide-panel proxy returns { ok, result: { columns, rows, rowCount }, error? }
   * (the query result is NESTED under `result`, not spread flat).
   */
  const queryFetcher = useFetcher<{ ok?: boolean; result?: QueryResult; error?: string }>();

  const [connectionKey, setConnectionKey] = useState(connexionFournie ?? '');
  const [sql, setSql] = useState('SELECT 1;');

  /*
   * G14: per-project MRU of successfully executed statements. Loaded
   * post-hydration (SSR renders an empty history, avoiding a mismatch);
   * the statement is only recorded once its round-trip comes back clean.
   */
  const [history, setHistory] = useState<string[]>([]);
  const pendingHistoryRef = useRef<string | null>(null);

  useEffect(() => {
    setHistory(readQueryHistory(projectId));
  }, [projectId]);

  // Table currently browsed (set on a table click) — enables row edit/insert against it.
  const [selectedTable, setSelectedTable] = useState<TableDuSchema | null>(null);

  /*
   * RP-DB-06 — Replit parcourt une table par PAGES et l'affiche : « 50 / 0 ».
   * Nous lancions un `LIMIT 100` sans décalage et sans rien montrer : au-delà
   * de cent lignes, la suite n'existait pas pour l'utilisateur, et rien à
   * l'écran ne disait qu'il en manquait.
   */
  const [decalage, setDecalage] = useState(0);
  const [editMode, setEditMode] = useState(false);
  const [creatingTable, setCreatingTable] = useState(false);
  const [insertingScope, setInsertingScope] = useState<string | null>(null);

  const [insertionSnapshot, setInsertionSnapshot] = useState<{ scope: string; columns: ColonneDuSchema[] } | null>(
    null,
  );

  // Destructive statement awaiting user confirmation (null = no dialog).
  const [pendingSql, setPendingSql] = useState<string | null>(null);

  useEffect(() => {
    if (!inspectionFailed && connFetcher.state === 'idle' && !connFetcher.data) {
      connFetcher.load(base);
    }
  }, [connFetcher, base, inspectionFailed]);

  const connectionData = inspectionFailed ? schemaFourni : connFetcher.data;
  const connections = useMemo(() => readConnections(connectionData), [connectionData]);

  useEffect(() => {
    if (connectionKey) {
      return;
    }

    if (connexionFournie) {
      setConnectionKey(connexionFournie);
      return;
    }

    if (connections.length) {
      setConnectionKey(connections[0].key);
    }
  }, [connections, connectionKey, connexionFournie]);

  const sourceDuSchema = schemaFetcher.data ?? schemaFourni;
  const tables = useMemo(() => tablesDuSchema(sourceDuSchema), [sourceDuSchema]);
  const colonnesParTable = useMemo(() => colonnesDuSchema(sourceDuSchema), [sourceDuSchema]);
  const loadingSchema = schemaFetcher.state !== 'idle';

  // Connection/schema fetch failure surfaced by the ide-panel proxy envelope ({ ok, error }).
  const schemaError =
    schemaFetcher.data && typeof schemaFetcher.data === 'object'
      ? ((schemaFetcher.data as { error?: unknown }).error as string | undefined)
      : undefined;

  const visibleSchemaError = inspectionFailed || schemaError ? copy['databaseStudio.safeConnectionError'] : undefined;

  const connectionError = connFetcher.data && typeof connFetcher.data === 'object' && 'error' in connFetcher.data;
  const running = queryFetcher.state !== 'idle';

  const loadSchema = (key: string) => {
    if (key) {
      schemaFetcher.load(`${base}?schemaKey=${encodeURIComponent(key)}`);
    }
  };

  useEffect(() => {
    if (connectionKey && !schemaFourni) {
      schemaFetcher.load(`${base}?schemaKey=${encodeURIComponent(connectionKey)}`);
    }

    // `schemaFetcher` est volontairement absent : son identité change à chaque rendu.
  }, [connectionKey, base, schemaFourni]);

  /*
   * The connections payload only carries { key, label } (see readConnections) —
   * there is no environment field. "Production" is therefore inferred from the
   * active connection's key/label matching /prod/i (catches "Prod",
   * "production-db"; may also catch e.g. "products" — accepted limitation).
   */
  const activeConnection = connections.find((c) => c.key === connectionKey);

  const insertionColumns = selectedTable ? (colonnesParTable.get(columnLookupKey(selectedTable)) ?? []) : [];
  const insertionScope = JSON.stringify([projectId, connectionKey, selectedTable?.schema, selectedTable?.nom]);

  const canInsertRow =
    activeConnection?.declaredKind === 'postgres' &&
    Boolean(selectedTable?.schema) &&
    hasInsertMetadata(insertionColumns);

  const insertionMetadataConfirmed =
    canInsertRow &&
    !loadingSchema &&
    !schemaError &&
    !(
      schemaFetcher.data &&
      typeof schemaFetcher.data === 'object' &&
      'ok' in schemaFetcher.data &&
      schemaFetcher.data.ok === false
    ) &&
    tables.some((table) => table.schema === selectedTable?.schema && table.nom === selectedTable?.nom);
  useEffect(() => {
    if (insertingScope === insertionScope && insertionMetadataConfirmed) {
      setInsertionSnapshot((previous) =>
        previous?.scope === insertionScope && previous.columns === insertionColumns
          ? previous
          : { scope: insertionScope, columns: insertionColumns },
      );
    }
  }, [insertingScope, insertionScope, insertionMetadataConfirmed, insertionColumns]);

  const isProductionConnection = Boolean(
    activeConnection && /prod/i.test(`${activeConnection.key} ${activeConnection.label}`),
  );

  /** Une page d'une table : même requête, décalage explicite, état affiché. */
  const parcourirLaTable = (table: TableDuSchema, versLeDecalage: number) => {
    if (running) {
      return;
    }

    const borne = Math.max(0, versLeDecalage);
    const q = `SELECT * FROM ${tableSql(table, activeConnection?.kind)} LIMIT ${LIGNES_PAR_PAGE} OFFSET ${borne};`;

    setSql(q);
    setSelectedTable(table);
    setCreatingTable(false);
    setInsertingScope(null);
    setEditMode(false);
    setDecalage(borne);
    runQuery(q);
  };

  const executeQuery = (queryText: string) => {
    // G14: remember the statement so the history effect records it on success.
    pendingHistoryRef.current = queryText;
    queryFetcher.submit({ intent: 'query', connectionKey, query: queryText }, { method: 'post', action: base });
  };

  /*
   * All run entry points (Run button, ⌘+Enter, table browse, cell edits) funnel
   * through here; destructive statements are held for confirmation first.
   */
  const runQuery = (queryText: string) => {
    if (inspectionFailed || running || !queryText.trim() || !connectionKey) {
      return;
    }

    if (isDestructiveSql(queryText)) {
      setPendingSql(queryText);
      return;
    }

    executeQuery(queryText);
  };

  // G14: record the pending statement into the history once it executed successfully.
  useEffect(() => {
    const executed = pendingHistoryRef.current;

    if (queryFetcher.state !== 'idle' || !queryFetcher.data || !executed) {
      return;
    }

    pendingHistoryRef.current = null;

    if (!(queryFetcher.data.error ?? queryFetcher.data.result?.error)) {
      setHistory(recordQueryHistory(projectId, executed));
    }
  }, [queryFetcher.state, queryFetcher.data, projectId]);

  let normalized: ReturnType<typeof normalizeRows> | null = null;
  let invalidResult = false;

  try {
    normalized = queryFetcher.data?.result ? normalizeRows(queryFetcher.data.result) : null;
  } catch {
    invalidResult = true;
  }

  const queryError =
    queryFetcher.data?.ok === false || invalidResult || queryFetcher.data?.error || queryFetcher.data?.result?.error;

  const command = queryFetcher.data?.result?.command;

  const changedRows =
    !queryError && command && ['INSERT', 'UPDATE', 'DELETE'].includes(command)
      ? queryFetcher.data?.result?.rowCount
      : undefined;

  const visibleQueryError = queryError ? copy['databaseStudio.safeQueryError'] : undefined;

  /*
   * A navigation can change the page before the fetcher leaves idle. Never
   * assign the previous response to the new page during that render.
   */
  const pageScope = selectedTable ? JSON.stringify([insertionScope, decalage]) : null;

  const [settled, setSettled] = useState<{
    source: typeof queryFetcher.data;
    scope: string | null;
    page: ReturnType<typeof normalizeRows> | null;
  }>();

  useEffect(() => {
    if (!running && settled?.source !== queryFetcher.data) {
      setSettled({
        source: queryFetcher.data,
        scope: pageScope,
        page: pageScope && !queryError && normalized?.rows.length ? normalized : null,
      });
    }
  }, [running, settled, queryFetcher.data, pageScope, queryError, normalized]);

  const samePage = pageScope !== null && settled?.scope === pageScope;
  const refreshing = running && samePage && !queryError && Boolean(settled?.page);
  const previousPage = settled && settled.source === queryFetcher.data && settled.scope !== pageScope;
  const result = refreshing ? settled?.page : previousPage ? null : normalized;

  return (
    <div className="bolt-database-studio flex h-full min-h-0 flex-col gap-3">
      {connectionError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--status-error-text)]">
          <span>{copy['databaseStudio.safeConnectionError']}</span>
          <button type="button" className="min-h-11 rounded border px-3" onClick={() => connFetcher.load(base)}>
            {copy['databaseStudio.refreshSchema']}
          </button>
        </div>
      ) : null}
      {/* Connection (Dev/Prod/external) selector */}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="text-[12px] text-bolt-elements-textSecondary">{copy['databaseStudio.connection']}</label>
        <select
          aria-label={copy['databaseStudio.connection']}
          disabled={inspectionFailed}
          value={connectionKey}
          onChange={(e) => onConnectionChange(e.target.value)}
          className="min-h-11 min-w-0 max-w-full rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2 py-1 text-[13px]"
        >
          {connections.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onRetrySchema ?? (() => loadSchema(connectionKey))}
          disabled={loadingSchema}
          className="inline-flex items-center gap-1 rounded-md border border-bolt-elements-borderColor px-2 py-1 text-[12px] text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary disabled:opacity-60"
        >
          <RefreshCw className={classNames('h-3.5 w-3.5', loadingSchema && 'animate-spin')} aria-hidden />
          {inspectionFailed ? copy['databaseWorkbench.retry'] : copy['databaseStudio.refreshSchema']}
        </button>
      </div>

      <div className="bolt-database-studio-grid grid min-h-0 flex-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)]">
        {/* Table browser */}
        <aside className="bolt-database-studio-tables min-h-0 overflow-auto rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 p-2">
          <div className="mb-2 flex items-center gap-1.5 px-1 text-[12px] font-medium text-bolt-elements-textSecondary">
            <Table2 className="h-3.5 w-3.5" aria-hidden /> {copy['databaseStudio.tables']}
          </div>
          {!inspectionFailed && activeConnection?.declaredKind === 'postgres' ? (
            <button
              type="button"
              data-testid="studio-create-table"
              disabled={running || creatingTable}
              className="mb-2 min-h-11 w-full rounded border border-bolt-elements-borderColor px-3 text-left text-sm disabled:opacity-50"
              onClick={() => {
                setInsertingScope(null);
                setCreatingTable(true);
              }}
            >
              {copy['databaseCreateTable.title']}
            </button>
          ) : null}
          {visibleSchemaError && !loadingSchema ? (
            <div className="px-1 py-2" role="alert">
              <p className="text-[12px] font-medium text-[var(--status-error-text)]">
                {copy['databaseStudio.connectionFailed']}
              </p>
              <p className="mt-1 break-words text-[12px] text-[var(--status-error-text)]">{visibleSchemaError}</p>
            </div>
          ) : loadingSchema ? (
            <EmptyState variant="compact" icon="i-ph:circle-notch" title={copy['databaseStudio.loadingSchema']} />
          ) : tables.length === 0 ? (
            <EmptyState
              variant="compact"
              icon={Table2}
              title={copy['databaseStudio.noTables']}
              description={copy['databaseStudio.noTablesDescription']}
              actionLabel={copy['databaseStudio.refreshSchema']}
              onAction={() => loadSchema(connectionKey)}
            />
          ) : (
            <ul className="flex flex-col">
              {tables.map((t) => (
                <li key={`${t.schema ?? ''}.${t.nom}`}>
                  <button
                    type="button"
                    data-testid="studio-table"
                    aria-current={selectedTable?.schema === t.schema && selectedTable?.nom === t.nom}
                    disabled={running}
                    title={(colonnesParTable.get(columnLookupKey(t)) ?? []).map((c) => `${c.nom} ${c.type}`).join(', ')}
                    onClick={() => parcourirLaTable(t, 0)}
                    className="min-h-11 w-full rounded px-2 py-1 text-left font-mono text-[13px] [overflow-wrap:anywhere] text-bolt-elements-textPrimary hover:bg-bolt-elements-background-depth-3 aria-[current=true]:bg-bolt-elements-background-depth-3 aria-[current=true]:font-bold"
                  >
                    {t.schema ? `${t.schema}.${t.nom}` : t.nom}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {/* SQL runner + results */}
        <section className="bolt-database-studio-main flex min-w-0 min-h-0 flex-col gap-2">
          {insertingScope === insertionScope && selectedTable && insertionSnapshot?.scope === insertionScope ? (
            <div className="min-h-0 overflow-auto">
              <InsertRowForm
                key={insertionScope}
                projectId={projectId}
                connectionKey={connectionKey}
                table={selectedTable}
                columns={insertionMetadataConfirmed ? insertionColumns : insertionSnapshot.columns}
                metadataConfirmed={insertionMetadataConfirmed}
                metadataLoading={loadingSchema}
                onClose={() => setInsertingScope(null)}
                onInserted={() => {
                  loadSchema(connectionKey);
                  executeQuery(
                    `SELECT * FROM ${tableSql(selectedTable, 'postgres')} LIMIT ${LIGNES_PAR_PAGE} OFFSET ${decalage};`,
                  );
                }}
              />
            </div>
          ) : creatingTable ? (
            <div className="min-h-0 overflow-auto">
              <CreateTableForm
                key={`${projectId}:${connectionKey}`}
                projectId={projectId}
                connectionKey={connectionKey}
                onCreated={() => loadSchema(connectionKey)}
                onCancel={() => setCreatingTable(false)}
              />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <textarea
                  disabled={inspectionFailed}
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  spellCheck={false}
                  rows={4}
                  aria-label={copy['databaseStudio.sqlQuery']}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      setSelectedTable(null);
                      setEditMode(false);
                      runQuery(sql);
                    }
                  }}
                  className="w-full rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 px-2 py-1.5 font-mono text-[12px] outline-none focus:border-bolt-elements-focus"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTable(null);
                      setEditMode(false);
                      runQuery(sql);
                    }}
                    disabled={inspectionFailed || running || !connectionKey}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--vc-ide-accent-action)] px-3 py-1.5 text-[13px] font-medium text-[var(--vc-ide-on-accent-action)] hover:opacity-90 disabled:opacity-60"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden />
                    {running ? copy['databaseStudio.running'] : copy['databaseStudio.run']}
                  </button>
                  <span className="text-[11px] text-bolt-elements-textTertiary">{copy['databaseStudio.shortcut']}</span>
                  {isProductionConnection ? (
                    <span
                      className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium"
                      style={{
                        color: 'var(--status-error-text)',
                        background: 'color-mix(in srgb, var(--vc-ide-accent-error) 12%, transparent)',
                        border: '1px solid color-mix(in srgb, var(--vc-ide-accent-error) 40%, transparent)',
                      }}
                      title={copy['databaseStudio.productionTitle']}
                    >
                      {copy['databaseStudio.production']}
                    </span>
                  ) : null}
                  {!inspectionFailed ? (
                    <QueryHistoryControl
                      entries={history}
                      onPick={setSql}
                      onRemove={(statement) => setHistory(removeQueryHistory(projectId, statement))}
                      onClear={() => setHistory(clearQueryHistory(projectId))}
                    />
                  ) : null}

                  {!running && !queryError && result && result.rows.length ? (
                    <button
                      type="button"
                      onClick={() => downloadCsv(result.columns, result.rows)}
                      className="rounded-md border border-bolt-elements-borderColor px-2.5 py-1 text-[12px] text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
                    >
                      {copy['databaseStudio.exportCsv']}
                    </button>
                  ) : null}
                  {selectedTable ? (
                    <>
                      <span className="mx-1 h-4 w-px bg-bolt-elements-borderColor" aria-hidden />
                      <button
                        type="button"
                        onClick={() => {
                          if (canInsertRow) {
                            setCreatingTable(false);
                            setInsertionSnapshot({ scope: insertionScope, columns: insertionColumns });
                            setInsertingScope(insertionScope);

                            return;
                          }

                          const cols = (
                            selectedTable ? (colonnesParTable.get(columnLookupKey(selectedTable)) ?? []) : []
                          ).map((c) => c.nom);

                          const colonnes = cols.length ? cols : (normalized?.columns ?? []);

                          setSql(
                            `INSERT INTO ${tableSql(selectedTable, activeConnection?.kind)} (${colonnes.map((c) => quoteIdentifier(c, activeConnection?.kind)).join(', ')})\nVALUES (${colonnes
                              .map(() => "''")
                              .join(', ')});`,
                          );
                        }}
                        className="rounded-md border border-bolt-elements-borderColor px-2.5 py-1 text-[12px] text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
                      >
                        {copy[canInsertRow ? 'databaseStudio.insertRow' : 'databaseInsertRow.prepareSql']}
                      </button>
                      {!canInsertRow && <p className="text-sm">{copy['databaseInsertRow.unavailable']}</p>}
                      <button
                        type="button"
                        disabled={
                          running ||
                          !(colonnesParTable.get(columnLookupKey(selectedTable)) ?? []).some((c) => c.primaryKey)
                        }
                        title={copy['databaseStudio.primaryKeyRequired']}
                        onClick={() => setEditMode((v) => !v)}
                        aria-pressed={editMode}
                        className={classNames(
                          'rounded-md border px-2.5 py-1 text-[12px]',
                          editMode
                            ? 'border-[var(--vc-ide-accent-action)] text-[var(--vc-ide-accent-action)]'
                            : 'border-bolt-elements-borderColor text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
                        )}
                      >
                        {editMode ? copy['databaseStudio.editing'] : copy['databaseStudio.edit']}
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              {refreshing ? (
                <div role="status" className="flex items-center gap-2 text-sm text-bolt-elements-textSecondary">
                  <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
                  {copy['databaseStudio.refreshingRows']}
                </div>
              ) : null}
              <div
                aria-busy={running}
                className="bolt-database-studio-results min-h-0 flex-1 overflow-auto rounded-lg border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2"
              >
                {running && !refreshing ? (
                  <div
                    role="status"
                    className="flex items-center justify-center gap-2 p-4 text-sm text-bolt-elements-textSecondary"
                  >
                    <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
                    {copy['databaseStudio.runningQuery']}
                  </div>
                ) : visibleQueryError ? (
                  <div className="p-3" role="alert">
                    <p className="text-[12px] font-medium text-[var(--status-error-text)]">
                      {copy['databaseStudio.queryFailed']}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[12px] text-[var(--status-error-text)]">
                      {visibleQueryError}
                    </p>
                  </div>
                ) : result && (result.rows.length || (changedRows === undefined && result.columns.length)) ? (
                  <table className="w-full border-collapse text-left font-mono text-[12px]">
                    <thead className="sticky top-0 bg-bolt-elements-background-depth-3">
                      <tr>
                        {result.columns.map((c) => {
                          const type = (
                            selectedTable ? (colonnesParTable.get(columnLookupKey(selectedTable)) ?? []) : []
                          ).find((col) => col.nom === c)?.type;

                          return (
                            <th
                              key={c}
                              scope="col"
                              data-testid="studio-entete"
                              className="whitespace-nowrap border-b border-bolt-elements-borderColor px-3 py-1.5 font-medium"
                            >
                              <span className="text-bolt-elements-textPrimary">{c}</span>
                              {type ? (
                                <span className="ml-1.5 font-normal text-bolt-elements-textTertiary">{type}</span>
                              ) : null}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, i) => (
                        <tr key={i} className="border-b border-bolt-elements-borderColor last:border-b-0">
                          {row.map((cell, j) => (
                            <td key={j} className="max-w-[280px] truncate px-3 py-1.5 text-bolt-elements-textSecondary">
                              {editMode && selectedTable ? (
                                <input
                                  disabled={running}
                                  defaultValue={cell === null || cell === undefined ? '' : String(cell)}
                                  onBlur={(e) => {
                                    const next = e.currentTarget.value;
                                    const orig = cell === null || cell === undefined ? '' : String(cell);

                                    if (next === orig) {
                                      return;
                                    }

                                    const update = rowUpdateSql(
                                      selectedTable,
                                      colonnesParTable.get(columnLookupKey(selectedTable)) ?? [],
                                      result.columns,
                                      row,
                                      result.columns[j],
                                      next,
                                      activeConnection?.kind,
                                    );

                                    if (update) {
                                      runQuery(update);
                                    }
                                  }}
                                  className="w-full bg-bolt-elements-background-depth-1 px-1 text-bolt-elements-textPrimary outline-none focus:ring-1 focus:ring-[var(--vc-ide-accent-action)]"
                                />
                              ) : cell === null || cell === undefined ? (
                                '∅'
                              ) : (
                                <CellValue value={formatQueryCell(cell)} />
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
                {!running && !visibleQueryError && result && !result.rows.length ? (
                  <div role="status" className="sticky left-0">
                    <EmptyState
                      variant="compact"
                      icon="i-ph:rows"
                      title={
                        changedRows !== undefined
                          ? text(copy['databaseStudio.rowsChanged'], { count: changedRows })
                          : copy['databaseStudio.noRows']
                      }
                      description={
                        changedRows !== undefined
                          ? undefined
                          : selectedTable
                            ? formatDatabaseStudioCopy(copy['databaseStudio.pageEmpty'], {
                                limit: String(LIGNES_PAR_PAGE),
                                offset: String(decalage),
                              })
                            : copy['databaseStudio.noRowsDescription']
                      }
                      className="m-3"
                    />
                  </div>
                ) : null}
                {!running && !visibleQueryError && !result ? (
                  <EmptyState
                    variant="compact"
                    icon="i-ph:table"
                    title={copy['databaseStudio.noResults']}
                    description={copy['databaseStudio.noResultsDescription']}
                    className="m-3"
                  />
                ) : null}
              </div>
              {selectedTable ? (
                <div
                  data-testid="studio-pagination"
                  className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-t border-bolt-elements-borderColor px-3 py-2"
                >
                  <span className="font-mono text-[12px] text-bolt-elements-textTertiary">
                    {formatDatabaseStudioCopy(copy['databaseStudio.page'], {
                      limit: String(LIGNES_PAR_PAGE),
                      offset: String(decalage),
                    })}
                  </span>
                  <button
                    type="button"
                    data-testid="studio-page-precedente"
                    disabled={decalage === 0 || running}
                    onClick={() => parcourirLaTable(selectedTable, decalage - LIGNES_PAR_PAGE)}
                    className="min-h-11 rounded-md border border-bolt-elements-borderColor px-2.5 py-1 text-[12px] text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary disabled:opacity-50"
                  >
                    {copy['databaseStudio.pagePrevious']}
                  </button>
                  <button
                    type="button"
                    data-testid="studio-page-suivante"
                    disabled={running || Boolean(queryError) || (result?.rows.length ?? 0) < LIGNES_PAR_PAGE}
                    onClick={() => parcourirLaTable(selectedTable, decalage + LIGNES_PAR_PAGE)}
                    className="min-h-11 rounded-md border border-bolt-elements-borderColor px-2.5 py-1 text-[12px] text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary disabled:opacity-50"
                  >
                    {copy['databaseStudio.pageNext']}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>

      {/*
       * Destructive-statement gate. Radix's Description renders a <p>, so the
       * echo uses block-level <span>s (valid inside <p>) instead of <pre>/<div>.
       */}
      <ConfirmationDialog
        isOpen={pendingSql !== null}
        onClose={() => setPendingSql(null)}
        onConfirm={() => {
          if (pendingSql && !running) {
            executeQuery(pendingSql);
          }

          setPendingSql(null);
        }}
        title={copy['databaseStudio.destructive.title']}
        variant="destructive"
        confirmLabel={copy['databaseStudio.destructive.confirm']}
        description={
          <span className="flex flex-col gap-2">
            <span className="block text-[13px]">
              {isProductionConnection
                ? copy['databaseStudio.destructive.productionDescription']
                : copy['databaseStudio.destructive.description']}
            </span>
            <span className="block max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 p-2 font-mono text-[12px] text-bolt-elements-textPrimary">
              {pendingSql}
            </span>
            {activeConnection ? (
              <span className="block text-[11px] text-bolt-elements-textTertiary">
                {text(copy['databaseStudio.destructive.connection'], { connection: activeConnection.label })}
              </span>
            ) : null}
          </span>
        }
      />
    </div>
  );
}
