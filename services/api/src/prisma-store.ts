import {
  bindTranscriptTerminal,
  readTranscriptTerminal,
  terminalSnapshotDecision,
  type TranscriptTerminal,
} from './transcript-terminal.js';
import { decisionEcritureMessage } from './message-ne-raccourcit-pas.js';
import { PrismaDatabaseBackupProvenanceRepository } from './database-backup-provenance.js';
import { matchesExplicitExtensionPolicy } from './explicit-budget-extension-policy.js';
import { extensionPermit, stableExtensionApproval, explicitBudgetSnapshotDigest } from './explicit-budget-extension.js';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { promises as dnsPromises } from 'node:dns';
import { redactAuditMetadata, type AuditEvent } from '@vibecore/audit';
import { hashToken } from '@vibecore/auth';
import {
  isPublicationActive,
  toEntitlementPlanKey,
  reserveExplicitRunBudget,
  applyExplicitBudgetExtension,
  type ExplicitBudgetExtensionInput,
  type ExplicitBudgetExtensionResult,
  summarizeExplicitRunBudget,
  type ExplicitRunPermit,
  type ExplicitRunReservation,
  type PlanKey,
  type QuotaKey,
} from '@vibecore/billing';
import {
  backupPausePrefix,
  createDatabaseClient,
  Prisma,
  requireBackupAdmission,
  setBackupPause,
  type DatabaseClient,
} from '@vibecore/database';
import { rolePermissions, type PermissionKey } from '@vibecore/rbac';
import { appPublicEnglish } from './app-public-copy.js';
import { guardDatabaseBindingMutation, guardProjectRestoreMutation } from './database-restore-binding.js';
import { DatabaseRestoreError } from './database-restore-contract.js';
import { horodatageMessageMonotone } from './horodatage-message.js';
import {
  CLEARED_LOCKOUT,
  nextStateOnFailure,
  type LoginLockoutState,
  type LoginThrottleConfig,
} from './login-throttle.js';
import { isSessionIdleExpired, sessionIdleTimeoutMs } from './session-idle.js';
import { slugify } from './slugify.js';
import {
  passwordEvidenceActions,
  accountLinkIntervalSeconds,
  type AccountLinkInput,
  creditPackConflict,
  creditPackPurchaseKeys,
  validateCreditPackReceipt,
  type StripeCreditPackPurchase,
  type StripeCreditPackReceipt,
  API_KEY_SCOPES,
  DEFAULT_ENV_VAR_SCOPE,
  ENV_VAR_SCOPES,
  projectSnapshotManifest,
} from './store.js';
import type {
  AbuseEventRecord,
  SecurityEventResolutionRecord,
  AgentPatchProposalRecord,
  AgentRepairEventRecord,
  AgentRepairOutcome,
  AgentPatchProposalStatus,
  ConsensusRecordSummary,
  ConsensusRecordDetail,
  ConsensusClaimVote,
  ConsensusConflict,
  ConsensusConsolidated,
  ApiKeyRecord,
  ApiKeyScope,
  ApiStore,
  AiCostLedgerRecord,
  AiConversationRecord,
  IntegrationFeatureRequestRecord,
  AiMessageFeedbackRecord,
  AiMessageFeedbackVote,
  NotificationRecord,
  AiMessageRecord,
  AiTokenUsageRecord,
  AiToolCallRecord,
  AgentCheckpointRecord,
  BillingCustomerRecord,
  BillingPlanRecord,
  CheckpointStatus,
  CreditEntryKind,
  CreditLedgerRecord,
  CreditPackRecord,
  CreditWalletRecord,
  ModelConfigRecord,
  ProviderConfigRecord,
  CollaborationCommentRecord,
  CollaborationPresenceRecord,
  CustomRoleRecord,
  DeploymentRecord,
  ReleaseManifestRecord,
  DomainVerificationRecord,
  EmailDeliveryEventRecord,
  EnterpriseSettingsRecord,
  FeatureFlagRecord,
  MembershipRecord,
  OAuthConnectionRecord,
  OrganizationRecord,
  OrganizationInviteRecord,
  ProjectActivityListOptions,
  ProjectActivityRecord,
  ProjectCollaboratorRecord,
  ProjectConnectionLinkRecord,
  ReconnectionAlertRecord,
  EnvVarScope,
  ProjectEnvironmentRecord,
  ProjectIdeStateRecord,
  ProjectRecord,
  ProjectSecretRecord,
  ProjectShareLinkRecord,
  ChatShareRecord,
  ProjectStorageObjectRecord,
  ProjectTemplateRecord,
  DatabaseInstanceRecord,
  DatabaseProvisioningReconciliation,
  DatabaseSnapshotRecord,
  DatabaseRestoreRecord,
  GalleryListingRecord,
  RecoveryCodeRecord,
  ScimTokenRecord,
  SessionRecord,
  SiemWebhookRecord,
  SnapshotRecord,
  StripeEventRecord,
  StripeWebhookFailureRecord,
  SubscriptionRecord,
  SsoConfigRecord,
  SupportTicketRecord,
  TicketMessageRecord,
  SystemSettingRecord,
  UserConnectionRecord,
  UserConnectionStatus,
  UserRecord,
  UsageEventRecord,
  WorkspaceIdeStateRecord,
  WorkspaceRecord,
  QuotaOverrideRecord,
  AdminAuditLogRecord,
  InstalledSkillRecord,
  InstalledSkillScope,
  InstallSkillInput,
  SkillAuditEventRecord,
  RecordSkillAuditInput,
  SnapshotListOptions,
} from './store.js';

function now() {
  return new Date().toISOString();
}

function toIso(value: Date | string | null | undefined) {
  return value ? new Date(value).toISOString() : undefined;
}

/** Parse a JSON column that should hold an array; tolerate null/garbage → []. */
function parseJsonArray<T>(value: string | null | undefined): T[] {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);

    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

type PrismaKnownRequestError = Error & { readonly code: string };

/**
 * Prisma's generated error constructor is a runtime value whose declaration can
 * lose its construct signature across workspace module-resolution boundaries.
 * Keep the runtime identity check while giving catch variables an explicit,
 * stable narrowing from `unknown` before their Prisma code is inspected.
 */
function isPrismaKnownRequestError(error: unknown): error is PrismaKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError;
}

// Database point-in-time rollback (Phase-1 scaffold) row → record mappers.
// sizeBytes is a Postgres BIGINT (Prisma `bigint`); narrow to number for the API.
function mapDatabaseInstance(row: {
  id: string;
  projectId: string;
  organizationId: string;
  environment: string;
  status: DatabaseInstanceRecord['status'];
  engine: string;
  region: string | null;
  sizeBytes: bigint;
  retentionDays: number;
  pitrEnabled: boolean;
  activeTargetRef?: string | null;
  bindingVersion?: number;
  createdAt: Date;
  updatedAt: Date;
}): DatabaseInstanceRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    organizationId: row.organizationId,
    environment: row.environment === 'production' ? 'production' : 'development',
    status: row.status,
    engine: row.engine,
    region: row.region ?? undefined,
    sizeBytes: Number(row.sizeBytes),
    retentionDays: row.retentionDays,
    pitrEnabled: row.pitrEnabled,
    activeTargetRef: row.activeTargetRef ?? undefined,
    bindingVersion: row.bindingVersion ?? 0,
    createdAt: toIso(row.createdAt)!,
    updatedAt: toIso(row.updatedAt)!,
  };
}

function mapDatabaseSnapshot(row: {
  id: string;
  databaseInstanceId: string;
  kind: string;
  label: string | null;
  lsn: string | null;
  sizeBytes: bigint;
  storageKey: string | null;
  createdByUserId: string | null;
  createdAt: Date;
  expiresAt: Date | null;
}): DatabaseSnapshotRecord {
  return {
    id: row.id,
    databaseInstanceId: row.databaseInstanceId,
    kind: row.kind === 'manual' ? 'manual' : 'auto',
    label: row.label ?? undefined,
    lsn: row.lsn ?? undefined,
    sizeBytes: Number(row.sizeBytes),
    storageKey: row.storageKey ?? undefined,
    createdByUserId: row.createdByUserId ?? undefined,
    createdAt: toIso(row.createdAt)!,
    expiresAt: toIso(row.expiresAt),
  };
}

function mapDatabaseRestore(row: {
  id: string;
  databaseInstanceId: string;
  snapshotId: string | null;
  targetTimestamp: Date | null;
  status: DatabaseRestoreRecord['status'];
  requestedByUserId: string | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  execution?: { phase: string } | null;
}): DatabaseRestoreRecord {
  return {
    id: row.id,
    databaseInstanceId: row.databaseInstanceId,
    snapshotId: row.snapshotId ?? undefined,
    targetTimestamp: toIso(row.targetTimestamp),
    status: row.status,
    requestedByUserId: row.requestedByUserId ?? undefined,
    error: row.error ?? undefined,
    createdAt: toIso(row.createdAt)!,
    startedAt: toIso(row.startedAt),
    completedAt: toIso(row.completedAt),
    ...(row.execution
      ? {
          phase: row.execution.phase,
          applicationCutoverVerified: row.execution.phase === 'COMPLETED' && row.status === 'COMPLETED',
        }
      : {}),
  };
}

function projectSlugBase(input: { slug?: string; name: string }) {
  return slugify(input.slug || input.name) || 'project';
}

function assertFound<T>(value: T | null | undefined, message: string, code: string): T {
  if (!value) {
    throw Object.assign(new Error(message), { statusCode: 404, code });
  }

  return value;
}

export interface ZipReceipt {
  actorUserId: string;
  provider: 'zip-direct';
  idempotencyKey: string;
  sourceRef: string;
  stagedFileCount: number;
}

// Never infer a deletion from missing, malformed or ambiguous workflow state.
function workflowIds(value: string): Set<number> {
  try {
    const workflows: unknown = JSON.parse(value)?.workflows;

    if (Array.isArray(workflows) && workflows.every((row) => Number.isSafeInteger(row?.id))) {
      const ids = new Set<number>(workflows.map((row) => row.id));

      if (ids.size === workflows.length) {
        return ids;
      }
    }
  } catch {
    // A malformed source must not cascade into deletion of schedule history.
  }

  throw Object.assign(new Error(), { statusCode: 409, code: 'WORKFLOW_STATE_CONFLICT' });
}

/*
 * Keep attempt counts for deletion safeguards. Only the latest READY production
 * release determines publication, even after a later preview or failed build.
 */
const projectPublicationInclude = {
  _count: { select: { deployments: true } },
  deployments: {
    where: { environmentName: 'production', status: 'READY' },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { createdAt: true },
  },
  organization: {
    select: {
      subscriptions: {
        where: { status: 'ACTIVE' },
        take: 1,
        select: { plan: { select: { key: true } } },
      },
    },
  },
} satisfies Prisma.ProjectInclude;

export class PrismaApiStore implements ApiStore {
  readonly backupProvenance: PrismaDatabaseBackupProvenanceRepository;

  constructor(
    readonly prisma: DatabaseClient = createDatabaseClient(),

    /**
     * DNS TXT resolver used by {@link verifyDomain}. Injectable so tests can
     * exercise domain verification without hitting real DNS; defaults to the
     * Node resolver in production.
     */
    private readonly resolveTxt: (hostname: string) => Promise<string[][]> = dnsPromises.resolveTxt,
  ) {
    this.backupProvenance = new PrismaDatabaseBackupProvenanceRepository(prisma);
  }

  async ping(): Promise<void> {
    // Trivial round-trip to confirm the database connection is live.
    await this.prisma.$queryRaw`SELECT 1`;
  }

  async withSerializedMutation<T>(key: string, fn: () => Promise<T>): Promise<T> {
    /*
     * Hold a transaction-scoped advisory lock for the duration of `fn`. A second
     * caller with the same key blocks on pg_advisory_xact_lock until this
     * transaction commits, so the wrapped check-then-mutate runs serially across
     * all pods. `fn`'s own queries use the MAIN pooled client and observe
     * committed state because the prior holder commits before the lock is granted.
     *
     * The lock transaction runs on a SMALL DEDICATED pool, not the main query
     * pool. Otherwise, under same-key burst >= mainPoolMax, every waiter would sit
     * inside its transaction holding a main-pool connection while blocked on the
     * advisory lock — starving the lock holder's fn() of a connection and
     * deadlocking the pool. Isolating lock-wait connections keeps the main pool
     * free for fn() (only one fn runs at a time, so it needs just one connection).
     */
    return this.lockClient.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
      return fn();
    });
  }

  /*
   * Lazily-created dedicated client for advisory-lock transactions (see
   * withSerializedMutation). Small pool: it only ever holds lock-wait/holder
   * connections, which are serialized by the lock itself.
   */
  private get lockClient(): DatabaseClient {
    if (!this.#lockClient) {
      this.#lockClient = createDatabaseClient({ poolMax: 5 });
    }

    return this.#lockClient;
  }

  #lockClient?: DatabaseClient;

  /** Called by the server after HTTP drain. Never create a lock pool during shutdown. */
  async disconnect(): Promise<void> {
    const clients = this.#lockClient ? [this.prisma, this.#lockClient] : [this.prisma];
    const results = await Promise.allSettled(clients.map(async (client) => client.$disconnect()));

    if (results.some((result) => result.status === 'rejected')) {
      throw Object.assign(new Error(), { code: 'API_DATABASE_DISCONNECT_FAILED' });
    }
  }

  async createUser(input: {
    email: string;
    name?: string;
    passwordHash: string;
    platformAdmin?: boolean;
    language?: string;
  }): Promise<UserRecord> {
    return mapUser(
      await this.prisma.user.create({
        data: {
          email: input.email.toLowerCase(),
          name: input.name,
          passwordHash: input.passwordHash,
          platformAdmin: input.platformAdmin,
          language: input.language,
        },
      }),
    );
  }

  async updateUser(input: {
    userId: string;
    email?: string;
    name?: string;
    passwordHash?: string;
    emailVerifiedAt?: string | null;
    mfaEnabled?: boolean;
    mfaSecretEncrypted?: string;
    platformAdmin?: boolean;
    language?: string | null;
    timezone?: string | null;
    preferences?: Record<string, unknown> | null;
  }) {
    return mapUser(
      await this.prisma.user.update({
        where: { id: input.userId },
        data: {
          email: input.email?.toLowerCase(),
          name: input.name,
          passwordHash: input.passwordHash,

          /*
           * `emailVerifiedAt: null` clears verification (e.g. when the user
           * changes their email and must re-verify the new address); a string
           * sets it; `undefined` leaves the column untouched. A bare falsy
           * check previously made `null` indistinguishable from "skip".
           */
          emailVerifiedAt:
            input.emailVerifiedAt === undefined
              ? undefined
              : input.emailVerifiedAt === null
                ? null
                : new Date(input.emailVerifiedAt),
          mfaEnabled: input.mfaEnabled,
          mfaSecretCiphertext: input.mfaSecretEncrypted,
          platformAdmin: input.platformAdmin,

          /*
           * `language: null` clears the column (Prisma differentiates null
           * from undefined: undefined skips the field, null writes NULL).
           * The undefined case is the no-op we want when the caller didn't
           * mention language at all. Same convention for `timezone`.
           */
          language: input.language === undefined ? undefined : input.language,
          timezone: input.timezone === undefined ? undefined : input.timezone,

          /*
           * Json columns need Prisma's sentinel to write a NULL: a bare
           * `null` is ambiguous (JSON null vs SQL NULL), so we map `null` →
           * Prisma.DbNull to clear and skip on undefined. The caller is
           * responsible for shallow-merging before passing an object — this
           * write replaces the whole blob.
           */
          preferences:
            input.preferences === undefined
              ? undefined
              : input.preferences === null
                ? Prisma.DbNull
                : (input.preferences as Prisma.InputJsonValue),
        },
      }),
    );
  }

  async deleteUser(userId: string) {
    try {
      await this.prisma.user.delete({ where: { id: userId } });

      return true;
    } catch (error) {
      /*
       * Only a genuine not-found (P2025 — the row was already gone) is a benign
       * `false` that callers treat as a no-op. Every other failure mode (FK
       * violation P2003 from undeleted child rows, connection error, deadlock)
       * means erasure is BLOCKED, not absent: collapsing those into `false`
       * would let GDPR/data-deletion breakage stay invisible in production.
       * Rethrow so the failure is observable to callers and operators.
       */
      if (isPrismaKnownRequestError(error) && error.code === 'P2025') {
        return false;
      }

      throw error;
    }
  }

  async findUserByEmail(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    return user ? mapUser(user) : undefined;
  }

  async findUserById(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    return user ? mapUser(user) : undefined;
  }

  async touchUserActivity(userId: string, nowMs?: number) {
    const at = new Date(Number.isFinite(nowMs) ? (nowMs as number) : Date.now());
    try {
      // updateMany so a deleted user is a no-op (count 0) rather than a P2025 throw.
      const result = await this.prisma.user.updateMany({ where: { id: userId }, data: { lastActiveAt: at } });
      return result.count > 0 ? at.toISOString() : null;
    } catch {
      return null;
    }
  }

  async listInactiveUserCandidates(input: { cutoffMs: number; take?: number }) {
    const cutoff = new Date(input.cutoffMs);
    const take = Math.max(1, Math.min(input.take ?? 500, 5000));
    // Active reference = lastActiveAt, falling back to createdAt for accounts
    // never touched. Both branches must be older than the cutoff.
    const users = await this.prisma.user.findMany({
      where: {
        OR: [{ lastActiveAt: { lt: cutoff } }, { AND: [{ lastActiveAt: null }, { createdAt: { lt: cutoff } }] }],
      },
      select: { id: true, email: true, lastActiveAt: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take,
    });

    return users.map((user) => ({
      id: user.id,
      email: user.email,
      lastActiveAtMs: (user.lastActiveAt ?? user.createdAt).getTime(),
    }));
  }

  async createSession(input: {
    userId: string;
    token: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
    impersonatedBy?: string;
  }) {
    return mapSession(
      await this.prisma.session.create({
        data: {
          userId: input.userId,
          tokenHash: hashToken(input.token),
          expiresAt: input.expiresAt,
          lastActiveAt: new Date(),
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
          impersonatedBy: input.impersonatedBy,
        },
      }),
    );
  }

  async findSessionByToken(token: string) {
    const session = await this.prisma.session.findUnique({ where: { tokenHash: hashToken(token) } });

    if (!session || session.revokedAt || session.expiresAt.getTime() < Date.now()) {
      return undefined;
    }

    /*
     * Idle timeout: a session unused past the inactivity window is rejected here
     * (in addition to the absolute expiresAt), bounding a stolen token's life to
     * the idle period. lastActiveAt is null on rows predating the column → fall
     * back to createdAt so those still age out. requireAuth refreshes lastActiveAt.
     */
    const lastActiveMs = (session.lastActiveAt ?? session.createdAt).getTime();

    if (isSessionIdleExpired(lastActiveMs, Date.now(), sessionIdleTimeoutMs())) {
      return undefined;
    }

    return mapSession(session);
  }

  async touchSession(sessionId: string, nowMs: number, throttleMs = 60_000): Promise<void> {
    /*
     * Refresh lastActiveAt at most once per throttle window: the WHERE only
     * matches when the stored value is stale (or null), so a burst of requests in
     * the same window is a single no-op update, not a write per request.
     */
    const now = new Date(nowMs);
    const staleBefore = new Date(nowMs - throttleMs);

    await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        revokedAt: null,
        OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: staleBefore } }],
      },
      data: { lastActiveAt: now },
    });
  }

  async listSessions(userId: string) {
    return (
      await this.prisma.session.findMany({
        where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      })
    ).map(mapSession);
  }

  async revokeSession(userId: string, sessionId: string) {
    const result = await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count > 0;
  }

  async revokeAllSessions(userId: string, exceptSessionId?: string) {
    const result = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null, id: exceptSessionId ? { not: exceptSessionId } : undefined },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  async markSessionReauthenticated(sessionId: string) {
    /*
     * The interface returns SessionRecord | undefined, so a vanished session must
     * resolve to undefined rather than crash. update({ where: { id } }) throws an
     * unhandled P2025 when the row was revoked-and-purged between auth and here;
     * updateMany gated on a live (non-revoked) session returns count 0 instead.
     */
    const updated = await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { lastReauthAt: new Date() },
    });

    if (updated.count === 0) {
      return undefined;
    }

    const session = await this.prisma.session.findUnique({ where: { id: sessionId } });

    return session ? mapSession(session) : undefined;
  }

  async issueAccountLink(input: AccountLinkInput) {
    /*
     * Serialize issuance and consumption on the account row.
     * Release the lock before contacting the mail provider.
     */
    return this.prisma.$transaction(async (tx) => {
      const [owner] = await tx.$queryRaw<{ email: string; emailVerifiedAt: Date | null }[]>`
        SELECT email, "emailVerifiedAt" FROM "User" WHERE id = ${input.userId} FOR UPDATE
      `;

      if (!owner || owner.email !== input.email || (input.kind === 'verify' && owner.emailVerifiedAt)) {
        return false;
      }

      const now = new Date();
      const pending = { userId: input.userId, usedAt: null };

      const recent = {
        ...pending,
        expiresAt: { gt: now },
        createdAt: { gt: new Date(now.getTime() - accountLinkIntervalSeconds * 1000) },
      };

      const data = { userId: input.userId, tokenHash: hashToken(input.token), expiresAt: input.expiresAt };

      if (input.kind === 'verify') {
        if (
          await tx.emailVerificationToken.findFirst({ where: { ...recent, email: input.email }, select: { id: true } })
        ) {
          return false;
        }

        await tx.emailVerificationToken.updateMany({ where: pending, data: { usedAt: now } });
        await tx.emailVerificationToken.create({ data: { ...data, email: input.email } });
      } else {
        if (await tx.passwordResetToken.findFirst({ where: recent, select: { id: true } })) {
          return false;
        }

        await tx.passwordResetToken.updateMany({ where: pending, data: { usedAt: now } });
        await tx.passwordResetToken.create({ data });
      }

      return true;
    });
  }

  async cancelAccountLink(kind: AccountLinkInput['kind'], token: string) {
    // A delayed failure must only retire its own link.
    const query = { where: { tokenHash: hashToken(token), usedAt: null }, data: { usedAt: new Date() } };

    if (kind === 'verify') {
      await this.prisma.emailVerificationToken.updateMany(query);
    } else {
      await this.prisma.passwordResetToken.updateMany(query);
    }
  }

  async consumeEmailVerification(token: string) {
    return this._consumeAccountLink(token, { kind: 'verify' });
  }

  async consumePasswordReset(token: string, passwordHash: string) {
    return this._consumeAccountLink(token, { kind: 'reset', passwordHash });
  }

  private async _consumeAccountLink(
    token: string,
    action: { kind: 'verify' } | { kind: 'reset'; passwordHash: string },
  ) {
    const tokenHash = hashToken(token);

    return this.prisma.$transaction(async (tx) => {
      const where = { tokenHash };

      const record =
        action.kind === 'verify'
          ? await tx.emailVerificationToken.findUnique({ where })
          : await tx.passwordResetToken.findUnique({ where });

      if (!record || record.usedAt) {
        return undefined;
      }

      const [owner] = await tx.$queryRaw<{ email: string }[]>`
        SELECT email FROM "User" WHERE id = ${record.userId} FOR UPDATE
      `;

      // Preserve the issued-for email check, including legacy rows with no email.
      if (
        !owner ||
        ('email' in record && record.email && String(record.email).toLowerCase() !== owner.email.toLowerCase())
      ) {
        return undefined;
      }

      const now = new Date();
      const claim = { where: { tokenHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } };

      const consumed =
        action.kind === 'verify'
          ? await tx.emailVerificationToken.updateMany(claim)
          : await tx.passwordResetToken.updateMany(claim);

      if (!consumed.count) {
        return undefined;
      }

      // Retire siblings issued before this change too, in the same commit as the account update.
      const siblings = { where: { userId: record.userId, usedAt: null }, data: { usedAt: now } };

      if (action.kind === 'verify') {
        await tx.emailVerificationToken.updateMany(siblings);
      } else {
        await tx.passwordResetToken.updateMany(siblings);
      }

      return mapUser(
        await tx.user.update({
          where: { id: record.userId },
          data: action.kind === 'verify' ? { emailVerifiedAt: now } : { passwordHash: action.passwordHash },
        }),
      );
    });
  }

  async setRecoveryCodes(userId: string, codeHashes: string[]) {
    /*
     * Wipe-then-recreate must be atomic: if a create rejected mid-loop the user
     * would be left with the old codes already deleted but only a partial new
     * set persisted, silently invalidating recovery access. Run both writes in
     * one transaction so the regenerate either fully lands or fully rolls back.
     */
    const records = await this.prisma.$transaction(async (tx) => {
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      return Promise.all(codeHashes.map((codeHash) => tx.mfaRecoveryCode.create({ data: { userId, codeHash } })));
    });
    return records.map(
      (record): RecoveryCodeRecord => ({
        id: record.id,
        userId: record.userId,
        codeHash: record.codeHash,
        usedAt: toIso(record.usedAt),
        createdAt: toIso(record.createdAt)!,
      }),
    );
  }

  async consumeRecoveryCode(userId: string, codeHash: string) {
    const result = await this.prisma.mfaRecoveryCode.updateMany({
      where: { userId, codeHash, usedAt: null },
      data: { usedAt: new Date() },
    });
    return result.count > 0;
  }

  async countUnusedRecoveryCodes(userId: string) {
    return this.prisma.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
  }

  async getLoginLockout(userId: string): Promise<LoginLockoutState | undefined> {
    const row = await this.prisma.accountLockout.findUnique({ where: { userId } });

    if (!row) {
      return undefined;
    }

    return {
      failedCount: row.failedCount,
      firstFailedAtMs: row.firstFailedAt ? row.firstFailedAt.getTime() : null,
      lockedUntilMs: row.lockedUntil ? row.lockedUntil.getTime() : null,
    };
  }

  async recordFailedLogin(userId: string, nowMs: number, config: LoginThrottleConfig): Promise<LoginLockoutState> {
    /*
     * Serialize per-user so two concurrent failed logins can't both read the same
     * count and clobber each other (lost update). The advisory lock makes the
     * read-compute-write atomic across pods, so N concurrent failures increment to
     * exactly N — the property the concurrency test proves against real Postgres.
     */
    return this.withSerializedMutation(`login-lockout:${userId}`, async () => {
      const current = (await this.getLoginLockout(userId)) ?? CLEARED_LOCKOUT;
      const next = nextStateOnFailure(current, nowMs, config);
      const data = {
        failedCount: next.failedCount,
        firstFailedAt: next.firstFailedAtMs === null ? null : new Date(next.firstFailedAtMs),
        lockedUntil: next.lockedUntilMs === null ? null : new Date(next.lockedUntilMs),
      };

      await this.prisma.accountLockout.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });

      return next;
    });
  }

  async clearLoginLockout(userId: string): Promise<void> {
    // deleteMany (not delete) so clearing an account that never failed is a no-op.
    await this.prisma.accountLockout.deleteMany({ where: { userId } });
  }

  async createOrganization(input: { name: string; slug: string; ownerUserId: string }) {
    const ownerRole = await this.ensureRole('owner');

    const organization = await this.prisma.organization.create({
      data: {
        name: input.name,
        slug: input.slug || slugify(input.name),
        members: { create: { userId: input.ownerUserId, roleId: ownerRole.id } },
      },
    });

    return mapOrganization(organization);
  }

  async listOrganizations(userId: string) {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId },
      include: { organization: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((membership) => mapOrganization(membership.organization));
  }

  async getOrganization(id: string) {
    const organization = await this.prisma.organization.findUnique({ where: { id } });
    return organization ? mapOrganization(organization) : undefined;
  }

  async setOrganizationBillingEmail(organizationId: string, email: string | null) {
    return mapOrganization(
      await this.prisma.organization.update({ where: { id: organizationId }, data: { billingEmail: email } }),
    );
  }

  async addMember(input: { organizationId: string; userId: string; roleKey: string }) {
    const role = await this.ensureRole(input.roleKey);

    const membership = await this.prisma.organizationMember.upsert({
      where: { organizationId_userId: { organizationId: input.organizationId, userId: input.userId } },
      create: { organizationId: input.organizationId, userId: input.userId, roleId: role.id },
      update: { roleId: role.id },
      include: { role: true },
    });

    return mapMembership(membership);
  }

  async getMembership(userId: string, organizationId: string) {
    const membership = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      include: { role: true },
    });
    return membership ? mapMembership(membership) : undefined;
  }

  async listMembers(organizationId: string) {
    return (
      await this.prisma.organizationMember.findMany({
        where: { organizationId },
        include: { role: true, user: { select: { name: true, email: true } } },
      })
    ).map(mapMembership);
  }

  async removeMember(organizationId: string, userId: string) {
    const membership = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      include: { role: true },
    });

    if (!membership) {
      return undefined;
    }

    /*
     * Delete via deleteMany gated on count rather than delete({ where: { id } }):
     * between the lookup above and this write a concurrent removeMember() can
     * delete the same row, and delete() would then throw an unhandled P2025.
     * deleteMany returns count 0 in that case, which we surface as "already gone".
     */
    const deleted = await this.prisma.organizationMember.deleteMany({ where: { id: membership.id } });

    if (deleted.count === 0) {
      return undefined;
    }

    /*
     * Unlink the removed user's connector links for every project in this org,
     * so the connector-proxy stops serving their OAuth/API credentials to the
     * org's agents. Without this the ex-member's tokens stay usable indefinitely.
     */
    await this.prisma.projectConnectionLink
      .updateMany({
        where: {
          unlinkedAt: null,
          userConnection: { userId },
          project: { organizationId },
        },
        data: { unlinkedAt: new Date() },
      })
      .catch((error) => {
        /*
         * Don't block membership removal, but DON'T swallow silently: a failed
         * credential-unlink leaves the ex-member's tokens usable, so it must be
         * observable for ops to remediate.
         */
        console.error('removeMember: failed to unlink connector links during offboarding', {
          organizationId,
          userId,
          error,
        });
      });

    /*
     * Revoke the removed user's per-project collaborator grants in this org.
     * Org membership and project-collaborator access are separate tables, so
     * without this an ex-member (including SCIM/SAML deprovisioned users) keeps
     * direct access to every project they were invited to. Scoped to this org's
     * projects via the relational filter.
     */
    await this.prisma.projectCollaborator
      .deleteMany({ where: { userId, project: { organizationId } } })
      .catch((error) => {
        /*
         * Don't block removal, but surface it: a failed collaborator-grant deletion
         * leaves the ex-member with direct project access.
         */
        console.error('removeMember: failed to revoke collaborator grants during offboarding', {
          organizationId,
          userId,
          error,
        });
      });

    return mapMembership(membership);
  }

  async createProjectWithinQuota(
    input: Parameters<ApiStore['createProject']>[0],
    checkQuota: (
      reader: Pick<ApiStore, 'getSubscription' | 'getBillingPlan' | 'getQuotaOverride' | 'countProjects'>,
    ) => Promise<void>,
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.lockClient.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'projects:' + input.organizationId);
          await checkQuota({
            getSubscription: (org) => this.getSubscription(org, tx),
            getBillingPlan: (plan) => this.getBillingPlan(plan, tx),
            getQuotaOverride: (org, key) => this.getQuotaOverride(org, key, tx),
            countProjects: (org) => this.countProjects(org, tx),
          });

          return this.createProject(input, tx);
        });
      } catch (error) {
        // A competing slug insert aborts the transaction; retry with a fresh snapshot.
        if (!isPrismaKnownRequestError(error) || error.code !== 'P2002' || attempt >= 5) {
          throw error;
        }
      }
    }
  }


  async createImportedProject(
    input: Parameters<ApiStore['createProject']>[0] & { id: string },
    checkQuota: (
      reader: Pick<ApiStore, 'getSubscription' | 'getBillingPlan' | 'getQuotaOverride' | 'countProjects'>,
    ) => Promise<void>,
    persistManifest: (writer: Pick<ApiStore, 'getProjectIdeState' | 'upsertProjectIdeState'>) => Promise<void>,
    receipt?: ZipReceipt,
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        // Waiters share the existing advisory-lock pool with other project creators.
        return await this.lockClient.$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'projects:' + input.organizationId);

          if (receipt) {
            /*
             * Claim this operation before checking quota. The receipt is invisible
             * until both the project and the initial manifest have committed.
             */
            const claim = await tx.importJob.createMany({
              data: [
                { ...receipt, organizationId: input.organizationId, state: 'COMMITTED', targetProjectId: input.id },
              ],
              skipDuplicates: true,
            });

            if (!claim.count) {
              // Exit without inserting another project. The route verifies the winner's receipt.
              throw new Error(appPublicEnglish('IMPORT_JOB_FAILED'));
            }
          }

          await checkQuota({
            getSubscription: (org) => this.getSubscription(org, tx),
            getBillingPlan: (plan) => this.getBillingPlan(plan, tx),
            getQuotaOverride: (org, key) => this.getQuotaOverride(org, key, tx),
            countProjects: (org) => this.countProjects(org, tx),
          });

          const project = await this.createProject(input, tx);
          await persistManifest({
            getProjectIdeState: (id) => this.getProjectIdeState(id, tx),
            upsertProjectIdeState: (state) => this.upsertProjectIdeState(state, tx),
          });

          return project;
        });
      } catch (error) {
        /*
         * A different creator may concurrently take the slug. A reserved ID that
         * already exists must surface its original error.
         */
        if (!isPrismaKnownRequestError(error) || error.code !== 'P2002' || attempt >= 5) {
          throw error;
        }

        if (await this.prisma.project.findUnique({ where: { id: input.id }, select: { id: true } })) {
          throw error;
        }
      }
    }
  }

  async createProject(
    input: {
      id?: string;
      organizationId: string;
      name: string;
      slug: string;
      description?: string;
      sourceType?: ProjectRecord['sourceType'];
      templateName?: string;
      gitRepositoryUrl?: string;
      gitDefaultBranch?: string;
    },
    client: Pick<DatabaseClient, 'project'> = this.prisma,
  ) {
    const base = projectSlugBase(input);

    /*
     * _nextProjectSlug() only reads to find a free slug; between that read and the
     * create below a concurrent createProject() in the same org can grab the same
     * candidate, so the second insert violates @@unique([organizationId, slug])
     * with P2002. Retry on that specific collision (re-allocating the slug each
     * time) instead of crashing the request.
     */
    for (let attempt = 0; ; attempt += 1) {
      const slug = await this._nextProjectSlug(input.organizationId, base, client);

      try {
        return mapProject(
          await client.project.create({
            data: {
              id: input.id,
              organizationId: input.organizationId,
              name: input.name,
              slug,
              description: input.description,
              sourceType: input.sourceType ?? 'blank',
              templateName: input.templateName,
              gitRepositoryUrl: input.gitRepositoryUrl,
              gitDefaultBranch: input.gitDefaultBranch,
              persistentVolumeClaim: `pvc-${input.organizationId}-${slug}`,
            },
          }),
        );
      } catch (error) {
        if (client === this.prisma && isPrismaKnownRequestError(error) && error.code === 'P2002' && attempt < 5) {
          continue;
        }

        throw error;
      }
    }
  }

  private async _nextProjectSlug(
    organizationId: string,
    baseSlug: string,
    client: Pick<DatabaseClient, 'project'> = this.prisma,
  ) {
    let candidate = baseSlug;
    let suffix = 2;

    while (
      await client.project.findUnique({
        where: { organizationId_slug: { organizationId, slug: candidate } },
        select: { id: true },
      })
    ) {
      candidate = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    return candidate;
  }

  async getProject(id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: projectPublicationInclude,
    });
    return project ? mapProject(project) : undefined;
  }

  async getProjectBySlugs(input: { organizationSlug: string; projectSlug: string }) {
    const project = await this.prisma.project.findFirst({
      where: {
        slug: input.projectSlug,
        deletedAt: null,
        organization: { slug: input.organizationSlug },
      },
      include: projectPublicationInclude,
    });
    return project ? mapProject(project) : undefined;
  }

  async updateProject(input: {
    projectId: string;
    name?: string;
    description?: string;
    gitRepositoryUrl?: string;
    gitDefaultBranch?: string;
  }) {
    return mapProject(
      await this.prisma.project.update({
        where: { id: input.projectId },
        data: {
          name: input.name,
          description: input.description,
          gitRepositoryUrl: input.gitRepositoryUrl,
          gitDefaultBranch: input.gitDefaultBranch,
        },
      }),
    );
  }

  async updateProjectSettings(input: Parameters<ApiStore['updateProjectSettings']>[0]) {
    return this._persistProjectSettings(input);
  }

  async renameProjectSlug(input: { projectId: string; newSlug: string; redirectTtlDays?: number }) {
    return this._persistProjectSettings({ projectId: input.projectId, slug: input.newSlug }, input.redirectTtlDays);
  }

  private async _persistProjectSettings(
    input: Omit<Parameters<ApiStore['updateProjectSettings']>[0], 'organizationId'> & { organizationId?: string },
    redirectTtlDays = 30,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialize changes to this project, including ownership transfers.
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${input.projectId} FOR UPDATE`;

        const project = assertFound(
          await tx.project.findUnique({ where: { id: input.projectId } }),
          'Project not found',
          'PROJECT_NOT_FOUND',
        );

        if (
          input.organizationId !== undefined &&
          (project.organizationId !== input.organizationId || project.deletedAt)
        ) {
          throw Object.assign(new Error(appPublicEnglish('PROJECT_NOT_FOUND')), {
            statusCode: 404,
            code: 'PROJECT_NOT_FOUND',
          });
        }

        const slugChanged = input.slug !== undefined && input.slug !== project.slug;

        const metadata = {
          name: input.name,
          description: input.description,
          gitRepositoryUrl: input.gitRepositoryUrl,
          gitDefaultBranch: input.gitDefaultBranch,
        };

        if (!slugChanged && Object.values(metadata).every((value) => value === undefined)) {
          return mapProject(project);
        }

        /*
         * The unique (organizationId, slug) index arbitrates competing projects.
         * A losing UPDATE aborts the transaction: metadata and redirects cannot
         * survive the collision, even if both requests started before the winner.
         */
        const updated = await tx.project.update({
          where: { id: project.id },
          data: { ...metadata, ...(slugChanged ? { slug: input.slug } : {}) },
        });

        if (slugChanged) {
          const expiresAt = new Date(Date.now() + redirectTtlDays * 24 * 60 * 60 * 1000);
          await tx.projectSlugRedirect.upsert({
            where: { projectId_oldSlug: { projectId: project.id, oldSlug: project.slug } },
            create: { projectId: project.id, oldSlug: project.slug, expiresAt },
            update: { expiresAt },
          });
          await tx.projectSlugRedirect.deleteMany({ where: { projectId: project.id, oldSlug: input.slug } });
        }

        return mapProject(updated);
      });
    } catch (error) {
      if (isPrismaKnownRequestError(error) && error.code === 'P2002') {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_SLUG_TAKEN')), {
          statusCode: 409,
          code: 'PROJECT_SLUG_TAKEN',
        });
      }

      throw error;
    }
  }

  async resolveProjectSlugRedirect(input: { organizationSlug: string; oldSlug: string; now?: Date }) {
    const redirect = await this.prisma.projectSlugRedirect.findFirst({
      where: {
        oldSlug: input.oldSlug,
        expiresAt: { gt: input.now ?? new Date() },
        project: { deletedAt: null, organization: { slug: input.organizationSlug } },
      },
      orderBy: { createdAt: 'desc' },
      include: { project: true },
    });

    return redirect ? mapProject(redirect.project) : undefined;
  }

  async listProjects(organizationId: string, options: { includeArchived?: boolean } = {}) {
    return (
      await this.prisma.project.findMany({
        where: { organizationId, ...(options.includeArchived ? {} : { deletedAt: null }) },
        orderBy: { createdAt: 'desc' },
        include: projectPublicationInclude,
      })
    ).map(mapProject);
  }

  async countProjects(organizationId: string, client: Pick<DatabaseClient, 'project'> = this.prisma) {
    return client.project.count({ where: { organizationId, deletedAt: null } });
  }

  async subscribeNewsletter(input: { email: string; source?: string }) {
    const email = input.email.trim().toLowerCase();
    const existing = await this.prisma.newsletterSubscriber.findUnique({ where: { email } });

    // Upsert (not create) so a concurrent duplicate submit can't P2002-500.
    await this.prisma.newsletterSubscriber.upsert({
      where: { email },
      create: { email, source: input.source ?? 'footer' },
      update: { unsubscribedAt: null },
    });

    return { alreadySubscribed: Boolean(existing && !existing.unsubscribedAt) };
  }

  async createContactRequest(input: {
    email: string;
    name?: string;
    company: string;
    teamSize?: string;
    message: string;
    pagePath?: string;
  }) {
    const row = await this.prisma.contactRequest.create({
      data: {
        email: input.email.trim().toLowerCase(),
        name: input.name,
        company: input.company,
        teamSize: input.teamSize,
        message: input.message,
        pagePath: input.pagePath,
      },
    });

    return {
      id: row.id,
      email: row.email,
      name: row.name ?? undefined,
      company: row.company,
      teamSize: row.teamSize ?? undefined,
      message: row.message,
      pagePath: row.pagePath ?? undefined,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async softDeleteProject(projectId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
      await guardProjectRestoreMutation(tx, projectId);
      return mapProject(await tx.project.update({ where: { id: projectId }, data: { deletedAt: new Date() } }));
    });
  }

  async restoreProject(projectId: string) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ runtimeDeletionPending: boolean }>
      >`SELECT "runtimeDeletionPending" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;

      if (rows[0]?.runtimeDeletionPending) {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_DELETION_PENDING')), {
          statusCode: 409,
          code: 'PROJECT_DELETION_PENDING',
        });
      }

      await guardProjectRestoreMutation(tx, projectId);
      return mapProject(await tx.project.update({ where: { id: projectId }, data: { deletedAt: null } }));
    });
  }

  async prepareProjectDeletion(
    projectId: string,
    expectedOrganizationId: string,
    confirmPending?: (workspaceId: string, pins: string[]) => Promise<boolean>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const owners = await tx.$queryRaw<
        Array<{ organizationId: string }>
      >`SELECT "organizationId" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;

      if (owners[0]?.organizationId !== expectedOrganizationId) {
        throw Object.assign(new Error(appPublicEnglish('WORKSPACE_PROJECT_MISMATCH')), {
          statusCode: 409,
          code: 'WORKSPACE_PROJECT_MISMATCH',
        });
      }

      await guardProjectRestoreMutation(tx, projectId, true);
      const workspaces = await tx.workspace.findMany({
        where: { projectId },
        select: { id: true, runtimeAdmissionRequests: true },
      });

      for (const workspace of workspaces) {
        const pins = workspace.runtimeAdmissionRequests;
        if (!pins.length) {
          continue;
        }

        if (await confirmPending?.(workspace.id, pins)) {
          // beginWorkspaceAdmissionRequest takes the same Project lock. Commit the
          // verified clearance with closure, including when later teardown is retried.
          await tx.workspace.update({ where: { id: workspace.id }, data: { runtimeAdmissionRequests: [] } });
          continue;
        }
        throw Object.assign(new Error(appPublicEnglish('PROJECT_TRANSFER_RUNTIME_UNCONFIRMED')), {
          statusCode: 409,
          code: 'PROJECT_TRANSFER_RUNTIME_UNCONFIRMED',
        });
      }

      /*
       * Commit closure before any external deletion. It survives timeouts and
       * partial teardown; restore and reserve share this row lock and refuse it.
       */
      return mapProject(
        await tx.project.update({
          where: { id: projectId },
          data: { deletedAt: new Date(), runtimeDeletionPending: true },
        }),
      );
    });
  }

  async hardDeleteProject(projectId: string) {
    // Every child relation declares onDelete: Cascade (AiConversation: SetNull),
    // so a plain delete removes the whole project graph atomically.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
      await guardProjectRestoreMutation(tx, projectId, true);
      return mapProject(await tx.project.delete({ where: { id: projectId } }));
    });
  }

  async transferProject(input: {
    projectId: string;
    targetOrganizationId: string;
    expectedSourceOrganizationId?: string;
    validateRuntimeOwnership?: (workspaces: WorkspaceRecord[]) => Promise<void>;
  }) {
    /*
     * The slug is only unique within an org, so the target org may already have a
     * project with this slug — a bare update would then violate
     * @@unique([organizationId, slug]) with an unhandled P2002 (500). Re-allocate
     * a free slug in the target org and retry on the race, like createProject.
     * The persistentVolumeClaim is intentionally left unchanged: it references an
     * existing physical volume holding the project's data, so renaming it would
     * orphan that volume.
     */
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          /*
           * Same row lock as beginWorkspaceAdmissionRequest. The ownership check,
           * pending-call check, read-only manager probe, and final write all live
           * in this transaction; an expired callback cannot mutate via a main pool.
           */
          const owners = await tx.$queryRaw<
            Array<{ organizationId: string; runtimeDeletionPending: boolean; slug: string }>
          >`SELECT "organizationId", "runtimeDeletionPending", "slug" FROM "Project" WHERE "id" = ${input.projectId} FOR UPDATE`;

          const current = assertFound(owners[0], 'Project not found', 'PROJECT_NOT_FOUND');

          if (current.runtimeDeletionPending) {
            throw Object.assign(new Error(appPublicEnglish('PROJECT_DELETION_PENDING')), {
              statusCode: 409,
              code: 'PROJECT_DELETION_PENDING',
            });
          }

          if (input.expectedSourceOrganizationId && current.organizationId !== input.expectedSourceOrganizationId) {
            throw Object.assign(new Error(appPublicEnglish('WORKSPACE_PROJECT_MISMATCH')), {
              statusCode: 409,
              code: 'WORKSPACE_PROJECT_MISMATCH',
            });
          }

          await guardProjectRestoreMutation(tx, input.projectId, true);
          const workspaces = (await tx.workspace.findMany({ where: { projectId: input.projectId } })).map(mapWorkspace);

          if (workspaces.some((workspace) => workspace.runtimeAdmissionRequests?.length)) {
            throw Object.assign(new Error(appPublicEnglish('PROJECT_TRANSFER_RUNTIME_UNCONFIRMED')), {
              statusCode: 409,
              code: 'PROJECT_TRANSFER_RUNTIME_UNCONFIRMED',
            });
          }

          await input.validateRuntimeOwnership?.(workspaces);

          /*
           * A settings rename may have committed before this transfer acquired
           * the row lock. Allocate from the locked row, on this transaction,
           * instead of overwriting that rename with a pre-transaction snapshot.
           */
          const slug = await this._nextProjectSlug(input.targetOrganizationId, current.slug, tx);

          /*
           * Revoke all explicit ProjectCollaborator grants on transfer. They were
           * issued to the SOURCE org's users; leaving them in place after the
           * project moves to a different org keeps those (now cross-org) users with
           * access to a project they no longer belong to. The target org's members
           * get access via org membership; collaborators must be re-invited.
           */
          await tx.projectCollaborator.deleteMany({ where: { projectId: input.projectId } });

          /*
           * Share links are bearer capability tokens minted for the SOURCE org.
           * GET /collaboration/share-links/:token resolves them by token alone
           * (only revokedAt/expiry, not org) and mints a fresh collaborator grant,
           * so a leaked/outstanding link would re-grant cross-org access after the
           * project moves. Revoke them all on transfer (target org re-issues).
           */
          await tx.projectShareLink.deleteMany({ where: { projectId: input.projectId } });

          /*
           * Chat shares are bearer-token snapshots of the project's AI
           * conversations, minted under the SOURCE org. findChatShareByTokenHash
           * resolves them by token alone (no org check), so an outstanding link
           * would keep leaking the source org's conversation data after the
           * project moves to a different org. Revoke them all on transfer; the
           * target org re-shares as needed.
           */
          await tx.chatShare.deleteMany({ where: { projectId: input.projectId } });

          /*
           * Database ownership follows the project in the same transaction.
           * Reconciliation shares the Project lock and rejects a continuation
           * captured under the source organization; a fresh destination read
           * can still finish provisioning. Keep physical targets and bindings.
           */
          await tx.databaseInstance.updateMany({
            where: { projectId: input.projectId },
            data: { organizationId: input.targetOrganizationId },
          });

          return mapProject(
            await tx.project.update({
              where: { id: input.projectId },
              data: { organizationId: input.targetOrganizationId, slug },
            }),
          );
        });
      } catch (error) {
        if (isPrismaKnownRequestError(error) && error.code === 'P2002' && attempt < 5) {
          continue;
        }

        throw error;
      }
    }
  }

  async duplicateProject(input: { projectId: string; name: string; slug: string; organizationId?: string }) {
    const source = assertFound(
      await this.prisma.project.findUnique({ where: { id: input.projectId } }),
      'Project not found',
      'PROJECT_NOT_FOUND',
    );
    return this.createProject({
      organizationId: input.organizationId ?? source.organizationId,
      name: input.name,
      slug: input.slug,
      description: source.description ?? undefined,
      sourceType: 'duplicate',
      templateName: source.templateName ?? undefined,
      gitRepositoryUrl: source.gitRepositoryUrl ?? undefined,
      gitDefaultBranch: source.gitDefaultBranch ?? undefined,
    });
  }

  async createProjectTemplate(input: {
    sourceProjectId: string;
    organizationId: string;
    name: string;
    description?: string;
  }) {
    const template = await this.prisma.projectTemplate.create({ data: input });
    return { ...template, description: template.description ?? undefined, createdAt: toIso(template.createdAt)! };
  }

  async listProjectTemplates(organizationId: string) {
    return (await this.prisma.projectTemplate.findMany({ where: { organizationId } })).map(
      (template): ProjectTemplateRecord => ({
        ...template,
        description: template.description ?? undefined,
        createdAt: toIso(template.createdAt)!,
      }),
    );
  }

  async upsertProjectEnvVar(input: {
    projectId: string;
    key: string;
    value: string;
    scope?: EnvVarScope;
    expectedValue?: string | null;
  }) {
    // Omitted scope defaults to production so pre-scope callers keep the same row.
    const scope = input.scope ?? DEFAULT_ENV_VAR_SCOPE;

    const workflows = input.key === 'VIBECORE_WORKFLOWS_STATE' && scope === DEFAULT_ENV_VAR_SCOPE;

    if ((workflows || input.key === 'VIBECORE_DEBUGGER_STATE') && input.expectedValue !== undefined) {
      return this.prisma.$transaction(async (tx) => {
        const where = { projectId: input.projectId, key: input.key, scope };
        if (input.expectedValue === null) {
          await tx.projectEnvVar.createMany({ data: [{ ...where, value: input.value }], skipDuplicates: true });
        } else {
          const updated = await tx.projectEnvVar.updateMany({
            where: { ...where, value: input.expectedValue },
            data: { value: input.value },
          });

          // Only the writer that replaced this version can remove its schedules.
          if (workflows && updated.count && input.expectedValue !== undefined) {
            const previous = workflowIds(input.expectedValue);
            const next = workflowIds(input.value);
            const removed = [...previous].filter((id) => !next.has(id));

            if (removed.length) {
              await tx.scheduledTask.deleteMany({
                where: { projectId: input.projectId, kind: 'WORKFLOW', workflowId: { in: removed } },
              });
            }
          }
        }
        const current = await tx.projectEnvVar.findUnique({ where: { projectId_key_scope: where } });
        // Matching content also acknowledges an identical retry; never merge a
        // stale full blob or silently overwrite another operation's changes.
        if (!current || current.value !== input.value) {
          throw Object.assign(new Error(), {
            statusCode: 409,
            code: workflows ? 'WORKFLOW_STATE_CONFLICT' : 'DEBUG_STATE_CONFLICT',
          });
        }
        return mapEnvVar(current);
      });
    }

    return this.withDatabaseBindingMutation(input.projectId, input.key, async (tx) =>
      mapEnvVar(
        await tx.projectEnvVar.upsert({
          where: { projectId_key_scope: { projectId: input.projectId, key: input.key, scope } },
          create: { projectId: input.projectId, key: input.key, value: input.value, scope },
          update: { value: input.value },
        }),
      ),
    );
  }

  async listProjectEnvVars(projectId: string) {
    return (await this.prisma.projectEnvVar.findMany({ where: { projectId } })).map(mapEnvVar);
  }

  async deleteProjectEnvVar(projectId: string, key: string, scope?: EnvVarScope) {
    // Omitted scope targets the production-scoped row (the pre-scope default).
    const targetScope = scope ?? DEFAULT_ENV_VAR_SCOPE;

    /*
     * find-then-delete raced a concurrent delete into an unhandled P2025; read
     * the row, then deleteMany (count-gated) so a lost race is "already gone".
     */
    return this.withDatabaseBindingMutation(projectId, key, async (tx) => {
      const existing = await tx.projectEnvVar.findUnique({
        where: { projectId_key_scope: { projectId, key, scope: targetScope } },
      });

      if (!existing) {
        return undefined;
      }

      const deleted = await tx.projectEnvVar.deleteMany({ where: { projectId, key, scope: targetScope } });

      return deleted.count > 0 ? mapEnvVar(existing) : undefined;
    });
  }

  async upsertProjectSecret(input: { projectId: string; key: string; valueEncrypted: string }) {
    return this.withDatabaseBindingMutation(input.projectId, input.key, async (tx) =>
      mapSecret(
        await tx.projectSecret.upsert({
          where: { projectId_key: { projectId: input.projectId, key: input.key } },
          create: { ...input, valueHash: hashToken(input.valueEncrypted) },
          update: { valueEncrypted: input.valueEncrypted, valueHash: hashToken(input.valueEncrypted) },
        }),
      ),
    );
  }

  private async withDatabaseBindingMutation<T>(
    projectId: string,
    key: string,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (key !== 'DATABASE_URL' && key !== 'PROD_DATABASE_URL') return operation(this.prisma);
    return this.prisma.$transaction(async (tx) => {
      await guardDatabaseBindingMutation(tx, projectId, key);
      return operation(tx);
    });
  }

  async listProjectSecrets(projectId: string) {
    return (await this.prisma.projectSecret.findMany({ where: { projectId } })).map((secret) => {
      const safe = mapSecret(secret);
      const { valueEncrypted: _valueEncrypted, ...rest } = safe;

      return rest;
    });
  }

  async getProjectSecret(projectId: string, key: string) {
    const secret = await this.prisma.projectSecret.findUnique({ where: { projectId_key: { projectId, key } } });
    return secret ? mapSecret(secret) : undefined;
  }

  async createProjectCheckpoint(input: { projectId: string; createdByUserId?: string }) {
    const row = await this.prisma.projectCheckpoint.create({
      data: { projectId: input.projectId, createdByUserId: input.createdByUserId ?? null, state: 'PREPARING' },
    });

    return { id: row.id, state: row.state };
  }

  async updateProjectCheckpoint(
    id: string,
    patch: {
      state?: string;
      logicalBarrierId?: string;
      consistencyLevel?: string;
      manifest?: unknown;
      error?: string;
      expiresAt?: string;
      barrierExpiresAt?: string | null;
    },
  ) {
    await this.prisma.projectCheckpoint.update({
      where: { id },
      data: {
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.logicalBarrierId !== undefined ? { logicalBarrierId: patch.logicalBarrierId } : {}),
        ...(patch.consistencyLevel !== undefined ? { consistencyLevel: patch.consistencyLevel } : {}),
        ...(patch.manifest !== undefined ? { manifest: patch.manifest as object } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.expiresAt !== undefined ? { expiresAt: new Date(patch.expiresAt) } : {}),
        ...(patch.barrierExpiresAt !== undefined
          ? { barrierExpiresAt: patch.barrierExpiresAt === null ? null : new Date(patch.barrierExpiresAt) }
          : {}),
      },
    });
  }

  async getActiveCheckpointBarrier(projectId: string) {
    /*
     * Indexed on (projectId, barrierExpiresAt). `gt: now` means an expired lease
     * reads as thawed without needing a sweeper — the deadline itself IS the
     * guaranteed thaw if the orchestrating replica dies holding the barrier.
     */
    const row = await this.prisma.projectCheckpoint.findFirst({
      where: { projectId, barrierExpiresAt: { gt: new Date() } },
      orderBy: { barrierExpiresAt: 'desc' },
    });

    if (!row?.barrierExpiresAt || !row.logicalBarrierId) {
      return undefined;
    }

    return {
      checkpointId: row.id,
      barrierId: row.logicalBarrierId,
      expiresAt: row.barrierExpiresAt.toISOString(),
    };
  }

  async getProjectCheckpoint(id: string) {
    const row = await this.prisma.projectCheckpoint.findUnique({ where: { id } });

    if (!row) {
      return undefined;
    }

    return {
      id: row.id,
      projectId: row.projectId,
      state: row.state,
      logicalBarrierId: row.logicalBarrierId ?? undefined,
      consistencyLevel: row.consistencyLevel ?? undefined,
      manifest: row.manifest as unknown,
      error: row.error ?? undefined,
      expiresAt: row.expiresAt?.toISOString(),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async createRemixJob(input: {
    sourceProjectId: string;
    organizationId: string;
    actorUserId?: string;
    storagePolicy: string;
    sourceSnapshotId?: string;
    sourceListingId?: string;
    licenseSnapshot?: unknown;
    consentVersion?: string;
  }) {
    const row = await this.prisma.remixJob.create({
      data: {
        sourceProjectId: input.sourceProjectId,
        organizationId: input.organizationId,
        actorUserId: input.actorUserId ?? null,
        storagePolicy: input.storagePolicy,
        sourceSnapshotId: input.sourceSnapshotId ?? null,
        sourceListingId: input.sourceListingId ?? null,
        licenseSnapshot: (input.licenseSnapshot as object | undefined) ?? undefined,
        consentVersion: input.consentVersion ?? null,
        state: 'SNAPSHOT_PINNED',
      },
    });

    return { id: row.id, state: row.state };
  }

  async updateRemixJob(
    id: string,
    patch: {
      state?: string;
      targetProjectId?: string;
      detachedKeys?: unknown;
      scanFindings?: unknown;
      scrubbedCount?: number;
      dbForked?: boolean;
      error?: string;
      sourceSnapshotId?: string;
      sourceListingId?: string;
      piiFindings?: unknown;
      piiMaskedCount?: number;
    },
  ) {
    await this.prisma.remixJob.update({
      where: { id },
      data: {
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.targetProjectId !== undefined ? { targetProjectId: patch.targetProjectId } : {}),
        ...(patch.detachedKeys !== undefined ? { detachedKeys: patch.detachedKeys as object } : {}),
        ...(patch.scanFindings !== undefined ? { scanFindings: patch.scanFindings as object } : {}),
        ...(patch.scrubbedCount !== undefined ? { scrubbedCount: patch.scrubbedCount } : {}),
        ...(patch.dbForked !== undefined ? { dbForked: patch.dbForked } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.sourceSnapshotId !== undefined ? { sourceSnapshotId: patch.sourceSnapshotId } : {}),
        ...(patch.sourceListingId !== undefined ? { sourceListingId: patch.sourceListingId } : {}),
        ...(patch.piiFindings !== undefined ? { piiFindings: patch.piiFindings as object } : {}),
        ...(patch.piiMaskedCount !== undefined ? { piiMaskedCount: patch.piiMaskedCount } : {}),
      },
    });
  }

  async getRemixJob(id: string) {
    const row = await this.prisma.remixJob.findUnique({ where: { id } });

    if (!row) {
      return undefined;
    }

    return {
      id: row.id,
      sourceProjectId: row.sourceProjectId,
      targetProjectId: row.targetProjectId ?? undefined,
      organizationId: row.organizationId,
      state: row.state,
      detachedKeys: row.detachedKeys as unknown,
      storagePolicy: row.storagePolicy,
      scanFindings: row.scanFindings as unknown,
      scrubbedCount: row.scrubbedCount,
      dbForked: row.dbForked,
      error: row.error ?? undefined,
      sourceSnapshotId: row.sourceSnapshotId ?? undefined,
      sourceListingId: row.sourceListingId ?? undefined,
      licenseSnapshot: row.licenseSnapshot as unknown,
      consentVersion: row.consentVersion ?? undefined,
      piiFindings: row.piiFindings as unknown,
      piiMaskedCount: row.piiMaskedCount,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private mapGalleryListing(row: {
    id: string;
    slug: string;
    title: string;
    description: string;
    category: string;
    tags: string[];
    status: string;
    featured: boolean;
    sourceProjectId: string;
    sourceSnapshotId: string;
    authorName: string;
    authorUserId: string | null;
    appUrl: string | null;
    thumbnailUrl: string | null;
    remixAllowed: boolean;
    licenseId: string | null;
    licenseText: string | null;
    licenseTextSha256: string | null;
    piiConsentVersion: string | null;
    rightsConfirmedAt: Date | null;
    rightsConfirmedBy: string | null;
    piiPolicyAcceptedAt: Date | null;
    piiPolicyAcceptedBy: string | null;
    viewCount: number;
    useCount: number;
    createdAt: Date;
    publishedAt: Date | null;
  }): GalleryListingRecord {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      category: row.category,
      tags: row.tags,
      status: row.status,
      featured: row.featured,
      sourceProjectId: row.sourceProjectId,
      sourceSnapshotId: row.sourceSnapshotId,
      authorName: row.authorName,
      authorUserId: row.authorUserId ?? undefined,
      appUrl: row.appUrl ?? undefined,
      thumbnailUrl: row.thumbnailUrl ?? undefined,
      remixAllowed: row.remixAllowed,
      licenseId: row.licenseId ?? undefined,
      licenseText: row.licenseText ?? undefined,
      licenseTextSha256: row.licenseTextSha256 ?? undefined,
      piiConsentVersion: row.piiConsentVersion ?? undefined,
      rightsConfirmedAt: row.rightsConfirmedAt ?? undefined,
      rightsConfirmedBy: row.rightsConfirmedBy ?? undefined,
      piiPolicyAcceptedAt: row.piiPolicyAcceptedAt ?? undefined,
      piiPolicyAcceptedBy: row.piiPolicyAcceptedBy ?? undefined,
      viewCount: row.viewCount,
      useCount: row.useCount,
      createdAt: row.createdAt.toISOString(),
      publishedAt: row.publishedAt?.toISOString(),
    };
  }

  async createGalleryListing(input: {
    slug: string;
    title: string;
    description: string;
    category: string;
    tags?: string[];
    status?: string;
    featured?: boolean;
    sourceProjectId: string;
    sourceSnapshotId: string;
    authorName: string;
    authorUserId?: string;
    appUrl?: string;
    thumbnailUrl?: string;
    remixAllowed?: boolean;
    licenseId?: string;
    licenseText?: string;
    licenseTextSha256?: string;
    piiConsentVersion?: string;
    rightsConfirmedAt?: Date;
    rightsConfirmedBy?: string;
    piiPolicyAcceptedAt?: Date;
    piiPolicyAcceptedBy?: string;
    publishedAt?: string;
  }) {
    const status = input.status ?? 'PUBLISHED';
    const row = await this.prisma.galleryListing.create({
      data: {
        slug: input.slug,
        title: input.title,
        description: input.description,
        category: input.category,
        tags: input.tags ?? [],
        status,
        featured: input.featured ?? false,
        sourceProjectId: input.sourceProjectId,
        sourceSnapshotId: input.sourceSnapshotId,
        authorName: input.authorName,
        authorUserId: input.authorUserId ?? null,
        appUrl: input.appUrl ?? null,
        thumbnailUrl: input.thumbnailUrl ?? null,
        remixAllowed: input.remixAllowed ?? false, // FAIL-CLOSED : jamais remixable sans choix explicite
        licenseId: input.licenseId ?? null,
        licenseText: input.licenseText ?? null,
        licenseTextSha256: input.licenseTextSha256 ?? null,
        piiConsentVersion: input.piiConsentVersion ?? null,
        // Trace auditable des confirmations de curation (P0-V3-05, réserve #8).
        rightsConfirmedAt: input.rightsConfirmedAt ?? null,
        rightsConfirmedBy: input.rightsConfirmedBy ?? null,
        piiPolicyAcceptedAt: input.piiPolicyAcceptedAt ?? null,
        piiPolicyAcceptedBy: input.piiPolicyAcceptedBy ?? null,
        // A row published at creation records publishedAt so the detail page
        // can show a real date; a PENDING_REVIEW row leaves it null.
        publishedAt: input.publishedAt ? new Date(input.publishedAt) : status === 'PUBLISHED' ? new Date() : null,
      },
    });

    return this.mapGalleryListing(row);
  }

  async listGalleryListings(opts?: {
    status?: string;
    category?: string;
    query?: string;
    featured?: boolean;
    limit?: number;
  }) {
    const status = opts?.status ?? 'PUBLISHED';
    const query = opts?.query?.trim();
    const rows = await this.prisma.galleryListing.findMany({
      where: {
        status,
        ...(opts?.category && opts.category !== 'all' ? { category: opts.category } : {}),
        ...(opts?.featured !== undefined ? { featured: opts.featured } : {}),
        ...(query
          ? {
              OR: [
                { title: { contains: query, mode: 'insensitive' } },
                { description: { contains: query, mode: 'insensitive' } },
                { authorName: { contains: query, mode: 'insensitive' } },
                { tags: { has: query.toLowerCase() } },
              ],
            }
          : {}),
      },
      // Featured first, then most recently published, so the grid leads with
      // the curated highlights (mirrors the replit.com/gallery ordering).
      orderBy: [{ featured: 'desc' }, { publishedAt: 'desc' }, { createdAt: 'desc' }],
      ...(opts?.limit ? { take: opts.limit } : {}),
    });

    return rows.map((row) => this.mapGalleryListing(row));
  }

  async getGalleryListingBySlug(slug: string) {
    const row = await this.prisma.galleryListing.findUnique({ where: { slug } });
    return row ? this.mapGalleryListing(row) : undefined;
  }

  async getGalleryListingById(id: string) {
    const row = await this.prisma.galleryListing.findUnique({ where: { id } });
    return row ? this.mapGalleryListing(row) : undefined;
  }

  async incrementGalleryListingViews(id: string) {
    await this.prisma.galleryListing.update({ where: { id }, data: { viewCount: { increment: 1 } } });
  }

  async incrementGalleryListingUses(id: string) {
    await this.prisma.galleryListing.update({ where: { id }, data: { useCount: { increment: 1 } } });
  }

  async createImportJob(input: {
    organizationId: string;
    actorUserId?: string;
    provider: string;
    sourceRef?: string;
    expiresAt?: string;
    idempotencyKey?: string;
  }) {
    const row = await this.prisma.importJob.create({
      data: {
        organizationId: input.organizationId,
        actorUserId: input.actorUserId ?? null,
        provider: input.provider,
        sourceRef: input.sourceRef ?? null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        idempotencyKey: input.idempotencyKey ?? null,
        state: 'RECEIVED',
      },
    });

    return { id: row.id, state: row.state };
  }

  async findImportJobByIdempotencyKey(organizationId: string, idempotencyKey: string) {
    const row = await this.prisma.importJob.findFirst({
      where: { organizationId, idempotencyKey },
      select: { id: true },
    });

    return row ?? undefined;
  }

  async putImportStagedFiles(
    importJobId: string,
    files: Array<{ path: string; content: string; encoding?: string }>,
  ): Promise<void> {
    /*
     * Replace wholesale, in ONE transaction: a partially-written staging is
     * indistinguishable from a complete one at commit time, and the commit path
     * has no way to tell "3 of 5 files" from "3 files".
     */
    await this.prisma.$transaction([
      this.prisma.importStagedFile.deleteMany({ where: { importJobId } }),
      ...(files.length > 0
        ? [
            this.prisma.importStagedFile.createMany({
              data: files.map((file) => ({
                importJobId,
                path: file.path,
                content: file.content,
                encoding: file.encoding ?? null,
              })),
            }),
          ]
        : []),
    ]);
  }

  async getImportStagedFiles(importJobId: string) {
    const rows = await this.prisma.importStagedFile.findMany({
      where: { importJobId },
      orderBy: { path: 'asc' },
      select: { path: true, content: true, encoding: true },
    });

    /*
     * `undefined` means NO staging row exists — which the commit path treats as
     * IMPORT_STAGING_GONE. An empty array is a real, staged-but-empty import and
     * must stay distinguishable from it: collapsing the two would turn "nothing
     * was staged" into "an empty import committed successfully".
     */
    if (rows.length === 0) {
      const job = await this.prisma.importJob.findUnique({
        where: { id: importJobId },
        select: { stagedFileCount: true, state: true },
      });

      if (!job || job.state === 'RECEIVED') {
        return undefined;
      }

      if (job.stagedFileCount > 0) {
        return undefined;
      }
    }

    return rows.map((row) => ({ path: row.path, content: row.content, encoding: row.encoding ?? undefined }));
  }

  async deleteImportStagedFiles(importJobId: string): Promise<void> {
    await this.prisma.importStagedFile.deleteMany({ where: { importJobId } });
  }

  async updateImportJob(
    id: string,
    patch: {
      state?: string;
      findings?: unknown;
      consent?: unknown;
      targetProjectId?: string;
      stagedFileCount?: number;
      redactedCount?: number;
      creditsReserved?: boolean;
      error?: string;
    },
  ) {
    await this.prisma.importJob.update({
      where: { id },
      data: {
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.findings !== undefined ? { findings: patch.findings as object } : {}),
        ...(patch.consent !== undefined ? { consent: patch.consent as object } : {}),
        ...(patch.targetProjectId !== undefined ? { targetProjectId: patch.targetProjectId } : {}),
        ...(patch.stagedFileCount !== undefined ? { stagedFileCount: patch.stagedFileCount } : {}),
        ...(patch.redactedCount !== undefined ? { redactedCount: patch.redactedCount } : {}),
        ...(patch.creditsReserved !== undefined ? { creditsReserved: patch.creditsReserved } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
      },
    });
  }

  async getImportJob(id: string) {
    const row = await this.prisma.importJob.findUnique({ where: { id } });

    if (!row) {
      return undefined;
    }

    return {
      id: row.id,
      organizationId: row.organizationId,
      provider: row.provider,
      state: row.state,
      sourceRef: row.sourceRef ?? undefined,
      findings: row.findings as unknown,
      consent: row.consent as unknown,
      targetProjectId: row.targetProjectId ?? undefined,
      stagedFileCount: row.stagedFileCount,
      redactedCount: row.redactedCount,
      creditsReserved: row.creditsReserved,
      error: row.error ?? undefined,
      expiresAt: row.expiresAt?.toISOString(),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async reapExpiredImportJobs(nowIso: string): Promise<string[]> {
    const now = new Date(nowIso);
    // Non-terminal jobs only: COMMITTED/ROLLING_BACK/EXPIRED/CANCELLED are done.
    const stale = await this.prisma.importJob.findMany({
      where: {
        state: { notIn: ['COMMITTED', 'ROLLING_BACK', 'EXPIRED', 'CANCELLED'] },
        expiresAt: { not: null, lt: now },
      },
      select: { id: true },
    });

    if (stale.length === 0) {
      return [];
    }

    const ids = stale.map((row) => row.id);
    // updateMany never sets targetProjectId — the target stays unmounted.
    await this.prisma.importJob.updateMany({
      where: { id: { in: ids } },
      data: { state: 'EXPIRED', error: appPublicEnglish('IMPORT_STAGING_EXPIRED') },
    });

    return ids;
  }

  async deleteProjectSecret(projectId: string, key: string) {
    /*
     * find-then-delete raced a concurrent delete into an unhandled P2025; use a
     * count-gated deleteMany so a lost race is reported as "already gone".
     */
    return this.withDatabaseBindingMutation(projectId, key, async (tx) => {
      const existing = await tx.projectSecret.findUnique({ where: { projectId_key: { projectId, key } } });

      if (!existing) {
        return undefined;
      }

      const deleted = await tx.projectSecret.deleteMany({ where: { projectId, key } });

      return deleted.count > 0 ? mapSecret(existing) : undefined;
    });
  }

  async addProjectCollaborator(input: { projectId: string; userId: string; roleKey: string; expiresAt?: Date | null }) {
    return mapProjectCollaborator(
      await this.prisma.projectCollaborator.upsert({
        where: { projectId_userId: { projectId: input.projectId, userId: input.userId } },
        create: {
          projectId: input.projectId,
          userId: input.userId,
          roleKey: input.roleKey,
          expiresAt: input.expiresAt ?? null,
        },
        update: { roleKey: input.roleKey, expiresAt: input.expiresAt ?? null },
      }),
    );
  }

  async listProjectCollaborators(projectId: string) {
    return (await this.prisma.projectCollaborator.findMany({ where: { projectId } })).map(mapProjectCollaborator);
  }

  async removeProjectCollaborator(input: { projectId: string; userId: string }): Promise<boolean> {
    const result = await this.prisma.projectCollaborator.deleteMany({
      where: { projectId: input.projectId, userId: input.userId },
    });

    return result.count > 0;
  }

  async recordProjectActivity(input: {
    projectId: string;
    actorUserId?: string;
    action: string;
    metadata?: Record<string, unknown>;
  }) {
    const activity = await this.prisma.projectActivity.create({
      data: { ...input, metadata: (input.metadata ?? undefined) as any },
    });
    return mapProjectActivity(activity);
  }

  async listProjectActivity(projectId: string, options: ProjectActivityListOptions = {}) {
    const limit = options.limit ? Math.min(Math.max(options.limit, 1), 200) : undefined;
    const where: any = { projectId };

    if (options.action) {
      where.action = options.action;
    }

    if (options.actorUserId) {
      where.actorUserId = options.actorUserId;
    }

    if (options.since || options.until) {
      where.createdAt = {
        ...(options.since ? { gte: new Date(options.since) } : {}),
        ...(options.until ? { lte: new Date(options.until) } : {}),
      };
    }

    /*
     * Bound the query so a long-lived project's activity table (one row per AI
     * action / file save / deploy) can't be loaded wholesale into memory. With
     * no search filter, `take: limit` is identical to the old fetch-all + slice.
     * With a search filter we still need to scan more rows than we return, so we
     * cap at a generous safety ceiling rather than fetching the entire table.
     */
    const SAFETY_CAP = 1000;
    const search = options.search?.trim().toLowerCase();
    const requestedOrder = options.order ?? 'asc';
    const take = search ? SAFETY_CAP : (limit ?? SAFETY_CAP);

    const records = (
      await this.prisma.projectActivity.findMany({
        where,

        /*
         * When searching we scan a capped window rather than the whole table.
         * Always take the MOST RECENT rows (desc) in that case so a search can
         * match recent activity on a project with more than SAFETY_CAP rows —
         * `orderBy: asc` + `take` previously fetched the OLDEST 1000 and could
         * never surface a recent match. Re-sort to the requested order below.
         */
        orderBy: { createdAt: search ? 'desc' : requestedOrder },
        take,
      })
    ).map(mapProjectActivity);

    const filtered = search
      ? records.filter(
          (activity) =>
            activity.action.toLowerCase().includes(search) ||
            activity.actorUserId?.toLowerCase().includes(search) ||
            JSON.stringify(activity.metadata ?? {})
              .toLowerCase()
              .includes(search),
        )
      : records;

    // We fetched desc when searching; restore the caller's requested order.
    const ordered = search && requestedOrder === 'asc' ? [...filtered].reverse() : filtered;

    return typeof limit === 'number' ? ordered.slice(0, limit) : ordered;
  }

  async getFirstProjectIdea(projectId: string) {
    // A transcript read needs only this small binding, not the project's files or editor state.
    const [row] = await this.prisma.$queryRaw<Array<{ binding: unknown }>>`
      SELECT state #> '{chat,firstProjectIdea}' AS binding FROM "ProjectIdeState" WHERE "projectId" = ${projectId}
    `;
    return row?.binding;
  }

  async getProjectIdeState(projectId: string, client: Pick<DatabaseClient, 'projectIdeState'> = this.prisma) {
    const state = await client.projectIdeState.findUnique({ where: { projectId } });
    return state ? mapProjectIdeState(state) : undefined;
  }

  async upsertProjectIdeState(
    input: {
      projectId: string;
      state: unknown;
      updatedByUserId?: string;
      expectedVersion?: number | null;
    },
    client: Pick<DatabaseClient, 'projectIdeState'> = this.prisma,
  ) {
    if (input.expectedVersion !== undefined) {
      // Return the row from this CAS. A later SELECT can already see the next writer.
      const [updated] =
        input.expectedVersion === null
          ? await client.projectIdeState.createManyAndReturn({
              data: { projectId: input.projectId, state: input.state as any, updatedByUserId: input.updatedByUserId },
              skipDuplicates: true,
            })
          : await client.projectIdeState.updateManyAndReturn({
              where: { projectId: input.projectId, version: input.expectedVersion },
              data: {
                state: input.state as any,
                updatedByUserId: input.updatedByUserId,
                version: { increment: 1 },
              },
            });

      if (!updated) {
        throw Object.assign(new Error(appPublicEnglish('IDE_STATE_VERSION_CONFLICT')), {
          code: 'IDE_STATE_VERSION_CONFLICT',
        });
      }

      return mapProjectIdeState(updated);
    }

    return mapProjectIdeState(
      await client.projectIdeState.upsert({
        where: { projectId: input.projectId },
        create: {
          projectId: input.projectId,
          state: input.state as any,
          updatedByUserId: input.updatedByUserId,
        },
        update: {
          state: input.state as any,
          updatedByUserId: input.updatedByUserId,
          version: { increment: 1 },
        },
      }),
    );
  }

  async getWorkspaceIdeState(workspaceId: string) {
    const state = await this.prisma.workspaceIdeState.findUnique({ where: { workspaceId } });
    return state ? mapWorkspaceIdeState(state) : undefined;
  }

  async upsertWorkspaceIdeState(input: {
    workspaceId: string;
    state: unknown;
    updatedByUserId?: string;
    expectedVersion?: number;
  }) {
    if (input.expectedVersion !== undefined) {
      // Atomic optimistic-concurrency write — see upsertProjectIdeState.
      const result = await this.prisma.workspaceIdeState.updateMany({
        where: { workspaceId: input.workspaceId, version: input.expectedVersion },
        data: {
          state: input.state as any,
          updatedByUserId: input.updatedByUserId,
          version: { increment: 1 },
        },
      });

      if (result.count === 0) {
        throw Object.assign(new Error(appPublicEnglish('IDE_STATE_VERSION_CONFLICT')), {
          code: 'IDE_STATE_VERSION_CONFLICT',
        });
      }

      const updated = await this.prisma.workspaceIdeState.findUnique({ where: { workspaceId: input.workspaceId } });

      if (!updated) {
        // The row was deleted/archived between the updateMany and this read.
        throw Object.assign(new Error(appPublicEnglish('IDE_STATE_NOT_FOUND')), { code: 'IDE_STATE_NOT_FOUND' });
      }

      return mapWorkspaceIdeState(updated);
    }

    return mapWorkspaceIdeState(
      await this.prisma.workspaceIdeState.upsert({
        where: { workspaceId: input.workspaceId },
        create: {
          workspaceId: input.workspaceId,
          state: input.state as any,
          updatedByUserId: input.updatedByUserId,
        },
        update: {
          state: input.state as any,
          updatedByUserId: input.updatedByUserId,
          version: { increment: 1 },
        },
      }),
    );
  }

  async updateWorkspaceGitRepositoryUrl(input: { workspaceId: string; gitRepositoryUrl: string | null }) {
    return mapWorkspace(
      await this.prisma.workspace.update({
        where: { id: input.workspaceId },
        data: { gitRepositoryUrl: input.gitRepositoryUrl },
      }),
    );
  }

  async upsertCollaborationPresence(input: {
    projectId: string;
    userId: string;
    sessionId: string;
    status?: CollaborationPresenceRecord['status'];
    filePath?: string;
    cursor?: unknown;
    selection?: unknown;
    mode?: CollaborationPresenceRecord['mode'];
    terminalAccess?: boolean;
  }) {
    /*
     * Ownership guard: the unique key is (projectId, sessionId) and does NOT
     * include userId, so a caller who supplies another user's sessionId would
     * otherwise upsert (hijack/spoof) that user's presence row — changing their
     * cursor/file/terminalAccess as broadcast to the room. Reject when an
     * existing row for this (projectId, sessionId) belongs to a different user.
     */
    const existingPresence = await this.prisma.collaborationPresence.findUnique({
      where: { projectId_sessionId: { projectId: input.projectId, sessionId: input.sessionId } },
      select: { userId: true },
    });

    if (existingPresence && existingPresence.userId !== input.userId) {
      throw Object.assign(new Error(appPublicEnglish('PRESENCE_FORBIDDEN')), {
        statusCode: 403,
        code: 'PRESENCE_FORBIDDEN',
      });
    }

    return mapCollaborationPresence(
      await this.prisma.collaborationPresence.upsert({
        where: { projectId_sessionId: { projectId: input.projectId, sessionId: input.sessionId } },
        create: {
          projectId: input.projectId,
          userId: input.userId,
          sessionId: input.sessionId,
          status: input.status ?? 'online',
          filePath: input.filePath,
          cursor: input.cursor as any,
          selection: input.selection as any,
          mode: input.mode ?? 'editing',
          terminalAccess: input.terminalAccess ?? false,
        },

        /*
         * Field-selective update: only overwrite fields the caller actually
         * provided. A routine presence heartbeat omits terminalAccess/cursor/
         * selection/filePath, and blindly writing `?? false`/undefined would
         * revoke just-granted terminal access and null out another client's
         * cursor/file. status/mode always carry schema defaults so they're safe
         * to set unconditionally.
         */
        update: {
          status: input.status ?? 'online',
          mode: input.mode ?? 'editing',
          ...(input.filePath !== undefined ? { filePath: input.filePath } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor as any } : {}),
          ...(input.selection !== undefined ? { selection: input.selection as any } : {}),
          ...(input.terminalAccess !== undefined ? { terminalAccess: input.terminalAccess } : {}),
        },
      }),
    );
  }

  async removeCollaborationPresence(projectId: string, sessionId: string) {
    const deleted = await this.prisma.collaborationPresence.deleteMany({ where: { projectId, sessionId } });
    return deleted.count > 0;
  }

  async listCollaborationPresence(projectId: string) {
    return (
      await this.prisma.collaborationPresence.findMany({ where: { projectId }, orderBy: { updatedAt: 'desc' } })
    ).map(mapCollaborationPresence);
  }

  async createCollaborationComment(input: {
    projectId: string;
    userId: string;
    filePath?: string;
    line?: number;
    selection?: unknown;
    body: string;
  }) {
    return mapCollaborationComment(
      await this.prisma.collaborationComment.create({
        data: { ...input, selection: (input.selection ?? undefined) as any },
      }),
    );
  }

  async listCollaborationComments(projectId: string) {
    return (
      await this.prisma.collaborationComment.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } })
    ).map(mapCollaborationComment);
  }

  async createProjectShareLink(input: {
    projectId: string;
    tokenHash: string;
    roleKey: ProjectShareLinkRecord['roleKey'];
    expiresAt: Date;
    createdByUserId?: string;
  }) {
    return mapProjectShareLink(await this.prisma.projectShareLink.create({ data: input }));
  }

  async listProjectShareLinks(projectId: string) {
    return (await this.prisma.projectShareLink.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' } })).map(
      mapProjectShareLink,
    );
  }

  async findProjectShareLinkByToken(token: string) {
    const link = await this.prisma.projectShareLink.findUnique({ where: { tokenHash: hashToken(token) } });

    if (!link || link.revokedAt || link.expiresAt.getTime() < Date.now()) {
      return undefined;
    }

    return mapProjectShareLink(link);
  }

  async revokeProjectShareLink(input: { projectId: string; id: string }) {
    const result = await this.prisma.projectShareLink.updateMany({
      where: { id: input.id, projectId: input.projectId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return result.count > 0;
  }

  async createChatShare(input: {
    tokenHash: string;
    conversationId: string;
    projectId: string;
    authorUserId: string;
    title?: string;
    payload: unknown;
    allowFork?: boolean;
    expiresAt?: Date;
  }) {
    return mapChatShare(
      await this.prisma.chatShare.create({
        data: {
          tokenHash: input.tokenHash,
          conversationId: input.conversationId,
          projectId: input.projectId,
          authorUserId: input.authorUserId,
          title: input.title,
          payloadJson: input.payload as Prisma.InputJsonValue,
          allowFork: input.allowFork ?? false,
          expiresAt: input.expiresAt,
        },
      }),
    );
  }

  async findChatShareByTokenHash(tokenHash: string) {
    const share = await this.prisma.chatShare.findUnique({ where: { tokenHash } });

    if (!share || share.revokedAt || (share.expiresAt && share.expiresAt.getTime() < Date.now())) {
      return undefined;
    }

    return mapChatShare(share);
  }

  async listChatShares(projectId: string) {
    return (await this.prisma.chatShare.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' } })).map(
      mapChatShare,
    );
  }

  async revokeChatShare(input: { id: string; authorUserId?: string; projectId?: string }) {
    const result = await this.prisma.chatShare.updateMany({
      where: {
        id: input.id,
        revokedAt: null,
        ...(input.authorUserId ? { authorUserId: input.authorUserId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
      data: { revokedAt: new Date() },
    });

    return result.count > 0;
  }

  async upsertAgentPatchProposal(input: {
    id: string;
    projectId: string;
    artifactId: string;
    messageId: string;
    actionId: string;
    filePath: string;
    relativePath: string;
    originalContent: string;
    proposedContent: string;
    hunks: unknown;
    status: AgentPatchProposalStatus;
    error?: string;
  }) {
    const existing = await this.prisma.agentPatchProposal.findUnique({
      where: { id: input.id },
      select: { projectId: true },
    });

    if (existing && existing.projectId !== input.projectId) {
      throw Object.assign(new Error(appPublicEnglish('AGENT_PATCH_PROPOSAL_NOT_FOUND')), {
        statusCode: 404,
        code: 'AGENT_PATCH_PROPOSAL_NOT_FOUND',
      });
    }

    return mapAgentPatchProposal(
      await this.prisma.agentPatchProposal.upsert({
        where: { id: input.id },
        create: {
          id: input.id,
          projectId: input.projectId,
          artifactId: input.artifactId,
          messageId: input.messageId,
          actionId: input.actionId,
          filePath: input.filePath,
          relativePath: input.relativePath,
          originalContent: input.originalContent,
          proposedContent: input.proposedContent,
          hunks: input.hunks as any,
          status: input.status,
          error: input.error,
        },
        update: {
          proposedContent: input.proposedContent,
          hunks: input.hunks as any,
          status: input.status,
          error: input.error,
        },
      }),
    );
  }

  async listOpenAgentPatchProposals(projectId: string) {
    return (
      await this.prisma.agentPatchProposal.findMany({
        where: { projectId, status: { in: ['pending', 'applying', 'failed'] } },
        orderBy: { updatedAt: 'desc' },
      })
    ).map(mapAgentPatchProposal);
  }

  async deleteAgentPatchProposal(projectId: string, id: string) {
    const deleted = await this.prisma.agentPatchProposal.deleteMany({ where: { projectId, id } });
    return deleted.count > 0;
  }

  async recordAgentRepairEvent(input: {
    projectId: string;
    messageId?: string;
    artifactId?: string;
    actionId?: string;
    relativePath: string;
    attempt?: number;
    outcome: AgentRepairOutcome;
    validationError?: string;
    repairError?: string;
  }) {
    return mapAgentRepairEvent(
      await this.prisma.agentRepairEvent.create({
        data: {
          projectId: input.projectId,
          messageId: input.messageId,
          artifactId: input.artifactId,
          actionId: input.actionId,
          relativePath: input.relativePath,
          attempt: input.attempt ?? 1,
          outcome: input.outcome,
          validationError: input.validationError,
          repairError: input.repairError,
        },
      }),
    );
  }

  async listAgentRepairEvents(projectId: string, options?: { take?: number }) {
    return (
      await this.prisma.agentRepairEvent.findMany({
        where: { projectId },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(options?.take ?? 100, 1), 500),
      })
    ).map(mapAgentRepairEvent);
  }

  async listConsensusRecords(projectId: string, options?: { take?: number }) {
    /*
     * ConsensusRecord has no projectId of its own; it hangs off AgentRun via runId.
     * Scope by the parent run's projectId (a nested relation filter) so ONLY this
     * project's consensus rows are returned — tenant isolation is enforced here.
     */
    return (
      await this.prisma.consensusRecord.findMany({
        where: { run: { projectId } },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(options?.take ?? 50, 1), 200),
      })
    ).map(mapConsensusRecord);
  }

  async getConsensusRecordDetail(projectId: string, runId: string) {
    /*
     * Same tenant-isolation guard as listConsensusRecords: scope by the parent
     * run's projectId so a runId from another project can't be read. Returns the
     * full record incl. the persisted per-agent vote (claimVotes/conflicts/
     * consolidated JSON), or undefined when no such record exists in this project.
     */
    const row = await this.prisma.consensusRecord.findFirst({
      where: { runId, run: { projectId } },
    });

    return row ? mapConsensusRecordDetail(row) : undefined;
  }

  async listProjectSkillOverrides(projectId: string) {
    return (
      await this.prisma.projectSkill.findMany({
        where: { projectId },
        select: { skillId: true, enabled: true, updatedAt: true },
      })
    ).map((row) => ({ skillId: row.skillId, enabled: row.enabled, updatedAt: row.updatedAt.toISOString() }));
  }

  async setProjectSkillEnabled(input: { projectId: string; skillId: string; enabled: boolean }) {
    const row = await this.prisma.projectSkill.upsert({
      where: { projectId_skillId: { projectId: input.projectId, skillId: input.skillId } },
      create: { projectId: input.projectId, skillId: input.skillId, enabled: input.enabled },
      update: { enabled: input.enabled },
      select: { skillId: true, enabled: true, updatedAt: true },
    });

    return { skillId: row.skillId, enabled: row.enabled, updatedAt: row.updatedAt.toISOString() };
  }

  async listInstalledSkills(scope: InstalledSkillScope, scopeId: string): Promise<InstalledSkillRecord[]> {
    const rows = await this.prisma.installedSkill.findMany({
      where: { scope, scopeId },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map((row) => this.#toInstalledSkill(row));
  }

  async installSkill(input: InstallSkillInput): Promise<{ record: InstalledSkillRecord; created: boolean }> {
    const existing = await this.prisma.installedSkill.findUnique({
      where: {
        scope_scopeId_ownerRepo: { scope: input.scope, scopeId: input.scopeId, ownerRepo: input.ownerRepo },
      },
    });

    if (existing) {
      return { record: this.#toInstalledSkill(existing), created: false };
    }

    const created = await this.prisma.installedSkill.create({
      data: {
        scope: input.scope,
        scopeId: input.scopeId,
        ownerRepo: input.ownerRepo,
        name: input.name,
        description: input.description,
        instructions: input.instructions,
        homepageUrl: input.homepageUrl ?? null,
        installedByUserId: input.installedByUserId ?? null,
        origin: input.origin ?? 'github',
        enabled: input.enabled ?? true,
        contentHash: input.contentHash ?? null,
        auditVerdict: input.auditVerdict ?? null,
        auditFindings: input.auditFindings ? JSON.stringify(input.auditFindings) : null,
        auditedAt: input.auditedAt ? new Date(input.auditedAt) : null,
        manifestName: input.manifestName ?? null,
        resourcesJson: input.resources ? JSON.stringify(input.resources) : null,
      },
    });

    return { record: this.#toInstalledSkill(created), created: true };
  }

  async uninstallSkill(scope: InstalledSkillScope, scopeId: string, ownerRepo: string): Promise<boolean> {
    const result = await this.prisma.installedSkill.deleteMany({ where: { scope, scopeId, ownerRepo } });

    return result.count > 0;
  }

  async setInstalledSkillEnabled(input: {
    scope: InstalledSkillScope;
    scopeId: string;
    ownerRepo: string;
    enabled: boolean;
  }): Promise<InstalledSkillRecord | undefined> {
    const current = await this.prisma.installedSkill.findUnique({
      where: {
        scope_scopeId_ownerRepo: { scope: input.scope, scopeId: input.scopeId, ownerRepo: input.ownerRepo },
      },
    });

    if (!current) {
      return undefined;
    }

    // Fail-closed enforcement: a revoked or audit-rejected skill can never be
    // enabled. Return the unchanged row so the caller sees it stayed disabled.
    const blocked = current.revokedAt !== null || current.auditVerdict === 'rejected';

    if (input.enabled && blocked) {
      return this.#toInstalledSkill(current);
    }

    const row = await this.prisma.installedSkill.update({
      where: {
        scope_scopeId_ownerRepo: { scope: input.scope, scopeId: input.scopeId, ownerRepo: input.ownerRepo },
      },
      data: { enabled: input.enabled },
    });

    return this.#toInstalledSkill(row);
  }

  async revokeSkill(input: {
    scope: InstalledSkillScope;
    scopeId: string;
    ownerRepo: string;
    revokedByUserId?: string | null;
    reason?: string | null;
  }): Promise<InstalledSkillRecord | undefined> {
    const existing = await this.prisma.installedSkill.findUnique({
      where: {
        scope_scopeId_ownerRepo: { scope: input.scope, scopeId: input.scopeId, ownerRepo: input.ownerRepo },
      },
    });

    if (!existing) {
      return undefined;
    }

    const row = await this.prisma.installedSkill.update({
      where: {
        scope_scopeId_ownerRepo: { scope: input.scope, scopeId: input.scopeId, ownerRepo: input.ownerRepo },
      },
      data: {
        enabled: false,
        revokedAt: existing.revokedAt ?? new Date(),
        revokedByUserId: input.revokedByUserId ?? existing.revokedByUserId ?? null,
        revokeReason: input.reason ?? existing.revokeReason ?? null,
      },
    });

    return this.#toInstalledSkill(row);
  }

  async recordSkillAudit(input: RecordSkillAuditInput): Promise<SkillAuditEventRecord> {
    const row = await this.prisma.skillAuditEvent.create({
      data: {
        scope: input.scope,
        scopeId: input.scopeId,
        ownerRepo: input.ownerRepo,
        action: input.action,
        verdict: input.verdict ?? null,
        findingsJson: input.findings ? JSON.stringify(input.findings) : null,
        contentHash: input.contentHash ?? null,
        actorUserId: input.actorUserId ?? null,
      },
    });

    return this.#toSkillAuditEvent(row);
  }

  async listSkillAuditEvents(
    scope: InstalledSkillScope,
    scopeId: string,
    options: { ownerRepo?: string; limit?: number } = {},
  ): Promise<SkillAuditEventRecord[]> {
    const rows = await this.prisma.skillAuditEvent.findMany({
      where: { scope, scopeId, ...(options.ownerRepo ? { ownerRepo: options.ownerRepo } : {}) },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(options.limit ?? 100, 1), 500),
    });

    return rows.map((row) => this.#toSkillAuditEvent(row));
  }

  async countInstallsByRepo(): Promise<Record<string, number>> {
    const grouped = await this.prisma.installedSkill.groupBy({
      by: ['ownerRepo'],
      _count: { _all: true },
    });

    const counts: Record<string, number> = {};

    for (const row of grouped) {
      counts[row.ownerRepo] = row._count._all;
    }

    return counts;
  }

  #toInstalledSkill(row: {
    id: string;
    scope: string;
    scopeId: string;
    ownerRepo: string;
    name: string;
    description: string;
    instructions: string;
    homepageUrl: string | null;
    enabled: boolean;
    installedByUserId: string | null;
    createdAt: Date;
    updatedAt: Date;
    origin?: string | null;
    contentHash?: string | null;
    auditVerdict?: string | null;
    auditFindings?: string | null;
    auditedAt?: Date | null;
    manifestName?: string | null;
    resourcesJson?: string | null;
    revokedAt?: Date | null;
    revokedByUserId?: string | null;
    revokeReason?: string | null;
  }): InstalledSkillRecord {
    return {
      id: row.id,
      scope: row.scope as InstalledSkillScope,
      scopeId: row.scopeId,
      ownerRepo: row.ownerRepo,
      name: row.name,
      description: row.description,
      instructions: row.instructions,
      homepageUrl: row.homepageUrl,
      enabled: row.enabled,
      installedByUserId: row.installedByUserId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      origin: row.origin ?? 'github',
      contentHash: row.contentHash ?? null,
      auditVerdict: (row.auditVerdict as InstalledSkillRecord['auditVerdict']) ?? null,
      auditFindings: parseJsonArray<InstalledSkillRecord['auditFindings'][number]>(row.auditFindings),
      auditedAt: row.auditedAt ? row.auditedAt.toISOString() : null,
      manifestName: row.manifestName ?? null,
      resources: parseJsonArray<InstalledSkillRecord['resources'][number]>(row.resourcesJson),
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      revokedByUserId: row.revokedByUserId ?? null,
      revokeReason: row.revokeReason ?? null,
    };
  }

  #toSkillAuditEvent(row: {
    id: string;
    scope: string;
    scopeId: string;
    ownerRepo: string;
    action: string;
    verdict: string | null;
    findingsJson: string | null;
    contentHash: string | null;
    actorUserId: string | null;
    createdAt: Date;
  }): SkillAuditEventRecord {
    return {
      id: row.id,
      scope: row.scope as InstalledSkillScope,
      scopeId: row.scopeId,
      ownerRepo: row.ownerRepo,
      action: row.action,
      verdict: (row.verdict as SkillAuditEventRecord['verdict']) ?? null,
      findings: parseJsonArray<SkillAuditEventRecord['findings'][number]>(row.findingsJson),
      contentHash: row.contentHash,
      actorUserId: row.actorUserId,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async createWorkspace(input: {
    id?: string;
    projectId: string;
    name: string;
    runtimeMode: string;
    environment?: string;
  }) {
    /*
     * Persist the created workspace first so Prisma can mint the id when the
     * caller doesn't supply one. Once we have the id, allocate a relative
     * gitPath under the project storage root so each workspace has its own
     * isolated git working tree. Both writes share an interactive transaction
     * so a crash between them can never leave a row with a null gitPath.
     */
    const updated = await this.prisma.$transaction(async (tx) => {
      const created = await tx.workspace.create({
        data: { ...input, status: 'PENDING' },
      });

      const gitPath = workspaceRelativeGitPath(created.id);

      return tx.workspace.update({
        where: { id: created.id },
        data: { gitPath },
      });
    });

    return mapWorkspace(updated);
  }

  async getWorkspace(id: string) {
    const workspace = await this.prisma.workspace.findUnique({ where: { id } });
    return workspace ? mapWorkspace(workspace) : undefined;
  }

  async listWorkspaces(projectId: string) {
    return (await this.prisma.workspace.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' } })).map(
      mapWorkspace,
    );
  }

  /**
   * BUG-CREATE-001 — le quota comptait des LIGNES, pas des espaces qui tournent.
   *
   * Mesuré en production le 2026-09-01 : **198 espaces comptés actifs pour 2 pods
   * réellement en cours** — un facteur 99. 196 d'entre eux n'avaient pas été
   * touchés depuis plus de 24 h, le plus récent des morts datant de 11 jours.
   * Chaque ligne morte retenait son créneau indéfiniment, et un utilisateur au
   * plafond ne pouvait plus créer un seul projet.
   *
   * La fenêtre de fraîcheur n'est pas un réglage arbitraire : les données
   * montrent une séparation nette. À 6 h il reste exactement 2 espaces — les
   * deux qui ont un pod — et le suivant a 11 jours. Aucun seuil entre 6 h et
   * 72 h ne change le résultat.
   *
   * Le risque résiduel est assumé et il est le bon sens : un espace réellement
   * vivant mais dont la ligne n'aurait pas bougé depuis 6 h ne serait plus
   * compté, donc le quota SOUS-compterait. Un utilisateur pourrait dépasser son
   * plan de quelques espaces. C'est sans commune mesure avec l'inverse — plus
   * personne ne peut rien créer.
   *
   * AUCUNE ÉCRITURE EN BASE ICI, et c'est délibéré. J'avais d'abord ajouté une
   * réconciliation qui remettait les lignes périmées à STOPPED. Vérification
   * faite AVANT de livrer : `STOPPED` n'est pas un état neutre — le
   * ramasse-miettes supprime un espace STOPPED après 24 h, PVC compris. La
   * réconciliation aurait donc armé la suppression de 196 espaces. On se
   * contente d'ignorer les lignes périmées à la lecture : elles restent en base,
   * rien n'est déclenché, et le quota cesse de bloquer.
   */
  static readonly ACTIVE_WORKSPACE_FRESHNESS_MS = 6 * 60 * 60 * 1000;

  async countActiveWorkspaces(organizationId: string, excludedWorkspaceIds: string[] = []) {
    return this.prisma.workspace.count({
      where: {
        project: { organizationId, deletedAt: null },
        status: { in: ['PENDING', 'STARTING', 'RUNNING'] },
        updatedAt: { gte: new Date(Date.now() - PrismaApiStore.ACTIVE_WORKSPACE_FRESHNESS_MS) },
        ...(excludedWorkspaceIds.length ? { id: { notIn: excludedWorkspaceIds } } : {}),
      },
    });
  }

  async listActiveWorkspaces(organizationId: string) {
    return (
      await this.prisma.workspace.findMany({
        where: {
          project: { organizationId, deletedAt: null },
          status: { in: ['PENDING', 'STARTING', 'RUNNING'] },
        },
        orderBy: { updatedAt: 'asc' },
      })
    ).map(mapWorkspace);
  }

  async countSnapshots(organizationId: string, since?: Date) {
    /*
     * Exclude system-generated 'before-ai-change' snapshots from the user's
     * snapshots.count quota. They are created automatically on every AI
     * delete/rename/patch tool call WITHOUT consuming quota, but were counted
     * here — so they accumulated toward the cap and eventually 429'd the user's
     * manual snapshot endpoint even though they took no manual snapshots
     * (self-lockout). The quota governs user-initiated snapshots only.
     */
    /*
     * `since` borne le compte à la période d'usage courante. Sans lui, le total
     * était monotone et finissait par fermer définitivement le retour arrière —
     * exactement le piège décrit sur `countDeployments` juste en dessous.
     */
    return this.prisma.projectSnapshot.count({
      where: {
        project: { organizationId, deletedAt: null },
        kind: { not: 'before-ai-change' },
        ...(since ? { createdAt: { gte: since } } : {}),
      },
    });
  }

  async countDeployments(organizationId: string, since?: Date) {
    /*
     * Failed/canceled builds must not count against the deployment quota — they
     * produced no live deployment. Counting every row (the create handler
     * persists a QUEUED row before building, left FAILED on error) permanently
     * consumed quota: free plan (limit 0) blocked all deploys after one failed
     * build, and paid plans locked out once enough builds had failed.
     *
     * `since` scopes the count to the current usage period (per-period allowance);
     * without it the count was a monotonic lifetime total that eventually locked
     * out all deploys.
     */
    return this.prisma.deployment.count({
      where: {
        project: { organizationId, deletedAt: null },
        status: { notIn: ['FAILED', 'CANCELED'] },
        ...(since ? { createdAt: { gte: since } } : {}),
      },
    });
  }

  async countPublishedApps(organizationId: string, options: { excludeProjectId?: string } = {}) {
    /*
     * "Published app" = a distinct project with a live PRODUCTION deployment
     * (status READY). We count distinct projectIds (not deployment rows) so a
     * project that has been re-published several times counts once. Failed/
     * superseded builds are excluded by the READY filter.
     */
    const rows = await this.prisma.deployment.findMany({
      where: {
        project: { organizationId, deletedAt: null },
        environmentName: 'production',
        status: 'READY',
        ...(options.excludeProjectId ? { projectId: { not: options.excludeProjectId } } : {}),
      },
      select: { projectId: true },
      distinct: ['projectId'],
    });
    return rows.length;
  }

  async listExpiryCandidateDeployments(options: { take?: number } = {}) {
    const rows = await this.prisma.deployment.findMany({
      where: {
        environmentName: 'production',
        status: 'READY',
        provider: 'server',
        project: { deletedAt: null },
      },
      select: {
        id: true,
        projectId: true,
        provider: true,
        environmentName: true,
        status: true,
        createdAt: true,
        metadata: true,
        project: {
          select: {
            organizationId: true,
            organization: {
              select: {
                subscriptions: {
                  where: { status: 'ACTIVE' },
                  select: { plan: { select: { key: true } } },
                  take: 1,
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: options.take ?? 500,
    });

    return rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      organizationId: row.project?.organizationId,
      provider: row.provider,
      environmentName: row.environmentName ?? undefined,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      planKey: row.project?.organization?.subscriptions?.[0]?.plan?.key,
      expiredAt: ((row.metadata ?? {}) as Record<string, unknown>)?.expiredAt as string | undefined,
    }));
  }

  async listPublishedProjects(organizationId: string) {
    /*
     * Une ligne par PROJET, datée de sa publication la plus récente : republier
     * ne doit pas faire compter le projet deux fois, et l'expiration se calcule
     * sur la publication la plus récente.
     */
    const rows = await this.prisma.deployment.findMany({
      where: {
        project: { organizationId, deletedAt: null },
        environmentName: 'production',
        status: 'READY',
      },
      select: { projectId: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });

    const latest = new Map<string, Date>();

    for (const row of rows) {
      if (!latest.has(row.projectId)) {
        latest.set(row.projectId, row.createdAt);
      }
    }

    return [...latest.entries()].map(([projectId, publishedAt]) => ({
      projectId,
      publishedAt: publishedAt.toISOString(),
    }));
  }

  async createSnapshot(input: {
    projectId: string;
    label?: string;
    kind?: SnapshotRecord['kind'];
    manifest: unknown;
    storageKey?: string;
    byteLength?: number;
    createdByUserId?: string;
    conversationId?: string;
    turnIndex?: number;
  }) {
    return mapSnapshot(
      await this.prisma.projectSnapshot.create({
        data: {
          projectId: input.projectId,
          label: input.label,
          kind: input.kind ?? 'manual',
          manifest: input.manifest as any,
          storageKey: input.storageKey,
          byteLength: input.byteLength,
          createdByUserId: input.createdByUserId,
          conversationId: input.conversationId,
          turnIndex: input.turnIndex,
        },
      }),
    );
  }

  async getSnapshot(id: string) {
    const snapshot = await this.prisma.projectSnapshot.findUnique({ where: { id } });
    return snapshot ? mapSnapshot(snapshot) : undefined;
  }

  /**
   * PANEL-PERF — la requête est bornable et le manifeste projetable.
   *
   * Sans option, le comportement est celui d'avant, à l'identique : toutes les
   * lignes, manifeste complet. Le tri secondaire sur `id` rend l'ordre TOTAL,
   * sans quoi deux instantanés du même tour d'agent (même `createdAt` à la
   * seconde) pourraient s'échanger entre deux pages — et la pagination perdrait
   * ou dupliquerait une ligne.
   */
  async listSnapshots(projectId: string, options?: SnapshotListOptions) {
    const rows = await this.prisma.projectSnapshot.findMany({
      where: { projectId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(options?.take ? { take: options.take } : {}),
      ...(options?.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
    });

    return rows.map((row) => projectSnapshotManifest(mapSnapshot(row), options?.manifest));
  }

  async putProjectStorageObject(input: {
    projectId?: string;
    key: string;
    kind: ProjectStorageObjectRecord['kind'];
    contentBase64: string;
    byteLength: number;
    contentHash: string;
  }) {
    return mapProjectStorageObject(
      await this.prisma.projectStorageObject.upsert({
        where: { key: input.key },
        create: input,
        update: {
          projectId: input.projectId,
          kind: input.kind,
          contentBase64: input.contentBase64,
          byteLength: input.byteLength,
          contentHash: input.contentHash,
        },
      }),
    );
  }

  async getProjectStorageObject(key: string) {
    const object = await this.prisma.projectStorageObject.findUnique({ where: { key } });

    return object ? mapProjectStorageObject(object) : undefined;
  }

  async aggregateStorageBytesByOrg(): Promise<Array<{ organizationId: string; bytes: number }>> {
    const rows = await this.prisma.projectStorageObject.findMany({
      where: { project: { isNot: null } },
      select: { byteLength: true, project: { select: { organizationId: true } } },
    });

    const byOrg = new Map<string, number>();

    for (const row of rows) {
      const organizationId = row.project?.organizationId;

      if (!organizationId) {
        continue;
      }

      byOrg.set(organizationId, (byOrg.get(organizationId) ?? 0) + (row.byteLength ?? 0));
    }

    return [...byOrg.entries()].map(([organizationId, bytes]) => ({ organizationId, bytes }));
  }

  async getDatabaseInstanceByProject(
    projectId: string,
    environment = 'development',
  ): Promise<DatabaseInstanceRecord | undefined> {
    const row = await this.prisma.databaseInstance.findUnique({
      where: { projectId_environment: { projectId, environment } },
    });

    return row ? mapDatabaseInstance(row) : undefined;
  }

  async createMigrationExecution(input: {
    /** Preallocated only by dormant admission; absent preserves legacy IDs. */
    id?: string;
    projectId: string;
    organizationId: string;
    environment: string;
    idempotencyKey: string;
    activeLock: string;
    state: string;
    statementsSha256: string;
    statementCount: number;
    backwardCompatible: string;
    forwardCompatible: string;
    deploymentId?: string;
    createdByUserId?: string;
  }) {
    /*
     * Aucun try/catch ici : une violation d'unicité sur `activeLock` DOIT
     * remonter pour que l'appelant la traduise en refus (MIGRATION_LOCK_HELD).
     * L'avaler ici transformerait un verrou tenu en migration silencieusement
     * ignorée — et deux migrations concurrentes finiraient par se croiser.
     */
    const row = await this.prisma.dBMigrationExecution.create({
      data: {
        ...(input.id ? { id: input.id } : {}),
        projectId: input.projectId,
        organizationId: input.organizationId,
        environment: input.environment,
        idempotencyKey: input.idempotencyKey,
        activeLock: input.activeLock,
        state: input.state,
        statementsSha256: input.statementsSha256,
        statementCount: input.statementCount,
        backwardCompatible: input.backwardCompatible,
        forwardCompatible: input.forwardCompatible,
        deploymentId: input.deploymentId ?? null,
        createdByUserId: input.createdByUserId ?? null,
      },
    });

    return { id: row.id, state: row.state };
  }

  async updateMigrationExecution(
    id: string,
    patch: {
      state?: string;
      activeLock?: string | null;
      backupId?: string;
      backupVerifiedAt?: string;
      backupVerificationMethod?: string;
      appliedStatements?: number;
      error?: string;
      completedAt?: string;
    },
  ) {
    await this.prisma.dBMigrationExecution.update({
      where: { id },
      data: {
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        // `null` libère le verrou ; `undefined` le laisse intact.
        ...(patch.activeLock !== undefined ? { activeLock: patch.activeLock } : {}),
        ...(patch.backupId !== undefined ? { backupId: patch.backupId } : {}),
        ...(patch.backupVerifiedAt !== undefined ? { backupVerifiedAt: new Date(patch.backupVerifiedAt) } : {}),
        ...(patch.backupVerificationMethod !== undefined
          ? { backupVerificationMethod: patch.backupVerificationMethod }
          : {}),
        ...(patch.appliedStatements !== undefined ? { appliedStatements: patch.appliedStatements } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.completedAt !== undefined ? { completedAt: new Date(patch.completedAt) } : {}),
      },
    });
  }

  async getMigrationExecutionByIdempotencyKey(projectId: string, idempotencyKey: string) {
    const row = await this.prisma.dBMigrationExecution.findUnique({
      where: { projectId_idempotencyKey: { projectId, idempotencyKey } },
    });

    return row ? { id: row.id, state: row.state, appliedStatements: row.appliedStatements } : undefined;
  }

  async getMigrationExecution(id: string) {
    const row = await this.prisma.dBMigrationExecution.findUnique({ where: { id } });

    if (!row) {
      return undefined;
    }

    return {
      id: row.id,
      projectId: row.projectId,
      environment: row.environment,
      state: row.state,
      idempotencyKey: row.idempotencyKey,
      backupId: row.backupId ?? undefined,
      backupVerifiedAt: row.backupVerifiedAt?.toISOString(),
      backupVerificationMethod: row.backupVerificationMethod ?? undefined,
      statementCount: row.statementCount,
      appliedStatements: row.appliedStatements,
      backwardCompatible: row.backwardCompatible,
      forwardCompatible: row.forwardCompatible,
      error: row.error ?? undefined,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt?.toISOString(),
    };
  }

  async listDatabaseSnapshots(databaseInstanceId: string): Promise<DatabaseSnapshotRecord[]> {
    const rows = await this.prisma.databaseSnapshot.findMany({
      where: { databaseInstanceId },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map(mapDatabaseSnapshot);
  }

  async listDatabaseRestores(databaseInstanceId: string): Promise<DatabaseRestoreRecord[]> {
    const rows = await this.prisma.databaseRestore.findMany({
      where: { databaseInstanceId },
      orderBy: { createdAt: 'desc' },
      include: { execution: { select: { phase: true } } },
    });

    return rows.map(mapDatabaseRestore);
  }

  async createDatabaseRestore(input: {
    databaseInstanceId: string;
    snapshotId?: string;
    targetTimestamp?: string;
    requestedByUserId?: string;
  }): Promise<DatabaseRestoreRecord> {
    const row = await this.prisma.databaseRestore.create({
      data: {
        databaseInstanceId: input.databaseInstanceId,
        snapshotId: input.snapshotId ?? null,
        targetTimestamp: input.targetTimestamp ? new Date(input.targetTimestamp) : null,
        requestedByUserId: input.requestedByUserId ?? null,
      },
    });

    return mapDatabaseRestore(row);
  }

  async createDatabaseInstance(input: {
    projectId: string;
    organizationId: string;
    retentionDays: number;
    region?: string;
    environment?: string;
  }): Promise<DatabaseInstanceRecord> {
    return this.prisma.$transaction(async (tx) => {
      /*
       * Provisioning may have awaited an external provider. Do not persist its
       * captured organization after a transfer, or silently adopt the new owner.
       * Transfer and restore admission take this same Project lock first.
       */
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${input.projectId} FOR UPDATE`;
      const project = await tx.project.findUnique({ where: { id: input.projectId } });

      if (
        !project ||
        project.organizationId !== input.organizationId ||
        project.deletedAt ||
        project.runtimeDeletionPending
      ) {
        throw Object.assign(new Error(appPublicEnglish('DATABASE_PROVISION_STATE_CHANGED')), {
          statusCode: 409,
          code: 'DATABASE_PROVISION_STATE_CHANGED',
        });
      }

      const row = await tx.databaseInstance.create({
        data: {
          projectId: input.projectId,
          organizationId: input.organizationId,
          environment: input.environment ?? 'development',
          retentionDays: input.retentionDays,
          region: input.region ?? null,
          pitrEnabled: input.retentionDays > 0,
        },
      });

      return mapDatabaseInstance(row);
    });
  }

  async updateDatabaseInstance(
    id: string,
    patch: Partial<Pick<DatabaseInstanceRecord, 'status' | 'sizeBytes' | 'pitrEnabled' | 'region'>>,
  ): Promise<DatabaseInstanceRecord | undefined> {
    const row = await this.prisma.databaseInstance
      .update({
        where: { id },
        data: {
          status: patch.status,
          sizeBytes: patch.sizeBytes === undefined ? undefined : BigInt(patch.sizeBytes),
          pitrEnabled: patch.pitrEnabled,
          region: patch.region,
        },
      })
      .catch(() => undefined);

    return row ? mapDatabaseInstance(row) : undefined;
  }

  async reconcileDatabaseProvisioning(input: DatabaseProvisioningReconciliation) {
    const expected = input.expected;
    // This callback only finishes initial provisioning. It cannot reactivate a
    // suspended/deleted instance or bind any restored target to the old cluster.
    if (expected.status !== 'PROVISIONING' || expected.activeTargetRef || (expected.bindingVersion ?? 0) !== 0) {
      return undefined;
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${expected.projectId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "DatabaseInstance" WHERE id = ${expected.id} FOR UPDATE`;
      const project = await tx.project.findUnique({ where: { id: expected.projectId } });
      if (
        !project ||
        project.deletedAt ||
        project.runtimeDeletionPending ||
        project.organizationId !== expected.organizationId
      ) {
        return undefined;
      }
      if (await tx.databaseRestoreExecution.findUnique({ where: { activeLock: expected.id } })) return undefined;
      const key = expected.environment === 'production' ? 'PROD_DATABASE_URL' : 'DATABASE_URL';
      if (input.binding) {
        const secret = await tx.projectSecret.findUnique({
          where: { projectId_key: { projectId: expected.projectId, key } },
        });
        if (
          (secret?.id ?? undefined) !== input.binding.expectedSecret?.id ||
          (secret?.valueEncrypted ?? undefined) !== input.binding.expectedSecret?.valueEncrypted
        ) {
          return undefined;
        }
      }
      const changed = await tx.databaseInstance.updateMany({
        where: {
          id: expected.id,
          projectId: expected.projectId,
          organizationId: expected.organizationId,
          environment: expected.environment,
          status: 'PROVISIONING',
          updatedAt: new Date(expected.updatedAt),
          bindingVersion: 0,
          activeTargetRef: null,
        },
        data: { status: input.binding ? 'ACTIVE' : 'PROVISIONING' },
      });
      if (changed.count !== 1) return undefined;
      if (input.binding) {
        const valueEncrypted = input.binding.valueEncrypted;
        await tx.projectSecret.upsert({
          where: { projectId_key: { projectId: expected.projectId, key } },
          create: { projectId: expected.projectId, key, valueEncrypted, valueHash: hashToken(valueEncrypted) },
          update: { valueEncrypted, valueHash: hashToken(valueEncrypted) },
        });
      }
      return mapDatabaseInstance(await tx.databaseInstance.findUniqueOrThrow({ where: { id: expected.id } }));
    });
  }

  async createDatabaseSnapshot(input: {
    authorizedProject?: { projectId: string; organizationId: string };
    expectedSnapshotIds?: string[];
    databaseInstanceId: string;
    kind: 'auto' | 'manual';
    label?: string;
    createdByUserId?: string;
    expiresAt?: string;
  }): Promise<DatabaseSnapshotRecord> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.databaseInstance.findUniqueOrThrow({ where: { id: input.databaseInstanceId } });
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${before.projectId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "DatabaseInstance" WHERE id = ${before.id} FOR UPDATE`;
      const instance = await tx.databaseInstance.findUniqueOrThrow({ where: { id: before.id } });
      if (input.authorizedProject) {
        const { projectId, organizationId } = input.authorizedProject;
        const owner = await tx.project.findFirst({
          where: { id: projectId, organizationId, deletedAt: null, runtimeDeletionPending: false },
          select: { id: true },
        });
        if (!owner || before.projectId !== projectId || instance.projectId !== projectId || instance.organizationId !== organizationId) {
          throw new DatabaseRestoreError('RESTORE_INSTANCE_CHANGED');
        }
      }
      // Legacy backup addressing derives the original cluster name. Refuse to
      // label an old-cluster backup as a recovery point for the restored target.
      if (instance.activeTargetRef) throw new DatabaseRestoreError('RESTORE_BACKUP_TARGET_UNAVAILABLE', 503);
      const active = await tx.databaseRestoreExecution.findUnique({ where: { activeLock: instance.id } });
      if (active) throw new DatabaseRestoreError('RESTORE_BINDING_LOCKED');

      if (instance.status !== 'ACTIVE') {
        throw new DatabaseRestoreError('BACKUP_ADMISSION_CHANGED');
      }

      await requireBackupAdmission(tx, {
        projectId: instance.projectId,
        instanceId: instance.id,
        environment: instance.environment,
      });

      if (input.kind === 'auto' && input.expectedSnapshotIds) {
        const observed = new Set(input.expectedSnapshotIds);

        const current = await tx.databaseSnapshot.findMany({
          where: { databaseInstanceId: instance.id },
          select: { id: true },
        });

        if (observed.size !== current.length || current.some((row) => !observed.has(row.id))) {
          throw new DatabaseRestoreError('BACKUP_ADMISSION_CHANGED');
        }
      }
      const row = await tx.databaseSnapshot.create({
        data: {
          databaseInstanceId: input.databaseInstanceId,
          kind: input.kind,
          label: input.label ?? null,
          createdByUserId: input.createdByUserId ?? null,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        },
      });
      return mapDatabaseSnapshot(row);
    });
  }

  async pruneExpiredDatabaseSnapshots(nowMs: number): Promise<number> {
    const result = await this.prisma.databaseSnapshot.deleteMany({
      where: { expiresAt: { not: null, lt: new Date(nowMs) } },
    });

    return result.count;
  }

  async updateDatabaseRestore(
    id: string,
    patch: Partial<Pick<DatabaseRestoreRecord, 'status' | 'error' | 'startedAt' | 'completedAt'>>,
  ): Promise<DatabaseRestoreRecord | undefined> {
    // Legacy maintenance must not write a coordinated journal, including from a
    // replica without the injected driver. The condition is in the write itself.
    return this.prisma
      .$transaction(async (tx) => {
        const updated = await tx.databaseRestore.updateMany({
          where: { id, execution: { is: null } },
          data: {
            status: patch.status,
            error: patch.error,
            startedAt: patch.startedAt ? new Date(patch.startedAt) : undefined,
            completedAt: patch.completedAt ? new Date(patch.completedAt) : undefined,
          },
        });
        if (updated.count !== 1) return undefined;
        const row = await tx.databaseRestore.findUnique({ where: { id } });

        return row ? mapDatabaseRestore(row) : undefined;
      })
      .catch(() => undefined);
  }

  async listActiveDatabaseInstances(take = 500): Promise<DatabaseInstanceRecord[]> {
    const rows = await this.prisma.databaseInstance.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
      take,
    });

    return rows.map(mapDatabaseInstance);
  }

  async listPendingDatabaseRestores(take = 100): Promise<DatabaseRestoreRecord[]> {
    const rows = await this.prisma.databaseRestore.findMany({
      where: { status: { in: ['PENDING', 'RUNNING'] }, execution: { is: null } },
      orderBy: { createdAt: 'asc' },
      take,
    });

    return rows.map(mapDatabaseRestore);
  }

  async createDeployment(input: {
    projectId: string;
    workspaceId?: string;
    provider: string;
    environment?: DeploymentRecord['environment'];
    status?: DeploymentRecord['status'];
    url?: string;
    previewUrl?: string;
    productionUrl?: string;
    framework?: string;
    buildCommand?: string;
    outputDirectory?: string;
    branch?: string;
    commitSha?: string;
    customDomain?: string;
    logs?: DeploymentRecord['logs'];
    metadata?: Record<string, unknown>;
    rolledBackFromId?: string;
    parentDeploymentId?: string;
    machineSize?: string;
    startedAt?: string;
    finishedAt?: string;
    canceledAt?: string;
  }) {
    return mapDeployment(
      await this.prisma.deployment.create({
        data: {
          projectId: input.projectId,
          workspaceId: input.workspaceId,
          provider: input.provider,
          environmentName: input.environment ?? 'preview',
          status: input.status ?? 'QUEUED',
          url: input.url,
          previewUrl: input.previewUrl,
          productionUrl: input.productionUrl,
          framework: input.framework,
          buildCommand: input.buildCommand,
          outputDirectory: input.outputDirectory,
          branch: input.branch,
          commitSha: input.commitSha,
          customDomain: input.customDomain,
          logs: (input.logs ?? []) as any,
          metadata: (input.metadata ?? {}) as any,
          rolledBackFromId: input.rolledBackFromId,
          parentDeploymentId: input.parentDeploymentId,
          ...(input.machineSize ? { machineSize: input.machineSize } : {}),
          startedAt: input.startedAt ? new Date(input.startedAt) : undefined,
          finishedAt: input.finishedAt ? new Date(input.finishedAt) : undefined,
          canceledAt: input.canceledAt ? new Date(input.canceledAt) : undefined,
        } as any,
      }),
    );
  }

  async getDeployment(projectId: string, deploymentId: string) {
    const deployment = await this.prisma.deployment.findFirst({ where: { id: deploymentId, projectId } });
    return deployment ? mapDeployment(deployment) : undefined;
  }

  async getDeploymentOwnerStatus(deploymentId: string) {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: {
        projectId: true,
        status: true,
        createdAt: true,
        environmentName: true,
        // P104: the access config lives in metadata.access; the static-serve
        // gate reads it from here. Dropping it fails OPEN (see store.ts).
        metadata: true,
        /*
         * L'org et son abonnement sont nécessaires ICI : l'extinction à 30 jours
         * d'une publication Starter se décide dans le chemin de SERVICE, pas
         * seulement dans le compteur.
         */
        project: {
          select: {
            deletedAt: true,
            organizationId: true,
            organization: {
              select: {
                // Relation au PLURIEL : on ne retient que l'abonnement ACTIF.
                subscriptions: {
                  where: { status: 'ACTIVE' },
                  select: { status: true, plan: { select: { key: true } } },
                  take: 1,
                },
              },
            },
          },
        },
      },
    });

    if (!deployment) {
      return undefined;
    }

    const subscription = deployment.project?.organization?.subscriptions?.[0];

    return {
      projectId: deployment.projectId,
      status: deployment.status,
      projectDeletedAt: deployment.project?.deletedAt ?? null,
      createdAt: deployment.createdAt.toISOString(),
      environmentName: deployment.environmentName ?? undefined,
      organizationId: deployment.project?.organizationId,
      planKey: subscription?.status === 'ACTIVE' ? subscription.plan?.key : undefined,
      metadata: (deployment.metadata ?? undefined) as Record<string, unknown> | undefined,
    };
  }

  async updateDeployment(
    projectId: string,
    deploymentId: string,
    input: Partial<Omit<DeploymentRecord, 'id' | 'projectId' | 'createdAt'>>,
  ) {
    /*
     * Status transitions must be monotonic: once a deployment is terminal
     * (READY / FAILED / CANCELED) a late or out-of-order callback must not flip
     * it back (e.g. a slow provider poll marking a CANCELED build READY). When
     * this update sets a status, restrict the WHERE to non-terminal rows; if it
     * matches nothing the row is left as-is and returned unchanged.
     */
    const statusGuard = input.status !== undefined ? { status: { notIn: ['READY', 'FAILED', 'CANCELED'] as any } } : {};

    await this.prisma.deployment.updateMany({
      where: { id: deploymentId, projectId, ...statusGuard },
      data: {
        ...('environment' in input ? { environmentName: input.environment } : {}),
        status: input.status,
        url: input.url,
        previewUrl: input.previewUrl,
        productionUrl: input.productionUrl,
        framework: input.framework,
        buildCommand: input.buildCommand,
        outputDirectory: input.outputDirectory,
        branch: input.branch,
        commitSha: input.commitSha,
        customDomain: input.customDomain,
        logs: input.logs as any,
        metadata: input.metadata as any,
        rolledBackFromId: input.rolledBackFromId,
        lastMeteredAt: input.lastMeteredAt ? new Date(input.lastMeteredAt) : undefined,
        startedAt: input.startedAt ? new Date(input.startedAt) : undefined,
        finishedAt: input.finishedAt ? new Date(input.finishedAt) : undefined,
        canceledAt: input.canceledAt ? new Date(input.canceledAt) : undefined,
      } as any,
    });

    const deployment = await this.prisma.deployment.findFirstOrThrow({ where: { id: deploymentId, projectId } });

    return mapDeployment(deployment);
  }

  async listDeployments(projectId: string, options: { take?: number } = {}) {
    return (
      await this.prisma.deployment.findMany({
        where: { projectId },
        orderBy: { createdAt: 'desc' },

        /*
         * Cap the most-recent deployments. The /deployments endpoint fans out a
         * provider-status reconcile per row, so an unbounded list turned a
         * pollable endpoint into an unbounded burst of outbound calls on a
         * project with a long deploy history.
         */
        take: options.take ?? 100,
      })
    ).map(mapDeployment);
  }

  async listActiveServerDeployments() {
    return (
      await this.prisma.deployment.findMany({
        where: { provider: 'server', status: 'READY' as any },
        orderBy: { createdAt: 'asc' },
        // Bound one metering sweep; an unswept tail is billed on the next tick
        // (the watermark is per-row, so nothing is lost — only deferred).
        take: 500,
      })
    ).map(mapDeployment);
  }

  async createReleaseManifest(input: {
    projectId: string;
    deploymentId: string;
    environment: string;
    version: number;
    provider: string;
    artifactKind: 'static-snapshot' | 'server-image';
    artifactRef: string;
    artifactDigest: string;
    storeGeneration?: string;
    configDigest?: string;
    dbMigrationPoint?: string;
  }) {
    return mapReleaseManifest(
      await this.prisma.releaseManifest.create({
        data: {
          projectId: input.projectId,
          deploymentId: input.deploymentId,
          environment: input.environment,
          version: input.version,
          provider: input.provider,
          artifactKind: input.artifactKind,
          artifactRef: input.artifactRef,
          artifactDigest: input.artifactDigest,
          storeGeneration: input.storeGeneration ?? null,
          configDigest: input.configDigest ?? null,
          dbMigrationPoint: input.dbMigrationPoint ?? null,
        },
      }),
    );
  }

  async finalizeStaticRollback(input: Parameters<ApiStore['finalizeStaticRollback']>[0]) {
    const { manifest, url } = input;
    return this.prisma.$transaction(async (tx) => {
      const key = `release-manifest:${manifest.projectId}:${manifest.environment}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;

      const current = await tx.releaseManifest.findFirst({
        where: { projectId: manifest.projectId, environment: manifest.environment },
        orderBy: { version: 'desc' },
      });

      if (!current || current.deploymentId !== input.expectedCurrentId) {
        throw new Error(appPublicEnglish('ROLLBACK_RESTORE_FAILED_LOG'));
      }

      /*
       * Match the policy actually copied to the destination against the current
       * release. Hold both rows through manifest commit so a mid-copy rotation
       * cannot expose the restored bytes under an obsolete policy.
       */
      const policy = await tx.$queryRaw<Array<{ consistent: boolean }>>`
        SELECT (a.metadata->'access' IS NOT DISTINCT FROM b.metadata->'access') AS consistent
        FROM "Deployment" a JOIN "Deployment" b ON a."projectId"=b."projectId"
        WHERE a.id=${input.expectedCurrentId} AND b.id=${manifest.deploymentId}
          AND a."projectId"=${manifest.projectId} FOR SHARE OF a FOR UPDATE OF b
      `;

      if (!policy[0]?.consistent) {
        throw new Error(appPublicEnglish('ROLLBACK_RESTORE_FAILED_LOG'));
      }

      const ready = await tx.deployment.updateMany({
        where: { id: manifest.deploymentId, projectId: manifest.projectId, status: 'QUEUED', provider: 'static' },
        data: {
          status: 'READY',
          url,
          ...(manifest.environment === 'production' ? { productionUrl: url } : { previewUrl: url }),
          logs: input.logs as any,
          finishedAt: new Date(),
        },
      });

      if (ready.count !== 1) {
        throw new Error(appPublicEnglish('ROLLBACK_RESTORE_FAILED_LOG'));
      }

      await tx.releaseManifest.create({ data: { ...manifest, version: current.version + 1 } });

      return mapDeployment(await tx.deployment.findUniqueOrThrow({ where: { id: manifest.deploymentId } }));
    });
  }

  async listReleaseManifests(projectId: string, environment: string, options?: { take?: number }) {
    return (
      await this.prisma.releaseManifest.findMany({
        where: { projectId, environment },
        orderBy: { version: 'desc' },
        take: options?.take ?? 100,
      })
    ).map(mapReleaseManifest);
  }

  async getActiveRateCard() {
    const card = await this.prisma.rateCard.findFirst({
      where: { active: true },
      orderBy: { version: 'desc' },
      select: { version: true, data: true },
    });

    return card ? { version: card.version, data: card.data as unknown } : undefined;
  }

  async getActiveAgentRoutingCard() {
    const card = await this.prisma.agentRoutingCard.findFirst({
      where: { active: true },
      orderBy: { version: 'desc' },
      select: { version: true, data: true },
    });

    return card ? { version: card.version, data: card.data as unknown } : undefined;
  }

  async countAgentRoutingCards() {
    return this.prisma.agentRoutingCard.count();
  }

  async insertAgentRoutingCard(input: {
    version: number;
    data: unknown;
    sourceDate?: string;
    effectiveFrom?: string;
    active: boolean;
    createdByUserId?: string;
  }) {
    await this.prisma.agentRoutingCard.create({
      data: {
        version: input.version,
        data: input.data as object,
        sourceDate: input.sourceDate ?? null,
        effectiveFrom: input.effectiveFrom ? new Date(input.effectiveFrom) : new Date(),
        active: input.active,
        createdByUserId: input.createdByUserId ?? null,
      },
    });
  }

  async createAgentRoutingCardVersion(input: { data: unknown; sourceDate?: string; createdByUserId?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const latest = await tx.agentRoutingCard.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
      const version = (latest?.version ?? 0) + 1;

      await tx.agentRoutingCard.updateMany({
        where: { active: true },
        data: { active: false, effectiveTo: now },
      });

      /*
       * Stamp the assigned version + effectiveFrom into the JSON document too,
       * inside the same transaction, so the stored data is self-describing.
       */
      const stamped = {
        ...(input.data as Record<string, unknown>),
        version,
        effectiveFrom: now.toISOString(),
      };

      await tx.agentRoutingCard.create({
        data: {
          version,
          data: stamped,
          sourceDate: input.sourceDate ?? null,
          effectiveFrom: now,
          active: true,
          createdByUserId: input.createdByUserId ?? null,
        },
      });

      return { version, effectiveFrom: now.toISOString() };
    });
  }

  async listAgentRoutingCards(limit = 50) {
    const rows = await this.prisma.agentRoutingCard.findMany({
      orderBy: { version: 'desc' },
      take: Math.min(Math.max(limit, 1), 200),
      include: { createdBy: { select: { email: true } } },
    });

    return rows.map((row) => ({
      version: row.version,
      active: row.active,
      data: row.data as unknown,
      effectiveFrom: row.effectiveFrom.toISOString(),
      effectiveTo: row.effectiveTo?.toISOString(),
      sourceDate: row.sourceDate ?? undefined,
      createdAt: row.createdAt.toISOString(),
      createdByUserId: row.createdByUserId ?? undefined,
      createdByEmail: row.createdBy?.email ?? undefined,
    }));
  }

  async recordAgentCall(input: {
    userId?: string;
    organizationId?: string;
    projectId?: string;
    mode: string;
    highEffort: boolean;
    escalated: boolean;
    turbo: boolean;
    lineKey: string;
    provider: string;
    model: string;
    tokensIn: number;
    tokensOut: number;
    costMillicents: number;
    creditCents: number;
    marginMillicents: number;
    billedToUser: boolean;
    routingCardVersion: number;
    source: string;
  }) {
    await this.prisma.agentCallLog.create({
      data: {
        userId: input.userId ?? null,
        organizationId: input.organizationId ?? null,
        projectId: input.projectId ?? null,
        mode: input.mode,
        highEffort: input.highEffort,
        escalated: input.escalated,
        turbo: input.turbo,
        lineKey: input.lineKey,
        provider: input.provider,
        model: input.model,
        tokensIn: input.tokensIn,
        tokensOut: input.tokensOut,
        costMillicents: input.costMillicents,
        creditCents: input.creditCents,
        marginMillicents: input.marginMillicents,
        billedToUser: input.billedToUser,
        routingCardVersion: input.routingCardVersion,
        source: input.source,
      },
    });
  }

  async aggregateAgentCallVolume(sinceIso: string) {
    const rows = await this.prisma.agentCallLog.groupBy({
      by: ['lineKey'],
      where: { createdAt: { gte: new Date(sinceIso) } },
      _count: { _all: true },
      _sum: {
        tokensIn: true,
        tokensOut: true,
        costMillicents: true,
        creditCents: true,
        marginMillicents: true,
      },
    });

    return rows.map((row) => ({
      lineKey: row.lineKey,
      calls: row._count._all,
      tokensIn: row._sum.tokensIn ?? 0,
      tokensOut: row._sum.tokensOut ?? 0,
      costMillicents: row._sum.costMillicents ?? 0,
      creditCents: row._sum.creditCents ?? 0,
      marginMillicents: row._sum.marginMillicents ?? 0,
    }));
  }

  async listAgentCalls(limit = 100) {
    const rows = await this.prisma.agentCallLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 500),
    });

    return rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      userId: row.userId ?? undefined,
      organizationId: row.organizationId ?? undefined,
      projectId: row.projectId ?? undefined,
      mode: row.mode,
      highEffort: row.highEffort,
      escalated: row.escalated,
      turbo: row.turbo,
      lineKey: row.lineKey,
      provider: row.provider,
      model: row.model,
      tokensIn: row.tokensIn,
      tokensOut: row.tokensOut,
      costMillicents: row.costMillicents,
      creditCents: row.creditCents,
      marginMillicents: row.marginMillicents,
      billedToUser: row.billedToUser,
      routingCardVersion: row.routingCardVersion,
      source: row.source,
    }));
  }

  async listStaleDeployments(cutoffIso: string) {
    return (
      await this.prisma.deployment.findMany({
        where: {
          status: { in: ['QUEUED', 'BUILDING'] as any },
          updatedAt: { lt: new Date(cutoffIso) },
        },
        orderBy: { updatedAt: 'asc' },
        // Bound the sweep so a large backlog can't exceed a single reaper tick's
        // budget; the unswept tail is picked up on the next run.
        take: 200,
      })
    ).map(mapDeployment);
  }

  async createSupportTicket(input: { organizationId: string; userId: string; subject: string; category?: string }) {
    const ticket = await this.prisma.supportTicket.create({
      data: {
        organizationId: input.organizationId,
        userId: input.userId,
        subject: input.subject,

        // Category rides in the existing metadata JSON column (no migration).
        metadata: input.category ? { category: input.category } : undefined,
      },
    });
    return mapSupportTicket(ticket);
  }

  async listSupportTickets(organizationId: string) {
    return (
      await this.prisma.supportTicket.findMany({ where: { organizationId }, orderBy: { createdAt: 'desc' } })
    ).map(mapSupportTicket);
  }

  // I25: fetch a single ticket, scoped to its org so one org can't read another's
  // ticket by guessing an id. Returns null when the ticket isn't in that org.
  async getSupportTicket(organizationId: string, ticketId: string): Promise<SupportTicketRecord | null> {
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id: ticketId, organizationId } });
    return ticket ? mapSupportTicket(ticket) : null;
  }

  // I25: the conversation thread for a ticket, oldest first.
  async listTicketMessages(ticketId: string): Promise<TicketMessageRecord[]> {
    return (await this.prisma.ticketMessage.findMany({ where: { ticketId }, orderBy: { createdAt: 'asc' } })).map(
      mapTicketMessage,
    );
  }

  // I25: append a message (a user reply, an admin response, or a system note).
  async addTicketMessage(input: {
    ticketId: string;
    authorType: TicketMessageRecord['authorType'];
    authorUserId?: string;
    body: string;
  }): Promise<TicketMessageRecord> {
    return mapTicketMessage(
      await this.prisma.ticketMessage.create({
        data: {
          ticketId: input.ticketId,
          authorType: input.authorType,
          authorUserId: input.authorUserId ?? null,
          body: input.body,
        },
      }),
    );
  }

  async setFeatureFlag(input: { organizationId?: string; key: string; enabled: boolean; rolloutPercent?: number }) {
    const existing = await this.prisma.featureFlag.findFirst({
      where: { organizationId: input.organizationId ?? null, key: input.key },
    });

    // rolloutPercent lives in the `rules` JSON column; clamp to 0–100.
    const rules =
      input.rolloutPercent === undefined
        ? undefined
        : { rolloutPercent: Math.max(0, Math.min(100, Math.round(input.rolloutPercent))) };

    if (existing) {
      return mapFeatureFlag(
        await this.prisma.featureFlag.update({
          where: { id: existing.id },
          data: { enabled: input.enabled, ...(rules ? { rules } : {}) },
        }),
      );
    }

    /*
     * `[organizationId, key]` is unique, but organizationId is nullable so we
     * can't drive a Prisma upsert through the compound key for the global
     * (null-org) case. Two concurrent calls can both miss the findFirst above
     * and the second create() then violates the unique constraint, surfacing as
     * an uncoded 500 / duplicate row. Treat P2002 as "another writer won the
     * race" and fall back to updating the row they inserted.
     */
    try {
      return mapFeatureFlag(
        await this.prisma.featureFlag.create({
          data: { organizationId: input.organizationId, key: input.key, enabled: input.enabled, rules },
        }),
      );
    } catch (error) {
      if ((error as { code?: string })?.code !== 'P2002') {
        throw error;
      }

      const winner = await this.prisma.featureFlag.findFirst({
        where: { organizationId: input.organizationId ?? null, key: input.key },
      });

      if (!winner) {
        throw error;
      }

      return mapFeatureFlag(
        await this.prisma.featureFlag.update({
          where: { id: winner.id },
          data: { enabled: input.enabled, ...(rules ? { rules } : {}) },
        }),
      );
    }
  }

  async listFeatureFlags(organizationId?: string) {
    return (
      await this.prisma.featureFlag.findMany({
        where: { organizationId: organizationId ?? null },
        orderBy: { key: 'asc' },
        // Bound the payload — an unbounded findMany on a misconfigured tenant could
        // return an enormous list. 1000 flags is far beyond any real registry.
        take: 1000,
      })
    ).map(mapFeatureFlag);
  }

  async findFeatureFlag(key: string, organizationId?: string) {
    if (organizationId) {
      const scoped = await this.prisma.featureFlag.findFirst({ where: { organizationId, key } });

      if (scoped) {
        return mapFeatureFlag(scoped);
      }
    }

    const global = await this.prisma.featureFlag.findFirst({ where: { organizationId: null, key } });

    return global ? mapFeatureFlag(global) : undefined;
  }

  async listEffectiveFeatureFlags(organizationId?: string) {
    const [globals, scoped] = await Promise.all([
      this.prisma.featureFlag.findMany({ where: { organizationId: null } }),
      organizationId
        ? this.prisma.featureFlag.findMany({ where: { organizationId } })
        : Promise.resolve([] as unknown[]),
    ]);

    const byKey = new Map<string, FeatureFlagRecord>();

    for (const flag of globals) {
      byKey.set((flag as any).key, mapFeatureFlag(flag));
    }

    for (const flag of scoped as any[]) {
      byKey.set(flag.key, mapFeatureFlag(flag));
    }

    return [...byKey.values()];
  }

  async createAbuseEvent(input: { organizationId?: string; userId?: string; type: string; severity: string }) {
    return mapAbuseEvent(await this.prisma.abuseEvent.create({ data: input }));
  }

  async listAbuseEvents(filter?: { organizationId?: string; type?: string; take?: number }) {
    /*
     * Bounded + filterable. The unfiltered version did a platform-wide,
     * unbounded full-table scan on the usage hot path (evaluateUsageAbuse runs
     * on every AI message / preview / workspace start). Callers that only care
     * about one org pass organizationId so the query is scoped; admin views pass
     * a take cap. A hard default cap protects against an ever-growing table.
     */
    const where =
      filter?.organizationId || filter?.type ? { organizationId: filter.organizationId, type: filter.type } : undefined;

    return (
      await this.prisma.abuseEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: filter?.take ?? 1000,
      })
    ).map(mapAbuseEvent);
  }

  async createIntegrationFeatureRequest(input: {
    userId: string;
    organizationId?: string;
    integrationName: string;
    useCaseDescription: string;
  }) {
    return mapIntegrationFeatureRequest(
      await this.prisma.integrationFeatureRequest.create({
        data: {
          userId: input.userId,
          organizationId: input.organizationId,
          integrationName: input.integrationName,
          useCaseDescription: input.useCaseDescription,
        },
      }),
    );
  }

  async listIntegrationFeatureRequests(filter: { userId: string; organizationId?: string; take?: number }) {
    /*
     * Scoped to the requesting user. When the user supplies an organization
     * context we also surface that org's requests (so org members see what
     * teammates have already asked for and avoid duplicate submissions); the
     * `userId` clause keeps the user's own requests visible regardless of org.
     */
    return (
      await this.prisma.integrationFeatureRequest.findMany({
        where: filter.organizationId
          ? { OR: [{ userId: filter.userId }, { organizationId: filter.organizationId }] }
          : { userId: filter.userId },
        orderBy: { createdAt: 'desc' },
        take: filter.take ?? 200,
      })
    ).map(mapIntegrationFeatureRequest);
  }

  async upsertAiMessageFeedback(input: {
    userId: string;
    messageId: string;
    vote: AiMessageFeedbackVote;
    chatId?: string;
  }) {
    return mapAiMessageFeedback(
      await this.prisma.aiMessageFeedback.upsert({
        where: { userId_messageId: { userId: input.userId, messageId: input.messageId } },
        create: {
          userId: input.userId,
          messageId: input.messageId,
          vote: input.vote,
          chatId: input.chatId,
        },
        // An undefined chatId is skipped by Prisma, keeping the stored one.
        update: { vote: input.vote, chatId: input.chatId },
      }),
    );
  }

  async deleteAiMessageFeedback(input: { userId: string; messageId: string }) {
    const result = await this.prisma.aiMessageFeedback.deleteMany({
      where: { userId: input.userId, messageId: input.messageId },
    });

    return result.count > 0;
  }

  async setSystemSetting(input: { key: string; value?: unknown }) {
    if (input.key.startsWith(backupPausePrefix)) {
      return mapSystemSetting(await this.prisma.$transaction((tx) => setBackupPause(tx, input.key, input.value)));
    }

    return mapSystemSetting(
      await this.prisma.systemSetting.upsert({
        where: { key: input.key },
        create: { key: input.key, value: (input.value ?? null) as any },
        update: { value: (input.value ?? null) as any },
      }),
    );
  }

  async mutateSystemSettingIds(key: string, change: { add?: string; remove?: string }): Promise<string[]> {
    return this.prisma.$transaction(async (tx) => {
      /*
       * Serialize concurrent mutations of this setting's id-array with a
       * transaction-scoped advisory lock (works even when the row doesn't exist
       * yet, unlike SELECT ... FOR UPDATE). Without it, two concurrent
       * suspend/unsuspend operations both read the old array and the later write
       * dropped the other's change (lost update).
       */
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `system-setting:${key}`);

      const existing = await tx.systemSetting.findUnique({ where: { key } });

      const current = Array.isArray(existing?.value)
        ? (existing!.value as unknown[]).filter((item): item is string => typeof item === 'string')
        : [];

      const set = new Set(current);

      if (change.add) {
        set.add(change.add);
      }

      if (change.remove) {
        set.delete(change.remove);
      }

      const next = [...set];
      await tx.systemSetting.upsert({
        where: { key },
        create: { key, value: next as any },
        update: { value: next as any },
      });

      return next;
    });
  }

  async getExplicitRunBudgetSummary(projectId: string) {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: `agent.explicit-run.v1:${projectId}` },
      select: { value: true },
    });
    return summarizeExplicitRunBudget(row ? row.value : undefined, projectId);
  }

  async getExplicitRunBudgetState(projectId: string): Promise<unknown> {
    return (
      await this.prisma.systemSetting.findUnique({
        where: { key: `agent.explicit-run.v1:${projectId}` },
        select: { value: true },
      })
    )?.value;
  }

  async extendExplicitRunBudget(
    input: ExplicitBudgetExtensionInput & {
      expectedOrganizationSlug: string;
      expectedLedgerSha256: string;
      ipAddress?: string;
    },
  ): Promise<ExplicitBudgetExtensionResult | { ok: false; code: 'EXPLICIT_RUN_EXTENSION_UNAVAILABLE' }> {
    const { expectedOrganizationSlug, expectedLedgerSha256, ipAddress, ...approval } = input;
    if (!matchesExplicitExtensionPolicy(input)) return { ok: false, code: 'EXPLICIT_RUN_EXTENSION_CONFLICT' };
    const key = `agent.explicit-run.v1:${input.projectId}`;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `system-setting:${key}`);
      // Rotation updates the active row, so it cannot change under this transaction's shared lock.
      await tx.$queryRaw`SELECT id FROM "AgentRoutingCard" WHERE active = true FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${input.projectId} FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "ProviderConfig" WHERE provider = 'OpenAI' FOR SHARE`;
      const project = await tx.project.findUnique({ where: { id: input.projectId } });
      if (!project) return { ok: false as const, code: 'EXPLICIT_RUN_EXTENSION_CONFLICT' as const };
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${project.organizationId} FOR SHARE`;
      const organization = await tx.organization.findUnique({ where: { id: project.organizationId } });
      if (organization?.slug !== expectedOrganizationSlug)
        return { ok: false as const, code: 'EXPLICIT_RUN_EXTENSION_CONFLICT' as const };
      await tx.$queryRaw`SELECT id FROM "Subscription" WHERE "organizationId" = ${project.organizationId} FOR SHARE`;
      const card = await tx.agentRoutingCard.findFirst({ where: { active: true }, orderBy: { version: 'desc' } });
      const subscription = await tx.subscription.findFirst({
        where: { organizationId: project.organizationId },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
      });
      const provider = await tx.providerConfig.findUnique({
        where: { provider: 'OpenAI' },
        select: { enabled: true, baseUrl: true },
      });
      const permit = extensionPermit({
        projectId: input.projectId,
        card: card ?? undefined,
        provider: provider ?? undefined,
        subscription: subscription ? { status: subscription.status, planKey: subscription.plan.key } : undefined,
        routingVersion: input.routingVersion,
      });
      if (!permit) return { ok: false as const, code: 'EXPLICIT_RUN_EXTENSION_UNAVAILABLE' as const };
      const row = await tx.systemSetting.findUnique({ where: { key } });
      const result = applyExplicitBudgetExtension(row?.value, stableExtensionApproval(row?.value, approval));
      if (result.ok && explicitBudgetSnapshotDigest(row?.value) !== expectedLedgerSha256)
        return { ok: false as const, code: 'EXPLICIT_RUN_EXTENSION_CONFLICT' as const };
      if (result.ok && !result.idempotent) {
        await tx.systemSetting.update({
          where: { key },
          data: { value: result.state as unknown as Prisma.InputJsonValue },
        });
        await tx.auditLog.create({
          data: {
            organizationId: project.organizationId,
            actorUserId: input.approvedBy,
            action: 'admin.project.explicit_budget.extend',
            resourceType: 'project',
            resourceId: input.projectId,
            ipAddress,
            metadata: {
              approvalId: input.approvalId,
              baselineReservedMicros: input.baselineReservedMicros,
              limitMicros: input.limitMicros,
              routingVersion: input.routingVersion,
              expectedLedgerSha256,
            },
          },
        });
      }
      return result;
    });
  }

  async hasExplicitRunBudget(projectId: string): Promise<boolean> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: `agent.explicit-run.v1:${projectId}` },
      select: { id: true },
    });

    // Even a malformed reservation is bounded: never infer unlimited execution.
    return row !== null;
  }

  async getExplicitRunProviderConfiguration() {
    return (
      (await this.prisma.providerConfig.findUnique({
        where: { provider: 'OpenAI' },
        select: { enabled: true, baseUrl: true },
      })) ?? undefined
    );
  }

  async getExplicitRunPermit(projectId: string, runId: string): Promise<ExplicitRunPermit | undefined> {
    const key = `agent.explicit-run.v1:${projectId}`;
    const row = await this.prisma.systemSetting.findUnique({ where: { key } });
    const value = row?.value as { permits?: ExplicitRunPermit[] } | undefined;

    return Array.isArray(value?.permits)
      ? value.permits.find(
          (permit) => permit.projectId === projectId && permit.runId === runId && permit.kind === 'bounded-explicit-v1',
        )
      : undefined;
  }

  async reserveExplicitRun(permit: ExplicitRunPermit): Promise<ExplicitRunReservation> {
    const key = `agent.explicit-run.v1:${permit.projectId}`;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `system-setting:${key}`);

      const existing = await tx.systemSetting.findUnique({ where: { key } });
      const extension = (existing?.value as { extension?: { approvalId?: string } } | undefined)?.extension;
      if (extension) {
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${permit.projectId} FOR SHARE`;
        const project = await tx.project.findUnique({ where: { id: permit.projectId } });
        if (!project) return { ok: false as const, code: 'EXPLICIT_RUN_BUDGET_INVALID' as const };
        await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${project.organizationId} FOR SHARE`;
        const org = await tx.organization.findUnique({ where: { id: project.organizationId } });
        await tx.$queryRaw`SELECT id FROM "AgentRoutingCard" WHERE active = true FOR SHARE`;
        const card = await tx.agentRoutingCard.findFirst({ where: { active: true }, orderBy: { version: 'desc' } });
        if (
          !matchesExplicitExtensionPolicy({
            projectId: permit.projectId,
            expectedOrganizationSlug: org?.slug ?? '',
            approvalId: extension.approvalId ?? '',
          }) ||
          card?.version !== permit.routingVersion
        )
          return { ok: false as const, code: 'EXPLICIT_RUN_BUDGET_INVALID' as const };
      }
      const result = reserveExplicitRunBudget(existing ? existing.value : undefined, permit);

      if (result.ok) {
        await tx.systemSetting.upsert({
          where: { key },
          create: { key, value: result.state as unknown as Prisma.InputJsonValue },
          update: { value: result.state as unknown as Prisma.InputJsonValue },
        });
      }

      return result;
    });
  }

  async listSystemSettings() {
    return (await this.prisma.systemSetting.findMany()).map(mapSystemSetting);
  }

  async getEnterpriseSettings(organizationId: string) {
    const where = { organizationId };
    const existing = await this.prisma.enterpriseOrganizationSettings.findUnique({ where });

    if (existing) {
      return mapEnterpriseSettings(existing);
    }

    /*
     * Concurrent first reads must not race through Prisma's empty-update upsert.
     * PostgreSQL resolves the insert conflict without overwriting existing policy.
     */
    await this.prisma.enterpriseOrganizationSettings.createMany({
      skipDuplicates: true,
      data: {
        organizationId,
        ipAllowlist: [],
        // MFA optional everywhere (Avi's decision): default an org to NOT forcing
        // admin MFA. Note this setting is not itself an enforcement gate — the
        // global ADMIN_MFA_REQUIRED env (adminMfaRequired()) is the real lever —
        // so this default is for consistency/UI, not behavior.
        requireMfaForAdmins: false,
        dataRetentionDays: 365,
        legalHoldEnabled: false,
      },
    });

    const settings = await this.prisma.enterpriseOrganizationSettings.findUniqueOrThrow({ where });

    return mapEnterpriseSettings(settings);
  }

  async updateEnterpriseSettings(
    input: Partial<Omit<EnterpriseSettingsRecord, 'updatedAt'>> & { organizationId: string },
  ) {
    return mapEnterpriseSettings(
      await this.prisma.enterpriseOrganizationSettings.upsert({
        where: { organizationId: input.organizationId },
        create: {
          organizationId: input.organizationId,
          ipAllowlist: input.ipAllowlist ?? [],
          sessionDurationMinutes: input.sessionDurationMinutes,
          requireMfaForAdmins: input.requireMfaForAdmins ?? false,
          dataRetentionDays: input.dataRetentionDays ?? 365,
          legalHoldEnabled: input.legalHoldEnabled ?? false,
          ssoEnforced: input.ssoEnforced ?? false,
          // undefined on the record means "not provided"; null/ISO both map to a concrete value.
          ssoEnforcedAt:
            input.ssoEnforcedAt === undefined ? undefined : input.ssoEnforcedAt ? new Date(input.ssoEnforcedAt) : null,
        },
        update: {
          ipAllowlist: input.ipAllowlist,
          sessionDurationMinutes: input.sessionDurationMinutes,
          requireMfaForAdmins: input.requireMfaForAdmins,
          dataRetentionDays: input.dataRetentionDays,
          legalHoldEnabled: input.legalHoldEnabled,
          ssoEnforced: input.ssoEnforced,
          // Passing `null` clears the clock (enforcement turned off); `undefined` leaves it untouched.
          ssoEnforcedAt:
            input.ssoEnforcedAt === undefined ? undefined : input.ssoEnforcedAt ? new Date(input.ssoEnforcedAt) : null,
        },
      }),
    );
  }

  async createDomainVerification(input: {
    organizationId: string;
    domain: string;
    verificationToken: string;
    redirectWww?: boolean;
    wildcardEnabled?: boolean;
  }) {
    const domain = input.domain.toLowerCase();
    const redirectWww = input.redirectWww ?? true;
    const wildcardEnabled = input.wildcardEnabled ?? false;

    return mapDomainVerification(
      await this.prisma.verifiedDomain.upsert({
        where: { organizationId_domain: { organizationId: input.organizationId, domain } },
        create: {
          organizationId: input.organizationId,
          domain,
          verificationToken: input.verificationToken,
          redirectWww,
          wildcardEnabled,
          sslStatus: 'pending_dns',
        },
        update: {
          verificationToken: input.verificationToken,
          verifiedAt: null,
          redirectWww,
          wildcardEnabled,
          sslStatus: 'pending_dns',
        },
      }),
    );
  }

  async verifyDomain(input: { organizationId: string; domain: string }) {
    const domain = input.domain.toLowerCase();

    const record = await this.prisma.verifiedDomain.findUnique({
      where: { organizationId_domain: { organizationId: input.organizationId, domain } },
    });

    if (!record) {
      return undefined;
    }

    /*
     * The DNS challenge mirrors what the UI instructs the operator to publish:
     * a TXT record at `_vibecore.<domain>` whose value is
     * `vibecore-domain-verification=<verificationToken>`. We only mark the
     * domain verified when that exact record is observed in DNS — never
     * unconditionally.
     */
    const host = `_vibecore.${domain}`;
    const expected = `vibecore-domain-verification=${record.verificationToken}`;

    let txtRecords: string[][];

    try {
      txtRecords = await this.resolveTxt(host);
    } catch (error: any) {
      const code = error?.code as string | undefined;

      const message =
        code === 'ENOTFOUND' || code === 'ENODATA'
          ? appPublicEnglish('DOMAIN_TXT_RECORD_MISSING', { host, expected })
          : appPublicEnglish('DOMAIN_DNS_LOOKUP_FAILED', {
              host,
              detail: code ?? 'DNS_LOOKUP_FAILED',
            });

      /*
       * A missing TXT record (ENOTFOUND/ENODATA) or a transient resolver error
       * is not a terminal failure — the operator is told to retry once DNS
       * propagates. Marking the domain `failed` here stuck the UI on a dead-end
       * state for a record that was simply not published yet. Keep it
       * `pending_dns` so the verification flow remains resumable; only a real
       * value mismatch (below) is a genuine failure.
       */
      await this.prisma.verifiedDomain.update({ where: { id: record.id }, data: { sslStatus: 'pending_dns' } });

      throw Object.assign(new Error(message), { statusCode: 422, code: 'DOMAIN_VERIFICATION_FAILED' });
    }

    // resolveTxt returns one string[] per record (split into 255-char chunks); rejoin before comparing.
    const matched = txtRecords.some((chunks) => chunks.join('').trim() === expected);

    if (!matched) {
      /*
       * Re-verifying a previously-verified domain whose TXT record has since
       * changed/disappeared must also clear verifiedAt — otherwise the row is
       * left in a contradictory `verifiedAt: <date>, sslStatus: 'failed'` state
       * and any consumer keying off verifiedAt still treats it as verified.
       */
      await this.prisma.verifiedDomain.update({
        where: { id: record.id },
        data: { sslStatus: 'failed', verifiedAt: null },
      });

      throw Object.assign(
        new Error(appPublicEnglish('DOMAIN_TXT_VALUE_MISMATCH', { host, count: txtRecords.length, expected })),
        { statusCode: 422, code: 'DOMAIN_VERIFICATION_FAILED' },
      );
    }

    return mapDomainVerification(
      await this.prisma.verifiedDomain.update({
        where: { id: record.id },
        data: { verifiedAt: new Date(), sslStatus: 'dns_verified' },
      }),
    );
  }

  async updateDomainVerificationConfig(input: {
    organizationId: string;
    domain: string;
    redirectWww?: boolean;
    wildcardEnabled?: boolean;
  }) {
    const record = await this.prisma.verifiedDomain.findUnique({
      where: { organizationId_domain: { organizationId: input.organizationId, domain: input.domain.toLowerCase() } },
    });

    if (!record) {
      return undefined;
    }

    return mapDomainVerification(
      await this.prisma.verifiedDomain.update({
        where: { id: record.id },
        data: {
          ...(typeof input.redirectWww === 'boolean' ? { redirectWww: input.redirectWww } : {}),
          ...(typeof input.wildcardEnabled === 'boolean' ? { wildcardEnabled: input.wildcardEnabled } : {}),
        },
      }),
    );
  }

  async listDomainVerifications(organizationId: string) {
    return (await this.prisma.verifiedDomain.findMany({ where: { organizationId } })).map(mapDomainVerification);
  }

  async upsertSsoConfig(input: {
    organizationId: string;
    type: 'oidc' | 'saml';
    enabled: boolean;
    encryptedConfig: string;
  }) {
    return mapSsoConfig(
      await this.prisma.ssoConfiguration.upsert({
        where: { organizationId_type: { organizationId: input.organizationId, type: input.type } },
        create: input,
        update: { enabled: input.enabled, encryptedConfig: input.encryptedConfig },
      }),
    );
  }

  async getSsoConfig(organizationId: string, type: 'oidc' | 'saml') {
    const config = await this.prisma.ssoConfiguration.findUnique({
      where: { organizationId_type: { organizationId, type } },
    });
    return config ? mapSsoConfig(config) : undefined;
  }

  async createScimToken(input: { organizationId: string; name: string; token: string }) {
    return mapScimToken(
      await this.prisma.scimToken.create({
        data: { organizationId: input.organizationId, name: input.name, tokenHash: hashToken(input.token) },
      }),
    );
  }

  async findScimToken(token: string) {
    const tokenHash = hashToken(token);

    /*
     * F16 — dual-valid: authenticate the CURRENT hash OR a PREVIOUS hash that is
     * still inside its 24h rotation window (rotatedAt within the last 24h). Outside
     * that window the previous hash no longer matches, so an old bearer stops working.
     */
    const rotationWindowStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const record = await this.prisma.scimToken.findFirst({
      where: {
        OR: [{ tokenHash }, { previousTokenHash: tokenHash, rotatedAt: { gte: rotationWindowStart } }],
      },
    });

    if (!record) {
      return undefined;
    }

    /*
     * A SCIM token can be revoked (deleted) concurrently with a request that is
     * authenticating against it; the lastUsedAt bump would then throw P2025 and
     * surface as a 500 on the auth path instead of the caller's intended 401.
     * Mirror the row-may-be-gone convention used elsewhere in this store and
     * return undefined (treated as "invalid token") rather than crashing.
     */
    try {
      return mapScimToken(
        await this.prisma.scimToken.update({ where: { id: record.id }, data: { lastUsedAt: new Date() } }),
      );
    } catch {
      return undefined;
    }
  }

  async listScimTokens(organizationId: string) {
    const records = await this.prisma.scimToken.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
    });
    return records.map(mapScimToken);
  }

  async revokeScimToken(tokenId: string) {
    try {
      const deleted = await this.prisma.scimToken.delete({ where: { id: tokenId } });
      return mapScimToken(deleted);
    } catch {
      return undefined;
    }
  }

  /*
   * F16 — 24h dual-valid rotation: mint a new bearer IN PLACE (same row/id), moving
   * the old hash to previousTokenHash and stamping rotatedAt. The previous token keeps
   * authenticating for 24h (see findScimToken) so an IdP can roll over with no
   * downtime. Returns undefined if the token id no longer exists.
   */
  async rotateScimToken(tokenId: string, newToken: string) {
    try {
      const existing = await this.prisma.scimToken.findUnique({ where: { id: tokenId } });

      if (!existing) {
        return undefined;
      }

      return mapScimToken(
        await this.prisma.scimToken.update({
          where: { id: tokenId },
          data: {
            previousTokenHash: existing.tokenHash,
            tokenHash: hashToken(newToken),
            rotatedAt: new Date(),
          },
        }),
      );
    } catch {
      return undefined;
    }
  }

  async createCustomRole(input: { organizationId: string; key: string; name: string; permissions: PermissionKey[] }) {
    return mapCustomRole(
      await this.prisma.customRole.upsert({
        where: { organizationId_key: { organizationId: input.organizationId, key: input.key } },
        create: input,
        update: { name: input.name, permissions: input.permissions },
      }),
    );
  }

  async listCustomRoles(organizationId: string) {
    return (await this.prisma.customRole.findMany({ where: { organizationId } })).map(mapCustomRole);
  }

  async createSiemWebhook(input: {
    organizationId: string;
    url: string;
    secret: string;
    secretCiphertext: string;
    enabled: boolean;
  }) {
    return mapSiemWebhook(
      await this.prisma.siemWebhook.create({
        data: {
          organizationId: input.organizationId,
          url: input.url,
          secretHash: hashToken(input.secret),
          secretCiphertext: input.secretCiphertext,
          enabled: input.enabled,
        },
      }),
    );
  }

  async listSiemWebhooks(organizationId: string) {
    return (await this.prisma.siemWebhook.findMany({ where: { organizationId } })).map(mapSiemWebhook);
  }

  async deleteSiemWebhook(organizationId: string, webhookId: string) {
    /*
     * Scope the delete by BOTH id and organizationId so an admin of one org can
     * never remove another tenant's webhook by guessing an id. deleteMany
     * returns a count (0 when no row matched the org-scoped filter) rather than
     * throwing, so we look the record up first to return it (and 404 upstream).
     */
    const existing = await this.prisma.siemWebhook.findFirst({ where: { id: webhookId, organizationId } });

    if (!existing) {
      return null;
    }

    await this.prisma.siemWebhook.deleteMany({ where: { id: webhookId, organizationId } });

    return mapSiemWebhook(existing);
  }

  async createApiKey(input: {
    userId?: string;
    organizationId?: string;
    name: string;
    keyHash: string;
    keyPrefix: string;
    scopes: ApiKeyScope[];
    expiresAt?: Date;
  }) {
    return mapApiKey(
      await this.prisma.apiKey.create({
        data: {
          userId: input.userId,
          organizationId: input.organizationId,
          name: input.name,
          keyHash: input.keyHash,
          keyPrefix: input.keyPrefix,
          scopes: input.scopes,
          expiresAt: input.expiresAt,
        },
      }),
    );
  }

  async listApiKeys(scope: { userId?: string; organizationId?: string }) {
    const where = scope.organizationId ? { organizationId: scope.organizationId } : { userId: scope.userId };

    return (await this.prisma.apiKey.findMany({ where, orderBy: { createdAt: 'desc' } })).map(mapApiKey);
  }

  async findApiKeyByHash(keyHash: string) {
    const key = await this.prisma.apiKey.findUnique({ where: { keyHash } });

    return key ? mapApiKey(key) : undefined;
  }

  async touchApiKey(id: string) {
    await this.prisma.apiKey.update({ where: { id }, data: { lastUsedAt: new Date() } });
  }

  async deleteApiKey(input: { id: string; userId?: string; organizationId?: string }) {
    const result = await this.prisma.apiKey.deleteMany({
      where: {
        id: input.id,
        ...(input.organizationId ? { organizationId: input.organizationId } : { userId: input.userId }),
      },
    });

    return result.count > 0;
  }

  async createOrganizationInvite(input: {
    organizationId: string;
    email: string;
    roleKey: string;
    token: string;
    expiresAt: Date;
  }) {
    const role = await this.ensureRole(input.roleKey);

    const invite = await this.prisma.organizationInvite.create({
      data: {
        organizationId: input.organizationId,
        email: input.email.toLowerCase(),
        roleId: role.id,
        tokenHash: hashToken(input.token),
        expiresAt: input.expiresAt,
      },
      include: { role: true },
    });

    return mapOrganizationInvite(invite);
  }

  async findOrganizationInviteByToken(token: string) {
    const tokenHash = hashToken(token);
    const invite = await this.prisma.organizationInvite.findUnique({ where: { tokenHash }, include: { role: true } });

    if (!invite || invite.acceptedAt || invite.expiresAt.getTime() < Date.now()) {
      return undefined;
    }

    return mapOrganizationInvite(invite);
  }

  async consumeOrganizationInvite(token: string, userId: string) {
    const tokenHash = hashToken(token);
    const invite = await this.prisma.organizationInvite.findUnique({ where: { tokenHash }, include: { role: true } });

    if (!invite) {
      return undefined;
    }

    const consumedAt = new Date();

    const consumed = await this.prisma.organizationInvite.updateMany({
      where: { id: invite.id, acceptedAt: null, expiresAt: { gt: consumedAt } },
      data: { acceptedAt: consumedAt },
    });

    if (consumed.count === 0) {
      return undefined;
    }

    /*
     * Only provision the role for users who are NOT already members. addMember
     * upserts the role, so for an existing member accepting an invite it would
     * blindly overwrite their current role — an invite at a lower role (or a
     * leaked invite) could silently downgrade an owner (lockout) or, with a
     * higher-role invite, escalate without admin action. Existing members'
     * roles stay org-controlled; the invite is just marked consumed.
     */
    const existingMembership = await this.getMembership(userId, invite.organizationId);

    const membership =
      existingMembership ??
      (await this.addMember({ organizationId: invite.organizationId, userId, roleKey: invite.role.key }));

    return { invitation: mapOrganizationInvite({ ...invite, acceptedAt: consumedAt }), roleKey: membership.roleKey };
  }

  async listOrganizationInvites(organizationId: string) {
    return (await this.prisma.organizationInvite.findMany({ where: { organizationId }, include: { role: true } })).map(
      mapOrganizationInvite,
    );
  }

  async resendOrganizationInvite(inviteId: string, token: string, expiresAt: Date) {
    const invite = await this.prisma.organizationInvite.findUnique({ where: { id: inviteId } });

    if (!invite || invite.acceptedAt) {
      return undefined;
    }

    return mapOrganizationInvite(
      await this.prisma.organizationInvite.update({
        where: { id: inviteId },
        data: { tokenHash: hashToken(token), expiresAt },
        include: { role: true },
      }),
    );
  }

  async expireOrganizationInvite(inviteId: string) {
    const invite = await this.prisma.organizationInvite.findUnique({
      where: { id: inviteId },
      include: { role: true },
    });

    if (!invite) {
      return undefined;
    }

    return mapOrganizationInvite(
      await this.prisma.organizationInvite.update({
        where: { id: inviteId },
        data: { expiresAt: new Date() },
        include: { role: true },
      }),
    );
  }

  async upsertOAuthConnection(input: {
    userId: string;
    provider: string;
    externalId: string;
    accessToken: string;
    refreshToken?: string;
  }) {
    if (input.provider === 'github' || input.provider === 'google') {
      const identity = { provider: input.provider, externalId: input.externalId };
      const owner = { ...identity, userId: input.userId };

      const tokens = {
        accessHash: hashToken(input.accessToken),
        refreshHash: input.refreshToken ? hashToken(input.refreshToken) : undefined,
      };

      return this.prisma.$transaction(async (tx) => {
        await tx.oAuthConnection.createMany({ data: [{ ...owner, ...tokens }], skipDuplicates: true });

        const updated = await tx.oAuthConnection.updateMany({ where: owner, data: tokens });

        if (!updated.count) {
          throw Object.assign(new Error(appPublicEnglish('OAUTH_ACCOUNT_ALREADY_LINKED', { value1: input.provider })), {
            statusCode: 409,
            code: 'OAUTH_ALREADY_LINKED',
          });
        }

        return mapOAuthConnection(
          await tx.oAuthConnection.findUniqueOrThrow({ where: { provider_externalId: identity } }),
        );
      });
    }

    return mapOAuthConnection(
      await this.prisma.oAuthConnection.upsert({
        where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
        create: {
          userId: input.userId,
          provider: input.provider,
          externalId: input.externalId,
          accessHash: hashToken(input.accessToken),
          refreshHash: input.refreshToken ? hashToken(input.refreshToken) : undefined,
        },
        update: {
          userId: input.userId,
          accessHash: hashToken(input.accessToken),
          refreshHash: input.refreshToken ? hashToken(input.refreshToken) : undefined,
        },
      }),
    );
  }

  async listOAuthConnections(userId: string) {
    return (
      await this.prisma.oAuthConnection.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
      })
    ).map(mapOAuthConnection);
  }

  async findOAuthConnectionByExternalId(provider: string, externalId: string) {
    const row = await this.prisma.oAuthConnection.findUnique({
      where: { provider_externalId: { provider, externalId } },
    });

    return row ? mapOAuthConnection(row) : null;
  }

  async hasPasswordSignInEvidence(userId: string) {
    return Boolean(
      await this.prisma.auditLog.findFirst({
        where: { resourceType: 'user', resourceId: userId, action: { in: passwordEvidenceActions } },
        select: { id: true },
      }),
    );
  }

  async deleteOAuthConnection(userId: string, provider: string) {
    const result = await this.prisma.oAuthConnection.deleteMany({ where: { userId, provider } });

    return result.count > 0;
  }

  async upsertUserConnection(input: {
    userId: string;
    provider: string;
    externalAccountId: string;
    externalAccountLabel: string;
    accessTokenEncrypted: string;
    refreshTokenEncrypted?: string;
    apiKeyFieldsEncrypted?: Record<string, string>;
    scopes: string[];
    tokenExpiresAt?: Date;
    forAgentUse?: boolean;
    oauthAppSource?: 'e_code_default' | 'org_override';
    oauthAppOverrideId?: string;
    createdByUserId: string;
  }) {
    return mapUserConnection(
      await this.prisma.userConnection.upsert({
        where: {
          userId_provider_externalAccountId: {
            userId: input.userId,
            provider: input.provider,
            externalAccountId: input.externalAccountId,
          },
        },
        create: {
          userId: input.userId,
          provider: input.provider,
          externalAccountId: input.externalAccountId,
          externalAccountLabel: input.externalAccountLabel,
          accessTokenEncrypted: input.accessTokenEncrypted,
          refreshTokenEncrypted: input.refreshTokenEncrypted,
          apiKeyFieldsEncrypted: input.apiKeyFieldsEncrypted as never,
          scopes: input.scopes,
          tokenExpiresAt: input.tokenExpiresAt,
          forAgentUse: input.forAgentUse ?? true,
          oauthAppSource: input.oauthAppSource ?? 'e_code_default',
          oauthAppOverrideId: input.oauthAppOverrideId,
          createdByUserId: input.createdByUserId,
          status: 'active',
        },
        update: {
          externalAccountLabel: input.externalAccountLabel,
          accessTokenEncrypted: input.accessTokenEncrypted,
          refreshTokenEncrypted: input.refreshTokenEncrypted,
          apiKeyFieldsEncrypted: input.apiKeyFieldsEncrypted as never,
          scopes: input.scopes,
          tokenExpiresAt: input.tokenExpiresAt,
          forAgentUse: input.forAgentUse,
          oauthAppSource: input.oauthAppSource,
          oauthAppOverrideId: input.oauthAppOverrideId,
          status: 'active',
          revokedAt: null,
        },
      }),
    );
  }

  async getUserConnectionById(id: string) {
    const row = await this.prisma.userConnection.findUnique({ where: { id } });

    return row ? mapUserConnection(row) : undefined;
  }

  async listUserConnectionsByUser(userId: string, opts?: { provider?: string }) {
    const rows = await this.prisma.userConnection.findMany({
      where: {
        userId,
        provider: opts?.provider,
      },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map(mapUserConnection);
  }

  async markUserConnectionStatus(input: {
    id: string;
    status: UserConnectionStatus;
    revokedAt?: Date;
    clearTokens?: boolean;
  }) {
    try {
      const updated = await this.prisma.userConnection.update({
        where: { id: input.id },
        data: {
          status: input.status,
          revokedAt: input.revokedAt,

          /*
           * On revoke, destroy the stored credentials — leaving the encrypted
           * access/refresh tokens in the DB after the user revokes is needless
           * retention of a live secret (the connector-proxy keys off status, but
           * the row still holds usable tokens until purged).
           */
          ...(input.clearTokens ? { accessTokenEncrypted: null, refreshTokenEncrypted: null } : {}),
        },
      });

      return mapUserConnection(updated);
    } catch {
      return undefined;
    }
  }

  async linkProjectToUserConnection(input: { projectId: string; userConnectionId: string; linkedByUserId: string }) {
    const link = await this.prisma.projectConnectionLink.upsert({
      where: {
        projectId_userConnectionId: {
          projectId: input.projectId,
          userConnectionId: input.userConnectionId,
        },
      },
      create: {
        projectId: input.projectId,
        userConnectionId: input.userConnectionId,
        linkedByUserId: input.linkedByUserId,
      },
      update: { unlinkedAt: null },
    });

    return mapProjectConnectionLink(link);
  }

  async unlinkProjectFromUserConnection(input: { projectId: string; userConnectionId: string }) {
    const link = await this.prisma.projectConnectionLink.findUnique({
      where: {
        projectId_userConnectionId: {
          projectId: input.projectId,
          userConnectionId: input.userConnectionId,
        },
      },
    });

    if (!link) {
      return undefined;
    }

    const updated = await this.prisma.projectConnectionLink.update({
      where: { id: link.id },
      data: { unlinkedAt: new Date() },
    });

    return mapProjectConnectionLink(updated);
  }

  async listProjectConnectionLinks(projectId: string, opts?: { includeUnlinked?: boolean }) {
    const rows = await this.prisma.projectConnectionLink.findMany({
      where: {
        projectId,
        unlinkedAt: opts?.includeUnlinked ? undefined : null,
      },
      orderBy: { linkedAt: 'desc' },
    });

    return rows.map(mapProjectConnectionLink);
  }

  async createNotification(input: {
    userId: string;
    category?: string;
    title: string;
    body?: string;
    messageKey?: string;
    messageParams?: Record<string, unknown>;
    linkUrl?: string;
    metadata?: Record<string, unknown>;
  }) {
    const row = await this.prisma.notification.create({
      data: {
        userId: input.userId,
        category: input.category ?? 'system',
        title: input.title,
        body: input.body,
        messageKey: input.messageKey,
        messageParams: (input.messageParams ?? undefined) as Prisma.InputJsonValue | undefined,
        linkUrl: input.linkUrl,
        metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });

    return mapNotification(row);
  }

  async listNotificationsByUser(input: { userId: string; limit?: number }) {
    const rows = await this.prisma.notification.findMany({
      where: { userId: input.userId },
      // Unread first, then newest — a compact, actionable feed.
      orderBy: [{ readAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }],
      take: Math.min(Math.max(input.limit ?? 50, 1), 200),
    });

    return rows.map(mapNotification);
  }

  async countUnreadNotificationsByUser(userId: string) {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  async getNotificationById(id: string) {
    const row = await this.prisma.notification.findUnique({ where: { id } });

    return row ? mapNotification(row) : undefined;
  }

  async markNotificationRead(input: { id: string; readAt?: Date }) {
    try {
      const updated = await this.prisma.notification.update({
        where: { id: input.id },
        data: { readAt: input.readAt ?? new Date() },
      });

      return mapNotification(updated);
    } catch {
      return undefined;
    }
  }

  async markAllNotificationsRead(input: { userId: string; readAt?: Date }) {
    const result = await this.prisma.notification.updateMany({
      where: { userId: input.userId, readAt: null },
      data: { readAt: input.readAt ?? new Date() },
    });

    return result.count;
  }

  async listUnresolvedReconnectionAlertsByUser(userId: string) {
    const rows = await this.prisma.reconnectionAlert.findMany({
      where: {
        resolvedAt: null,
        userConnection: { userId },
      },
      include: { userConnection: true },
      orderBy: { detectedAt: 'desc' },
    });

    return rows.map(mapReconnectionAlert);
  }

  async getReconnectionAlertById(id: string) {
    const row = await this.prisma.reconnectionAlert.findUnique({
      where: { id },
      include: { userConnection: true },
    });

    return row ? mapReconnectionAlert(row) : undefined;
  }

  async resolveReconnectionAlert(input: { id: string; resolvedAt?: Date }) {
    try {
      const updated = await this.prisma.reconnectionAlert.update({
        where: { id: input.id },
        data: { resolvedAt: input.resolvedAt ?? new Date() },
        include: { userConnection: true },
      });

      return mapReconnectionAlert(updated);
    } catch {
      return undefined;
    }
  }

  async createAiConversation(input: { projectId?: string; userId: string; title?: string }) {
    return mapAiConversation(await this.prisma.aiConversation.create({ data: input }));
  }

  async getAiConversation(id: string) {
    const conversation = await this.prisma.aiConversation.findUnique({ where: { id } });
    return conversation ? mapAiConversation(conversation) : undefined;
  }

  async listAiConversations(input: { projectId: string; userId: string; limit?: number }) {
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);

    return (
      await this.prisma.aiConversation.findMany({
        where: {
          projectId: input.projectId,
          userId: input.userId,
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      })
    ).map(mapAiConversation);
  }

  async createAiMessage(input: {
    id?: string;
    conversationId: string;
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
  }) {
    /*
     * Instant STRICTEMENT croissant d'un message au suivant : voir
     * horodatage-message.ts. Sans lui, question et réponse d'un même tour (ou
     * une transcription synchronisée en rafale) partagent la milliseconde et
     * reviennent dans un ordre indéfini au rechargement.
     */
    const createdAt = horodatageMessageMonotone();

    if (input.id) {
      return mapAiMessage(
        await this.prisma.aiMessage.upsert({
          where: { id: input.id },
          create: { ...input, createdAt },
          update: {
            role: input.role,
            content: input.content,
          },
        }),
      );
    }

    return mapAiMessage(await this.prisma.aiMessage.create({ data: { ...input, createdAt } }));
  }

  async syncAiTranscriptMessage(input: {
    id: string;
    conversationId: string;
    role: AiMessageRecord['role'];
    content: string;
    terminalReceipt?: TranscriptTerminal;
  }): Promise<{ message: AiMessageRecord; stale: boolean }> {
    if (input.terminalReceipt) bindTranscriptTerminal(input.content, input.terminalReceipt, input.id);
    // At COMMIT adapter-pg may expose SQLSTATE 40001 directly instead of Prisma P2034.
    // Retry only this aborted transaction, and only against the exact original message.
    let snapshot: unknown;
    const write = () =>
      this.prisma.$transaction(
        async (tx) => {
          const current = await tx.aiMessage.findUnique({ where: { id: input.id } });

          if (snapshot === undefined) snapshot = current;
          else if (!isDeepStrictEqual(current, snapshot)) return null;

          if (current && current.conversationId !== input.conversationId) {
            throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
          }

          if (current && !decisionEcritureMessage(current.content, input.content).ecrire) {
            return { message: mapAiMessage(current), stale: true };
          }

          const decision =
            current && input.terminalReceipt
              ? terminalSnapshotDecision(current, { content: input.content, terminalReceipt: input.terminalReceipt })
              : 'write';
          if (decision === 'conflict')
            throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
          if (decision === 'confirmed' && current) return { message: mapAiMessage(current), stale: false };
          const retained = current && readTranscriptTerminal(input.content, current.terminalReceipt, input.id);
          const receipt = input.role === 'assistant' ? (input.terminalReceipt ?? retained) : undefined;
          const terminalReceipt = receipt ? bindTranscriptTerminal(input.content, receipt, input.id) : undefined;

          const data = {
            role: input.role,
            content: decision === 'receipt-only' && current ? current.content : input.content,
            terminalReceipt: terminalReceipt ? (terminalReceipt as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          };
          const row = current
            ? await tx.aiMessage.update({ where: { id: input.id }, data })
            : await tx.aiMessage.create({
                data: {
                  ...data,
                  id: input.id,
                  conversationId: input.conversationId,
                  createdAt: horodatageMessageMonotone(),
                },
              });

          return { message: mapAiMessage(row), stale: false };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

    for (let attempt = 0; ; attempt++) {
      try {
        const result = await write();
        if (result) return result;
        break;
      } catch (error) {
        if (isPrismaKnownRequestError(error) && error.code === 'P2002') break;

        const cause = error instanceof Error ? error.cause : undefined;
        const aborted =
          (isPrismaKnownRequestError(error) && error.code === 'P2034') ||
          (error instanceof Error &&
            error.name === 'DriverAdapterError' &&
            cause !== null &&
            typeof cause === 'object' &&
            'kind' in cause &&
            cause.kind === 'TransactionWriteConflict' &&
            'originalCode' in cause &&
            cause.originalCode === '40001');

        if (!aborted) throw error;
        if (attempt >= 3) break;
        await delay((5 + Math.random() * 10) * 2 ** attempt);
      }
    }

    if (input.terminalReceipt && input.role === 'assistant')
      return this.reconcileTerminalSnapshot({ ...input, terminalReceipt: input.terminalReceipt });
    throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
  }

  private async reconcileTerminalSnapshot(input: {
    id: string;
    conversationId: string;
    content: string;
    terminalReceipt: TranscriptTerminal;
  }): Promise<{ message: AiMessageRecord; stale: boolean }> {
    const bound = bindTranscriptTerminal(input.content, input.terminalReceipt, input.id);
    // One bounded reconciliation, not a replay of the losing snapshot. Lock only this existing row.
    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{ id: string }>
        >`SELECT id FROM "AiMessage" WHERE id = ${input.id} AND "conversationId" = ${input.conversationId} FOR UPDATE`;
        if (!locked.length)
          throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
        const current = await tx.aiMessage.findUniqueOrThrow({ where: { id: input.id } });
        const decision = terminalSnapshotDecision(current, input);
        if (decision === 'conflict')
          throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
        if (decision === 'confirmed' || decision === 'stale')
          return { message: mapAiMessage(current), stale: decision === 'stale' };
        const row = await tx.aiMessage.update({
          where: { id: input.id },
          data: {
            ...(decision === 'write' ? { content: input.content } : {}),
            terminalReceipt: bound as unknown as Prisma.InputJsonValue,
          },
        });
        return { message: mapAiMessage(row), stale: false };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 2000, timeout: 5000 },
    );
  }

  async listAiMessages(conversationId: string) {
    /*
     * Cap the number of messages loaded so a long-lived conversation can't pull
     * its entire (content-heavy) history into memory on every request. We take the
     * most recent N rows, then restore chronological (ascending) order for callers.
     */
    const MAX_AI_MESSAGES = 500;

    const rows = await this.prisma.aiMessage.findMany({
      where: { conversationId },

      /*
       * `id` départage deux instants égaux : l'ordre reste alors DÉTERMINISTE
       * d'une lecture à l'autre, quel que soit le plan choisi par Postgres.
       */
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_AI_MESSAGES,
    });

    return rows.reverse().map(mapAiMessage);
  }

  async listAiMessageIds(conversationId: string) {
    const rows = await this.prisma.aiMessage.findMany({
      where: { conversationId },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  async createAiToolCall(input: { messageId: string; name: string; input?: unknown; output?: unknown }) {
    return mapAiToolCall(
      await this.prisma.aiToolCall.create({
        data: {
          messageId: input.messageId,
          name: input.name,
          input: (input.input ?? null) as any,
          output: (input.output ?? null) as any,
        },
      }),
    );
  }

  async listAiToolCallsByMessageIds(messageIds: string[]) {
    if (messageIds.length === 0) {
      return [];
    }

    return (
      await this.prisma.aiToolCall.findMany({
        where: { messageId: { in: messageIds } },
        orderBy: { createdAt: 'asc' },
      })
    ).map(mapAiToolCall);
  }

  async createAiTokenUsage(input: {
    messageId: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostCents: number;
  }) {
    return mapAiTokenUsage(await this.prisma.aiTokenUsage.create({ data: input }));
  }

  async createProviderRequestMetric(input: {
    provider: string;
    model?: string | null;
    latencyMs: number;
    errored: boolean;
    statusCode?: number | null;
    source?: string | null;
  }) {
    await this.prisma.providerRequestMetric.create({
      data: {
        provider: input.provider,
        model: input.model ?? null,
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        errored: input.errored,
        statusCode: input.statusCode ?? null,
        source: input.source ?? null,
      },
    });
  }

  async listProviderRequestMetricsSince(since: Date, limit = 50_000) {
    const rows = await this.prisma.providerRequestMetric.findMany({
      where: { createdAt: { gte: since } },
      select: { provider: true, latencyMs: true, errored: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return rows;
  }

  async recordAiCost(input: {
    organizationId: string;
    projectId?: string;
    conversationId?: string;
    messageId?: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    costCents: number;
    reason: string;

    /*
     * AUDX-017 — provenance of the token counts. 'trusted' = reported
     * server-to-server; 'declared' = reported under a user session and therefore
     * forgeable. Defaults to 'declared': the untrusted value is the safe default
     * for a caller that has not said which it is.
     */
    source?: 'trusted' | 'declared';
  }) {
    return mapAiCostLedger(
      await this.prisma.aiCostLedger.create({ data: { ...input, source: input.source ?? 'declared' } }),
    );
  }

  async listAiCosts(organizationId: string, range?: { from?: string; to?: string }) {
    /*
     * Push the date filter into the query for range-scoped callers (the billing
     * summary dashboard) instead of loading the org's entire — fastest-growing —
     * cost ledger into memory and filtering in JS. Callers that need everything
     * (data export) simply omit the range.
     */
    const where: any = { organizationId };

    if (range?.from || range?.to) {
      where.createdAt = {
        ...(range.from ? { gte: new Date(range.from) } : {}),
        ...(range.to ? { lte: new Date(range.to) } : {}),
      };
    }

    return (await this.prisma.aiCostLedger.findMany({ where, orderBy: { createdAt: 'desc' } })).map(mapAiCostLedger);
  }

  // --- Replit-parity: credit wallet ------------------------------------------

  async getSpendableCreditBalance(organizationId: string) {
    const wallet = await this.prisma.creditWallet.findUnique({
      where: { organizationId },
      select: { balanceCents: true, heldCents: true },
    });
    return wallet ? Math.max(0, wallet.balanceCents - wallet.heldCents) : 0;
  }

  async getCreditWallet(organizationId: string) {
    const wallet = await this.prisma.creditWallet.findUnique({ where: { organizationId } });
    return wallet ? mapCreditWallet(wallet) : undefined;
  }

  async ensureCreditWallet(organizationId: string) {
    return mapCreditWallet(
      await this.prisma.creditWallet.upsert({
        where: { organizationId },
        update: {},
        create: { organizationId },
      }),
    );
  }

  /*
   * AUDX-018 — take a credit hold ATOMICALLY.
   *
   * The check ("is there enough left?") and the hold ("take it") MUST be one
   * statement. Reading the balance and then inserting a reservation is a TOCTOU
   * race: N concurrent calls all read the same balance, all decide yes, and the
   * wallet goes past its limit — exactly the overspend this exists to stop.
   *
   * Prisma's updateMany cannot express a column-to-column comparison
   * (`balanceCents - heldCents >= $amount`), so this is parameterised SQL. The
   * affected-row count IS the answer: 1 = held, 0 = refused. No read precedes it.
   */
  async reserveCredits(input: {
    organizationId: string;
    projectId?: string;
    conversationId?: string;
    amountCents: number;
    expiresAtMs: number;
  }): Promise<{ id: string; amountCents: number } | undefined> {
    const amount = Math.max(0, Math.ceil(input.amountCents));

    if (amount <= 0) {
      return undefined;
    }

    await this.ensureCreditWallet(input.organizationId);

    // Commit the hold and its reclaimable reservation together.
    return this.prisma.$transaction(async (tx) => {
      const held = await tx.$executeRaw`
        UPDATE "CreditWallet"
           SET "heldCents" = "heldCents" + ${amount}, "updatedAt" = NOW()
         WHERE "organizationId" = ${input.organizationId}
           AND "balanceCents" - "heldCents" >= ${amount}
      `;

      if (held !== 1) {
        return undefined;
      }

      const reservation = await tx.creditReservation.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          conversationId: input.conversationId,
          amountCents: amount,
          expiresAt: new Date(input.expiresAtMs),
        },
      });

      return { id: reservation.id, amountCents: reservation.amountCents };
    });
  }

  /*
   * Release a hold. Conditional on status = 'HELD' so a double release (settle
   * racing the expiry sweep) cannot give the credits back twice — the second
   * call matches no row and is a no-op.
   */
  async releaseCreditReservation(input: { id: string; status?: 'RELEASED' | 'EXPIRED' }): Promise<boolean> {
    // A terminal status and the wallet release must survive or roll back together.
    return this.prisma.$transaction(async (tx) => {
      const reservation = await tx.creditReservation.findUnique({ where: { id: input.id } });

      if (!reservation || reservation.status !== 'HELD') {
        return false;
      }

      const claimed = await tx.creditReservation.updateMany({
        where: { id: input.id, status: 'HELD' },
        data: { status: input.status ?? 'RELEASED' },
      });

      if (claimed.count !== 1) {
        return false;
      }

      /*
       * Clamp at 0: heldCents must never go negative, whatever bookkeeping drift
       * an earlier crash left behind.
       */
      await tx.$executeRaw`
        UPDATE "CreditWallet"
           SET "heldCents" = GREATEST(0, "heldCents" - ${reservation.amountCents}), "updatedAt" = NOW()
         WHERE "organizationId" = ${reservation.organizationId}
      `;

      return true;
    });
  }

  /*
   * Settle a hold against the ACTUAL cost. Releases the whole hold; the caller
   * debits the real amount through the normal accounting path so there stays one
   * debit path, not two.
   */
  async settleCreditReservation(input: { id: string; actualCents: number }): Promise<boolean> {
    // A terminal status and the wallet release must survive or roll back together.
    return this.prisma.$transaction(async (tx) => {
      const reservation = await tx.creditReservation.findUnique({ where: { id: input.id } });

      if (!reservation || reservation.status !== 'HELD') {
        return false;
      }

      const claimed = await tx.creditReservation.updateMany({
        where: { id: input.id, status: 'HELD' },
        data: { status: 'SETTLED', settledCents: Math.max(0, Math.ceil(input.actualCents)) },
      });

      if (claimed.count !== 1) {
        return false;
      }

      await tx.$executeRaw`
        UPDATE "CreditWallet"
           SET "heldCents" = GREATEST(0, "heldCents" - ${reservation.amountCents}), "updatedAt" = NOW()
         WHERE "organizationId" = ${reservation.organizationId}
      `;

      return true;
    });
  }

  /*
   * Sweep abandoned holds. A crashed request, a closed tab or a caller that never
   * reports would otherwise strand credits as held forever — the wallet would
   * slowly stop being able to reserve anything at all, which is an outage.
   */
  async releaseExpiredCreditReservations(nowMs: number, take = 200): Promise<number> {
    const stale = await this.prisma.creditReservation.findMany({
      where: { status: 'HELD', expiresAt: { lt: new Date(nowMs) } },
      take: Math.max(1, Math.min(take, 1000)),
    });

    let released = 0;

    for (const reservation of stale) {
      if (await this.releaseCreditReservation({ id: reservation.id, status: 'EXPIRED' })) {
        released += 1;
      }
    }

    return released;
  }

  async updateCreditWalletSettings(input: {
    organizationId: string;
    budgetCapCents?: number | null;
    serviceShutdownCents?: number | null;
    autoTopupCents?: number | null;
  }) {
    const data: Record<string, unknown> = {};
    if (input.budgetCapCents !== undefined) {
      data.budgetCapCents = input.budgetCapCents;
    }
    if (input.serviceShutdownCents !== undefined) {
      data.serviceShutdownCents = input.serviceShutdownCents;
    }
    if (input.autoTopupCents !== undefined) {
      data.autoTopupCents = input.autoTopupCents;
    }
    return mapCreditWallet(
      await this.prisma.creditWallet.upsert({
        where: { organizationId: input.organizationId },
        update: data,
        create: { organizationId: input.organizationId, ...data },
      }),
    );
  }

  async recordCreditEntry(input: {
    organizationId: string;
    deltaCents: number;
    kind: CreditEntryKind;
    allowPartialConsumption?: true;
    reason: string;
    checkpointId?: string;
    expiresAt?: Date;
    metadata?: unknown;
  }) {
    /*
     * The ledger insert and the materialized-balance bump must be one atomic unit
     * or concurrent debits could over-spend (read-modify-write race). Prisma's
     * interactive transaction + an atomic `increment` keeps the balance exact
     * without an app-level lock.
     */
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const wallet = await tx.creditWallet.upsert({
        where: { organizationId: input.organizationId },
        update: {},
        create: { organizationId: input.organizationId },
      });
      let deltaCents = input.deltaCents;
      if (deltaCents < 0) {
        const [locked] = await tx.$queryRaw<{ balanceCents: number; heldCents: number }[]>`
          SELECT "balanceCents", "heldCents" FROM "CreditWallet" WHERE id=${wallet.id} FOR UPDATE
        `;
        const available = Math.max(0, locked.balanceCents - locked.heldCents);
        if (input.kind === 'CONSUMPTION' && input.allowPartialConsumption) {
          deltaCents = -Math.min(-deltaCents, available);
        } else if (locked.heldCents > 0 && -deltaCents > available) {
          throw Object.assign(new Error(), { code: 'CREDIT_FUNDS_RESERVED', statusCode: 409 });
        }
      }
      const entry = await tx.creditLedger.create({
        data: {
          walletId: wallet.id,
          organizationId: input.organizationId,
          deltaCents,
          kind: input.kind,
          reason: input.reason,
          checkpointId: input.checkpointId,
          expiresAt: input.expiresAt,
          metadata: (input.metadata ?? null) as any,
        },
      });
      const updated = await tx.creditWallet.update({
        where: { id: wallet.id },
        data: { balanceCents: { increment: deltaCents } },
      });
      return { entry: mapCreditLedger(entry), balanceCents: updated.balanceCents };
    });
  }

  async listCreditLedger(organizationId: string, options?: { take?: number }) {
    return (
      await this.prisma.creditLedger.findMany({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
        take: options?.take ?? 100,
      })
    ).map(mapCreditLedger);
  }

  async sumPaygSpendSince(organizationId: string, sinceMs: number): Promise<number> {
    const result = await this.prisma.creditLedger.aggregate({
      where: { organizationId, kind: 'PAYG_CHARGE', createdAt: { gte: new Date(sinceMs) } },
      _sum: { deltaCents: true },
    });

    // PAYG_CHARGE deltas are negative (debits); spend is their absolute value.
    return Math.abs(result._sum.deltaCents ?? 0);
  }

  async getUserSpendLimit(organizationId: string, userId: string) {
    const row = await this.prisma.userSpendLimit.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    return row
      ? {
          id: row.id,
          organizationId: row.organizationId,
          userId: row.userId,
          limitCents: row.limitCents,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }
      : undefined;
  }

  async setUserSpendLimit(input: { organizationId: string; userId: string; limitCents: number }) {
    const row = await this.prisma.userSpendLimit.upsert({
      where: { organizationId_userId: { organizationId: input.organizationId, userId: input.userId } },
      update: { limitCents: input.limitCents },
      create: { organizationId: input.organizationId, userId: input.userId, limitCents: input.limitCents },
    });
    return {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      limitCents: row.limitCents,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async clearUserSpendLimit(organizationId: string, userId: string) {
    await this.prisma.userSpendLimit.deleteMany({ where: { organizationId, userId } });
  }

  async listUserSpendLimits(organizationId: string) {
    const rows = await this.prisma.userSpendLimit.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      limitCents: row.limitCents,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async sumUserSpendSince(organizationId: string, userId: string, sinceMs: number): Promise<number> {
    const result = await this.prisma.agentCheckpoint.aggregate({
      where: { organizationId, userId, startedAt: { gte: new Date(sinceMs) } },
      _sum: { creditCents: true },
    });
    return Math.max(0, result._sum.creditCents ?? 0);
  }

  async recordPaygCharge(input: { organizationId: string; checkpointId: string; cents: number }): Promise<void> {
    const cents = Math.max(0, Math.ceil(input.cents));

    if (cents <= 0) {
      return;
    }

    /*
     * TRACKING-ONLY ledger entry. PAYG overage is billed to Stripe (real money),
     * NOT drawn from the credit wallet — so unlike recordCreditEntry this writes a
     * PAYG_CHARGE row WITHOUT touching balanceCents (debiting the wallet here would
     * double-charge: Stripe + credits). sumPaygSpendSince() reads these rows to
     * enforce budgetCapCents + fire spend alerts (which were dead at 0 before this).
     * Deduped by (org, kind, checkpointId) so a re-settle never double-counts.
     */
    const wallet = await this.prisma.creditWallet.upsert({
      where: { organizationId: input.organizationId },
      update: {},
      create: { organizationId: input.organizationId },
    });

    /*
     * Atomic dedup: insert and let the partial unique index
     * (organizationId, checkpointId) WHERE kind='PAYG_CHARGE' reject a duplicate
     * with P2002. The old find-then-create was a non-atomic TOCTOU — two concurrent
     * settlements of the same checkpoint both passed the existence check and both
     * inserted, inflating sumPaygSpendSince (false budget-cap trips + dup alerts).
     * Mirrors recordStripeEvent's P2002-as-already-recorded dedup.
     */
    try {
      await this.prisma.creditLedger.create({
        data: {
          walletId: wallet.id,
          organizationId: input.organizationId,
          deltaCents: -cents,
          kind: 'PAYG_CHARGE',
          reason: 'PAYG overage (billed to Stripe metered usage)',
          checkpointId: input.checkpointId,
        },
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'P2002') {
        return;
      }

      throw error;
    }
  }

  async markSpendAlert(input: { organizationId: string; pct: number; periodStartMs: number }): Promise<void> {
    await this.prisma.creditWallet.update({
      where: { organizationId: input.organizationId },
      data: { lastSpendAlertPct: input.pct, lastSpendAlertPeriodStart: new Date(input.periodStartMs) },
    });
  }

  // --- Replit-parity: credit packs -------------------------------------------

  async grantStripeCreditPack(input: StripeCreditPackPurchase): Promise<{ packId: string; created: boolean; expiresAt: string }> {
    const keys = creditPackPurchaseKeys(input);

    const locks = [
      ...keys,
      ...(!input.paymentIntentId ? [`billing.credit-pack.v1:org:${input.organizationId}`] : []),
    ].sort();

    return this.prisma.$transaction(async (tx) => {
      for (const key of locks) {
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);
      }

      const rows = await tx.systemSetting.findMany({ where: { key: { in: keys } } });

      if (rows.length) {
        if (rows.length !== keys.length) {
          creditPackConflict();
        }

        const receipts = rows.map((row) => validateCreditPackReceipt(row.value, input));

        if (receipts.some((receipt) => receipt.packId !== receipts[0].packId)) {
          creditPackConflict();
        }

        const granted = await tx.creditPack.findUnique({ where: { id: receipts[0].packId } });

        const marker = await tx.systemSetting.findUnique({
          where: { key: `billing.credit-pack.v1:pack:${receipts[0].packId}` },
        });

        if (
          !marker ||
          validateCreditPackReceipt(marker.value, input).packId !== receipts[0].packId ||
          !granted ||
          granted.organizationId !== input.organizationId ||
          granted.purchasedCents !== input.purchasedCents ||
          granted.stripePaymentIntentId !== input.paymentIntentId
        ) {
          creditPackConflict();
        }

        return { packId: receipts[0].packId, created: false, expiresAt: granted.expiresAt.toISOString() };
      }

      const legacy = await tx.creditPack.findMany({
        where: input.paymentIntentId
          ? { stripePaymentIntentId: input.paymentIntentId }
          : { organizationId: input.organizationId, stripePaymentIntentId: null },
      });

      let previous;

      if (input.paymentIntentId) {
        if (legacy.length > 1) {
          creditPackConflict();
        }

        previous = legacy[0];

        if (
          previous &&
          (previous.organizationId !== input.organizationId ||
            previous.purchasedCents !== input.purchasedCents ||
            previous.expiresAt.getTime() !== input.expiresAt.getTime())
        ) {
          creditPackConflict();
        }
      } else {
        // No payment intent can identify legacy grants. Only already-receipted rows are unambiguous.
        for (const pack of legacy) {
          const marker = await tx.systemSetting.findUnique({
            where: { key: `billing.credit-pack.v1:pack:${pack.id}` },
          });

          const receipt = marker?.value as unknown as StripeCreditPackReceipt | undefined;

          if (
            !receipt ||
            receipt.packId !== pack.id ||
            receipt.paymentIntentId !== null ||
            receipt.organizationId !== input.organizationId ||
            receipt.purchasedCents !== pack.purchasedCents ||
            typeof receipt.sessionId !== 'string' ||
            !/^cs_[A-Za-z0-9_]{1,250}$/.test(receipt.sessionId)
          ) {
            creditPackConflict();
          }

          const session = await tx.systemSetting.findUnique({
            where: { key: `billing.credit-pack.v1:session:${receipt.sessionId}` },
          });

          if (
            !session ||
            validateCreditPackReceipt(session.value, {
              ...input,
              sessionId: receipt.sessionId,
              sku: receipt.sku,
              purchasedCents: pack.purchasedCents,
            }).packId !== pack.id ||
            receipt.version !== 1
          ) {
            creditPackConflict();
          }
        }
      }

      const pack =
        previous ??
        (await tx.creditPack.create({
          data: {
            organizationId: input.organizationId,
            purchasedCents: input.purchasedCents,
            remainingCents: input.purchasedCents,
            expiresAt: input.expiresAt,
            stripePaymentIntentId: input.paymentIntentId,
          },
        }));
      const receipt: StripeCreditPackReceipt = {
        version: 1,
        organizationId: input.organizationId,
        sessionId: input.sessionId,
        paymentIntentId: input.paymentIntentId,
        sku: input.sku,
        purchasedCents: input.purchasedCents,
        packId: pack.id,
      };

      for (const key of [...keys, `billing.credit-pack.v1:pack:${pack.id}`]) {
        await tx.systemSetting.create({ data: { key, value: receipt as unknown as Prisma.InputJsonValue } });
      }

      return { packId: pack.id, created: !previous, expiresAt: pack.expiresAt.toISOString() };
    });
  }

  async createCreditPack(input: {
    organizationId: string;
    purchasedCents: number;
    expiresAt: Date;
    stripePaymentIntentId?: string;
  }) {
    return mapCreditPack(
      await this.prisma.creditPack.create({
        data: {
          organizationId: input.organizationId,
          purchasedCents: input.purchasedCents,
          remainingCents: input.purchasedCents,
          expiresAt: input.expiresAt,
          stripePaymentIntentId: input.stripePaymentIntentId,
        },
      }),
    );
  }

  async listCreditPacks(organizationId: string, options?: { activeOnly?: boolean }) {
    return (
      await this.prisma.creditPack.findMany({
        where: {
          organizationId,
          ...(options?.activeOnly ? { remainingCents: { gt: 0 }, expiresAt: { gt: new Date() } } : {}),
        },
        orderBy: { expiresAt: 'asc' },
      })
    ).map(mapCreditPack);
  }

  async decrementCreditPack(input: { id: string; cents: number }) {
    /*
     * Never let remainingCents go negative. The old unconditional decrement could
     * drive a pack below zero under a concurrent debit (two settlements racing the
     * same pack), corrupting the org's credit accounting. Decrement only while the
     * pack still holds enough; if a race left it short, consume whatever remains
     * (clamp to 0). Both updateMany calls only move toward zero, so the worst case
     * is a tiny over-consumption — never a negative balance.
     */
    const cents = Math.max(0, Math.ceil(input.cents));

    const guarded = await this.prisma.creditPack.updateMany({
      where: { id: input.id, remainingCents: { gte: cents } },
      data: { remainingCents: { decrement: cents } },
    });

    if (guarded.count === 0) {
      await this.prisma.creditPack.updateMany({
        where: { id: input.id, remainingCents: { lt: cents } },
        data: { remainingCents: 0 },
      });
    }

    const pack = await this.prisma.creditPack.findUnique({ where: { id: input.id } });

    if (!pack) {
      throw Object.assign(new Error(appPublicEnglish('CREDIT_PACK_NOT_FOUND')), {
        statusCode: 404,
        code: 'CREDIT_PACK_NOT_FOUND',
      });
    }

    return mapCreditPack(pack);
  }

  // --- Replit-parity: effort-based checkpoints -------------------------------

  async createAgentCheckpoint(input: {
    organizationId: string;
    userId?: string;
    projectId?: string;
    conversationId?: string;
    runId?: string;
    highPowerModel?: boolean;
    extendedThinking?: boolean;
    buildTier?: string;
    turboMode?: boolean;
  }) {
    return mapAgentCheckpoint(
      await this.prisma.agentCheckpoint.create({
        data: {
          organizationId: input.organizationId,
          userId: input.userId,
          projectId: input.projectId,
          conversationId: input.conversationId,
          runId: input.runId,
          highPowerModel: input.highPowerModel ?? false,
          extendedThinking: input.extendedThinking ?? false,
          buildTier: input.buildTier ?? 'power',
          turboMode: input.turboMode ?? false,
        },
      }),
    );
  }

  async completeAgentCheckpoint(input: {
    id: string;
    status: CheckpointStatus;
    inputTokens?: number;
    outputTokens?: number;
    wallMs?: number;
    computeCents?: number;
    rawProviderCents?: number;
    creditCents?: number;
  }) {
    return mapAgentCheckpoint(
      await this.prisma.agentCheckpoint.update({
        where: { id: input.id },
        data: {
          status: input.status,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          wallMs: input.wallMs,
          computeCents: input.computeCents,
          rawProviderCents: input.rawProviderCents,
          creditCents: input.creditCents,
          completedAt: new Date(),
        },
      }),
    );
  }

  async getAgentCheckpoint(id: string) {
    const checkpoint = await this.prisma.agentCheckpoint.findUnique({ where: { id } });
    return checkpoint ? mapAgentCheckpoint(checkpoint) : undefined;
  }

  async listAgentCheckpoints(organizationId: string, options?: { take?: number }) {
    return (
      await this.prisma.agentCheckpoint.findMany({
        where: { organizationId },
        orderBy: { startedAt: 'desc' },
        take: options?.take ?? 100,
      })
    ).map(mapAgentCheckpoint);
  }

  // --- Replit-parity: admin-owned provider/model registry -------------------

  async listProviderConfigs() {
    return (await this.prisma.providerConfig.findMany({ orderBy: { provider: 'asc' }, take: 1000 })).map(
      mapProviderConfig,
    );
  }

  async insertDefaultProvider(input: Parameters<ApiStore['insertDefaultProvider']>[0]) {
    await this.prisma.providerConfig.createMany({ data: input, skipDuplicates: true });
  }

  async insertDefaultModel({ provider, ...model }: Parameters<ApiStore['insertDefaultModel']>[0]) {
    const { id } = await this.prisma.providerConfig.findUniqueOrThrow({ where: { provider }, select: { id: true } });
    await this.prisma.modelConfig.createMany({ data: { ...model, providerConfigId: id }, skipDuplicates: true });
  }

  async upsertProviderConfig(input: {
    provider: string;
    displayName: string;
    enabled?: boolean;
    apiKeySecret?: string;
    apiKeyEnc?: string | null;
    baseUrl?: string | null;
    byokAllowed?: boolean;
  }) {
    const data = {
      displayName: input.displayName,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.apiKeySecret !== undefined ? { apiKeySecret: input.apiKeySecret } : {}),
      // `undefined` = leave unchanged; explicit `null` = clear the encrypted key.
      ...(input.apiKeyEnc !== undefined ? { apiKeyEnc: input.apiKeyEnc } : {}),
      ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
      ...(input.byokAllowed !== undefined ? { byokAllowed: input.byokAllowed } : {}),
    };
    return mapProviderConfig(
      await this.prisma.providerConfig.upsert({
        where: { provider: input.provider },
        update: data,
        create: { provider: input.provider, ...data },
      }),
    );
  }

  /*
   * Admin-owned OAuth credentials for a connector (GitHub/GitLab/Bitbucket),
   * stored on the seeded ConnectorCatalog row. Returns the raw row incl. the
   * encrypted secret so the caller (the OAuth resolver) can decrypt it; the admin
   * API masks it before sending to the browser.
   */
  async getConnectorOAuthCatalog(provider: string) {
    const row = await this.prisma.connectorCatalog.findUnique({ where: { provider } });

    if (!row) {
      return null;
    }

    return {
      provider: row.provider,
      displayName: row.displayName,
      authType: row.authType,
      enabled: row.enabled,
      clientId: row.defaultClientId,
      clientSecretEnc: row.defaultClientSecretEnc,
      scopes: row.defaultScopes,
      authorizeUrl: row.authorizeUrl,
    };
  }

  /*
   * Set a connector's admin-configured OAuth credentials. The row is seeded
   * (seed-connector-catalog.ts) so this is always an update; the secret arrives
   * already encrypted (encryptJson) from the route and is never logged.
   */
  async upsertConnectorOAuthConfig(input: {
    provider: string;
    clientId?: string | null;
    clientSecretEnc?: string | null;
    enabled?: boolean;
  }) {
    const data = {
      ...(input.clientId !== undefined ? { defaultClientId: input.clientId } : {}),
      ...(input.clientSecretEnc !== undefined ? { defaultClientSecretEnc: input.clientSecretEnc } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    };
    const row = await this.prisma.connectorCatalog.update({ where: { provider: input.provider }, data });

    return {
      provider: row.provider,
      enabled: row.enabled,
      clientId: row.defaultClientId,
      hasSecret: Boolean(row.defaultClientSecretEnc),
    };
  }

  async getLoginProviderConfig(provider: string) {
    const row = await this.prisma.loginProviderConfig.findUnique({ where: { provider } });

    if (!row) {
      return null;
    }

    return {
      provider: row.provider,
      enabled: row.enabled,
      clientId: row.clientId,
      clientSecretEnc: row.clientSecretEnc,
      scopes: row.scopes,
    };
  }

  /*
   * Upsert a social-login provider's admin-configured OAuth credentials. The
   * secret arrives already encrypted (encryptJson) from the route and is never
   * logged. A field left `undefined` is preserved; pass `null` to clear.
   */
  async upsertLoginProviderConfig(input: {
    provider: string;
    clientId?: string | null;
    clientSecretEnc?: string | null;
    scopes?: string[];
    enabled?: boolean;
    updatedByUserId?: string | null;
  }) {
    const patch = {
      ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
      ...(input.clientSecretEnc !== undefined ? { clientSecretEnc: input.clientSecretEnc } : {}),
      ...(input.scopes !== undefined ? { scopes: input.scopes } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.updatedByUserId !== undefined ? { updatedByUserId: input.updatedByUserId } : {}),
    };

    const row = await this.prisma.loginProviderConfig.upsert({
      where: { provider: input.provider },
      create: {
        provider: input.provider,
        clientId: input.clientId ?? null,
        clientSecretEnc: input.clientSecretEnc ?? null,
        scopes: input.scopes ?? [],
        enabled: input.enabled ?? true,
        updatedByUserId: input.updatedByUserId ?? null,
      },
      update: patch,
    });

    return {
      provider: row.provider,
      enabled: row.enabled,
      clientId: row.clientId,
      hasSecret: Boolean(row.clientSecretEnc),
    };
  }

  async getStripeConfig() {
    const row = await this.prisma.stripeConfig.findUnique({ where: { id: 'singleton' } });

    if (!row) {
      return null;
    }

    return { secretKeyEnc: row.secretKeyEnc, webhookSecretEnc: row.webhookSecretEnc };
  }

  async upsertStripeConfig(input: {
    secretKeyEnc?: string | null;
    webhookSecretEnc?: string | null;
    updatedByUserId?: string | null;
  }) {
    // undefined → leave the column untouched; null → clear it.
    const patch = {
      ...(input.secretKeyEnc !== undefined ? { secretKeyEnc: input.secretKeyEnc } : {}),
      ...(input.webhookSecretEnc !== undefined ? { webhookSecretEnc: input.webhookSecretEnc } : {}),
      ...(input.updatedByUserId !== undefined ? { updatedByUserId: input.updatedByUserId } : {}),
    };

    const row = await this.prisma.stripeConfig.upsert({
      where: { id: 'singleton' },
      create: {
        id: 'singleton',
        secretKeyEnc: input.secretKeyEnc ?? null,
        webhookSecretEnc: input.webhookSecretEnc ?? null,
        updatedByUserId: input.updatedByUserId ?? null,
      },
      update: patch,
    });

    return { hasSecretKey: Boolean(row.secretKeyEnc), hasWebhookSecret: Boolean(row.webhookSecretEnc) };
  }

  async setPlanStripePrices(input: {
    key: string;
    stripeProductId?: string | null;
    stripePriceId?: string | null;
    stripePriceMonthlyId?: string | null;
    stripePriceAnnualId?: string | null;
  }) {
    const data = {
      ...(input.stripeProductId !== undefined ? { stripeProductId: input.stripeProductId } : {}),
      ...(input.stripePriceId !== undefined ? { stripePriceId: input.stripePriceId } : {}),
      ...(input.stripePriceMonthlyId !== undefined ? { stripePriceMonthlyId: input.stripePriceMonthlyId } : {}),
      ...(input.stripePriceAnnualId !== undefined ? { stripePriceAnnualId: input.stripePriceAnnualId } : {}),
    };

    if (Object.keys(data).length === 0) {
      return;
    }

    await this.prisma.plan.update({ where: { key: input.key }, data });
  }

  async listAdminCreditWallets() {
    return (await this.prisma.creditWallet.findMany({ orderBy: { updatedAt: 'desc' }, take: 500 })).map(
      mapCreditWallet,
    );
  }

  async listAdminAgentCheckpoints(options?: { take?: number }) {
    return (
      await this.prisma.agentCheckpoint.findMany({ orderBy: { startedAt: 'desc' }, take: options?.take ?? 200 })
    ).map(mapAgentCheckpoint);
  }

  async summarizeAgentCheckpoints() {
    const groups = await this.prisma.agentCheckpoint.groupBy({
      by: ['organizationId'],
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, creditCents: true },
      orderBy: { _sum: { creditCents: 'desc' } },
    });

    return groups.map((group) => ({
      organizationId: group.organizationId,
      checkpoints: group._count._all,
      inputTokens: group._sum.inputTokens ?? 0,
      outputTokens: group._sum.outputTokens ?? 0,
      creditCents: group._sum.creditCents ?? 0,
    }));
  }

  async purgeAgentCheckpoints(input: { before: string; dryRun: boolean }) {
    const where = {
      startedAt: { lt: new Date(input.before) },
      status: { in: ['COMPLETED', 'FAILED'] as ('COMPLETED' | 'FAILED')[] },
    };

    if (input.dryRun) {
      return { count: await this.prisma.agentCheckpoint.count({ where }) };
    }

    const result = await this.prisma.agentCheckpoint.deleteMany({ where });
    return { count: result.count };
  }

  async listModelConfigs(options?: { enabledOnly?: boolean }) {
    return (
      await this.prisma.modelConfig.findMany({
        where: options?.enabledOnly ? { enabled: true, providerConfig: { enabled: true } } : {},
        orderBy: { modelId: 'asc' },
        include: { providerConfig: true },
        take: 5000,
      })
    ).map(mapModelConfig);
  }

  async upsertModelConfig(input: {
    provider: string;
    modelId: string;
    displayName: string;
    enabled?: boolean;
    enabledPlans: string[];
    isHighPower?: boolean;
    supportsThinking?: boolean;
    inputCentsPerM: number;
    outputCentsPerM: number;
    contextWindow: number;
  }) {
    // The parent provider must exist; create a disabled shell if the admin is
    // registering a model before configuring its provider.
    const provider = await this.prisma.providerConfig.upsert({
      where: { provider: input.provider },
      update: {},
      create: { provider: input.provider, displayName: input.provider },
    });
    const data = {
      displayName: input.displayName,
      enabledPlans: input.enabledPlans as any,
      inputCentsPerM: input.inputCentsPerM,
      outputCentsPerM: input.outputCentsPerM,
      contextWindow: input.contextWindow,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.isHighPower !== undefined ? { isHighPower: input.isHighPower } : {}),
      ...(input.supportsThinking !== undefined ? { supportsThinking: input.supportsThinking } : {}),
    };
    return mapModelConfig(
      await this.prisma.modelConfig.upsert({
        where: { providerConfigId_modelId: { providerConfigId: provider.id, modelId: input.modelId } },
        update: data,
        create: { providerConfigId: provider.id, modelId: input.modelId, ...data },
        include: { providerConfig: true },
      }),
    );
  }

  async upsertBillingPlan(input: {
    key: PlanKey;
    name: string;
    monthlyCents: number;
    limits: Record<string, number>;
    stripeProductId?: string;
    stripePriceId?: string;
    stripePriceMonthlyId?: string;
    stripePriceAnnualId?: string;
  }) {
    const fields = {
      name: input.name,
      monthlyCents: input.monthlyCents,
      limits: input.limits as any,
      stripeProductId: input.stripeProductId,
      stripePriceId: input.stripePriceId,
      stripePriceMonthlyId: input.stripePriceMonthlyId,
      stripePriceAnnualId: input.stripePriceAnnualId,
    };
    return mapBillingPlan(
      await this.prisma.plan.upsert({
        where: { key: input.key },
        create: { key: input.key, ...fields },
        update: fields,
      }),
    );
  }

  async listBillingPlans() {
    return (await this.prisma.plan.findMany({ orderBy: { monthlyCents: 'asc' } })).map(mapBillingPlan);
  }

  async getBillingPlan(key: PlanKey, client: Pick<DatabaseClient, 'plan'> = this.prisma) {
    const plan = await client.plan.findUnique({ where: { key } });
    return plan ? mapBillingPlan(plan) : undefined;
  }

  async upsertBillingCustomer(input: { organizationId: string; provider: string; externalId: string }) {
    try {
      return mapBillingCustomer(
        await this.prisma.billingCustomer.upsert({
          where: { organizationId: input.organizationId },
          create: input,
          update: { provider: input.provider, externalId: input.externalId },
        }),
      );
    } catch (error) {
      /*
       * BillingCustomer has a SECOND unique constraint @@unique([provider,externalId]).
       * Keying the upsert on organizationId alone, a create for an org whose Stripe
       * customer id already maps to ANOTHER org row throws P2002 (unhandled 500).
       * That's an anomalous state (one Stripe customer, two orgs) — return the
       * existing (provider,externalId) mapping idempotently instead of crashing.
       */
      if (isPrismaKnownRequestError(error) && error.code === 'P2002') {
        const existing = await this.prisma.billingCustomer.findUnique({
          where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
        });

        if (existing) {
          return mapBillingCustomer(existing);
        }
      }

      throw error;
    }
  }

  async getBillingCustomer(organizationId: string) {
    const customer = await this.prisma.billingCustomer.findUnique({ where: { organizationId } });
    return customer ? mapBillingCustomer(customer) : undefined;
  }

  async findOrganizationIdByBillingCustomer(provider: string, externalId: string) {
    const customer = await this.prisma.billingCustomer.findUnique({
      where: { provider_externalId: { provider, externalId } },
    });
    return customer?.organizationId ?? undefined;
  }

  async findOrganizationIdBySubscriptionExternalId(externalId: string) {
    const subscription = await this.prisma.subscription.findUnique({ where: { externalId } });
    return subscription?.organizationId ?? undefined;
  }

  async upsertSubscription(input: {
    organizationId: string;
    planKey: PlanKey;
    externalId?: string;
    status: SubscriptionRecord['status'];
    cancelAtPeriodEnd?: boolean;
    trialEndsAt?: Date;
    currentPeriodStart?: Date;
    currentPeriodEnd?: Date;
    lastStripeEventAt?: Date;
  }) {
    const plan = await this.ensurePlan(input.planKey);

    const data = {
      organizationId: input.organizationId,
      planId: plan.id,
      externalId: input.externalId,
      status: input.status,
      cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? false,
      trialEndsAt: input.trialEndsAt,
      currentPeriodStart: input.currentPeriodStart,
      currentPeriodEnd: input.currentPeriodEnd,
      ...(input.lastStripeEventAt ? { lastStripeEventAt: input.lastStripeEventAt } : {}),
    };

    /*
     * Common path: Stripe carries the subscription id (externalId). Use a real
     * upsert keyed on the externalId unique constraint so two concurrent webhook
     * deliveries can't both miss a find-then-create and insert duplicate rows.
     */
    if (input.externalId) {
      return mapSubscription(
        await this.prisma.subscription.upsert({
          where: { externalId: input.externalId },
          create: data,
          update: data,
          include: { plan: true },
        }),
      );
    }

    /*
     * Fallback (rare): no external id to key on, so the best we can do is
     * update the most recent row for the org or create one. There's no unique
     * constraint to make this atomic, but this branch only runs for events that
     * arrive without a subscription id.
     */
    const existing = await this.prisma.subscription.findFirst({
      where: { organizationId: input.organizationId },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });

    if (existing) {
      return mapSubscription(
        await this.prisma.subscription.update({ where: { id: existing.id }, data, include: { plan: true } }),
      );
    }

    return mapSubscription(await this.prisma.subscription.create({ data, include: { plan: true } }));
  }

  async getSubscription(organizationId: string, client: Pick<DatabaseClient, 'subscription'> = this.prisma) {
    const subscription = await client.subscription.findFirst({
      where: { organizationId },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
    return subscription ? mapSubscription(subscription) : undefined;
  }

  async listAdminSubscriptions() {
    return (
      await this.prisma.subscription.findMany({
        include: { plan: true },
        orderBy: { updatedAt: 'desc' },
        take: 1000,
      })
    ).map(mapSubscription);
  }

  async recordUsageEvent(input: {
    organizationId: string;
    userId?: string;
    type: string;
    quantity?: number;
    metadata?: unknown;
  }) {
    return mapUsageEvent(
      await this.prisma.usageEvent.create({
        data: {
          organizationId: input.organizationId,
          userId: input.userId,
          type: input.type,
          quantity: input.quantity ?? 1,
          metadata: (input.metadata ?? null) as any,
        },
      }),
    );
  }

  async hasUsageEventSince(organizationId: string, type: string, sinceMs: number) {
    const count = await this.prisma.usageEvent.count({
      where: { organizationId, type, createdAt: { gte: new Date(sinceMs) } },
    });

    return count > 0;
  }

  async listUsageEvents(organizationId: string, options: { take?: number } = {}) {
    return (
      await this.prisma.usageEvent.findMany({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },

        /*
         * Bounded for display/billing callers; the GDPR export passes no cap so
         * it still enumerates the full ledger. The usageEvent table is one of
         * the fastest-growing — an unbounded fetch on the dashboard hot path
         * loads the whole ledger just to show a count.
         */
        ...(options.take !== undefined ? { take: options.take } : {}),
      })
    ).map(mapUsageEvent);
  }

  async sumUsage(organizationId: string, type: string, since?: Date) {
    const result = await this.prisma.usageEvent.aggregate({
      where: { organizationId, type, ...(since ? { createdAt: { gte: since } } : {}) },
      _sum: { quantity: true },
    });
    return result._sum.quantity ?? 0;
  }

  async createQuotaOverride(input: {
    organizationId: string;
    key: QuotaKey;
    limit: number;
    reason: string;
    createdByUserId?: string;
    expiresAt?: Date;
  }) {
    return mapQuotaOverride(await this.prisma.quotaOverride.create({ data: input }));
  }

  async listQuotaOverrides(organizationId: string) {
    return (
      await this.prisma.quotaOverride.findMany({ where: { organizationId }, orderBy: { createdAt: 'desc' } })
    ).map(mapQuotaOverride);
  }

  async getQuotaOverride(
    organizationId: string,
    key: QuotaKey,
    client: Pick<DatabaseClient, 'quotaOverride'> = this.prisma,
  ) {
    const override = await client.quotaOverride.findFirst({
      where: { organizationId, key, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      orderBy: { createdAt: 'desc' },
    });
    return override ? mapQuotaOverride(override) : undefined;
  }

  async recordStripeEvent(input: { id: string; organizationId?: string; type: string; payload: unknown }) {
    const existing = await this.prisma.stripeEvent.findUnique({ where: { id: input.id } });

    if (existing) {
      return { event: mapStripeEvent(existing), created: false };
    }

    /*
     * Stripe delivers retries concurrently; two requests can both pass the findUnique
     * check, after which the second create() violates the id PK and previously threw an
     * uncoded 500 (spurious webhook failure + retry). Treat a unique-violation as "already
     * recorded" so the side-effecting branch (which only runs when created === true) stays
     * idempotent under concurrency.
     */
    try {
      const created = await this.prisma.stripeEvent.create({
        data: { id: input.id, organizationId: input.organizationId, type: input.type, payload: input.payload as any },
      });

      return { event: mapStripeEvent(created), created: true };
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        const row = await this.prisma.stripeEvent.findUnique({ where: { id: input.id } });

        if (row) {
          return { event: mapStripeEvent(row), created: false };
        }
      }

      throw error;
    }
  }

  async deleteStripeEvent(id: string): Promise<void> {
    /*
     * Used to roll back the dedup row when a webhook side effect fails, so
     * Stripe's retry re-runs the side effects instead of being deduped away.
     */
    await this.prisma.stripeEvent.deleteMany({ where: { id } });
  }

  async recordStripeWebhookFailure(input: { eventId: string; type: string; payload: unknown; error: string }) {
    const row = await this.prisma.stripeWebhookFailure.upsert({
      where: { eventId: input.eventId },
      create: {
        eventId: input.eventId,
        type: input.type,
        payload: input.payload as any,
        lastError: input.error,
      },
      update: {
        attempts: { increment: 1 },
        lastError: input.error,

        // Refresh the payload too: a Stripe retry may carry a newer serialization.
        payload: input.payload as any,
        failedAt: new Date(),
        resolvedAt: null,
      },
    });

    return mapStripeWebhookFailure(row);
  }

  async listStripeWebhookFailures(options?: { includeResolved?: boolean; limit?: number }) {
    const rows = await this.prisma.stripeWebhookFailure.findMany({
      where: options?.includeResolved ? {} : { resolvedAt: null },
      orderBy: { failedAt: 'desc' },
      take: options?.limit ?? 50,
    });

    return rows.map(mapStripeWebhookFailure);
  }

  async getStripeWebhookFailure(eventId: string) {
    const row = await this.prisma.stripeWebhookFailure.findUnique({ where: { eventId } });
    return row ? mapStripeWebhookFailure(row) : undefined;
  }

  async resolveStripeWebhookFailure(eventId: string): Promise<void> {
    await this.prisma.stripeWebhookFailure.updateMany({
      where: { eventId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  }

  async recordSamlAssertionConsumption(input: { organizationId: string; assertionId: string; expiresAt: Date }) {
    // Best-effort prune so the dedup table stays bounded (assertions are short-lived).
    await this.prisma.samlAssertion.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {});

    try {
      await this.prisma.samlAssertion.create({
        data: {
          organizationId: input.organizationId,
          assertionId: input.assertionId,
          expiresAt: input.expiresAt,
        },
      });

      return { created: true };
    } catch (error) {
      if (isPrismaKnownRequestError(error) && error.code === 'P2002') {
        return { created: false };
      }

      throw error;
    }
  }

  async recordEmailDeliveryEvent(input: {
    provider: string;
    providerEventId: string;
    type: string;
    email: string;
    emailMessageId?: string;
    subject?: string;
    fromAddress?: string;
    payload: unknown;
  }) {
    const existing = await this.prisma.emailDeliveryEvent.findUnique({
      where: {
        provider_providerEventId: { provider: input.provider, providerEventId: input.providerEventId },
      },
    });

    if (existing) {
      return { event: mapEmailDeliveryEvent(existing), created: false };
    }

    /*
     * Mirror recordStripeEvent: email providers (Resend/SES) deliver retries
     * concurrently, so two requests can both pass the findUnique above and the
     * second create() then violates the provider_providerEventId unique
     * constraint — previously an uncoded 500 + provider retry storm. Treat
     * P2002 as "already recorded" to keep the side-effecting branch idempotent.
     */
    try {
      const created = await this.prisma.emailDeliveryEvent.create({
        data: {
          provider: input.provider,
          providerEventId: input.providerEventId,
          type: input.type,
          email: input.email,
          emailMessageId: input.emailMessageId,
          subject: input.subject,
          fromAddress: input.fromAddress,
          payload: input.payload as any,
        },
      });

      return { event: mapEmailDeliveryEvent(created), created: true };
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        const row = await this.prisma.emailDeliveryEvent.findUnique({
          where: {
            provider_providerEventId: { provider: input.provider, providerEventId: input.providerEventId },
          },
        });

        if (row) {
          return { event: mapEmailDeliveryEvent(row), created: false };
        }
      }

      throw error;
    }
  }

  async listEmailDeliveryEvents(filter?: { email?: string; type?: string; emailMessageId?: string; limit?: number }) {
    const where: Record<string, unknown> = {};

    if (filter?.email) {
      where.email = filter.email;
    }

    if (filter?.type) {
      where.type = filter.type;
    }

    if (filter?.emailMessageId) {
      where.emailMessageId = filter.emailMessageId;
    }

    const rows = await this.prisma.emailDeliveryEvent.findMany({
      where,
      orderBy: { receivedAt: 'desc' },
      take: Math.min(Math.max(filter?.limit ?? 100, 1), 500),
    });

    return rows.map(mapEmailDeliveryEvent);
  }

  async recordAudit(event: AuditEvent) {
    const metadata = redactAuditMetadata(event.metadata);
    await this.prisma.auditLog.create({
      data: {
        organizationId: event.organizationId,
        actorUserId: event.actorUserId,
        action: event.action,
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        metadata: metadata as any,
        ipAddress: event.ipAddress,
      },
    });
  }

  async listAuditLogs(organizationId?: string) {
    /*
     * The audit_log table is the densest in the system (one row per mutating
     * action across every org). Bound the fetch so callers — including the
     * global /admin/* consumers that pass no organizationId and then filter in
     * JS — can't pull the entire table into memory. Newest rows are kept via
     * the existing desc ordering, matching the other admin list caps.
     */
    return (
      await this.prisma.auditLog.findMany({ where: { organizationId }, orderBy: { createdAt: 'desc' }, take: 2000 })
    ).map(
      (event) =>
        ({
          organizationId: event.organizationId ?? undefined,
          actorUserId: event.actorUserId ?? undefined,
          action: event.action,
          resourceType: event.resourceType,
          resourceId: event.resourceId ?? undefined,
          metadata: (event.metadata as Record<string, unknown> | null) ?? undefined,
          ipAddress: event.ipAddress ?? undefined,
          createdAt: toIso(event.createdAt)!,
        }) as AuditEvent,
    );
  }

  async listAdminUsers() {
    /*
     * The admin console only needs the newest 500 users, but this same list is
     * the SOLE input to the last-platform-admin lockout guard
     * (assertNotLastPlatformAdmin). Platform admins are typically the OLDEST
     * accounts (first signups), so on any deployment with >500 users they fall
     * outside the newest-500 window — the guard's target lookup then misses and
     * returns early, letting the last admin be removed/suspended (zero-admin
     * lockout). To keep the cap for the console yet make the guard sound, union
     * the capped newest-500 page with the (small, complete) set of platform
     * admins, de-duplicating by id.
     */
    const [recent, admins] = await Promise.all([
      this.prisma.user.findMany({ orderBy: { createdAt: 'desc' }, take: 500 }),
      this.prisma.user.findMany({ where: { platformAdmin: true } }),
    ]);
    const byId = new Map<string, (typeof recent)[number]>();

    for (const user of recent) {
      byId.set(user.id, user);
    }

    for (const user of admins) {
      byId.set(user.id, user);
    }

    return [...byId.values()].map(mapUser);
  }

  async listAdminUsersPage(options: {
    page: number;
    pageSize: number;
    sort: 'name' | 'email' | 'createdAt';
    direction: 'asc' | 'desc';
    query?: string;
  }) {
    const where = options.query
      ? {
          OR: [
            { name: { contains: options.query, mode: 'insensitive' as const } },
            { email: { contains: options.query, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { [options.sort]: options.direction },
        skip: (options.page - 1) * options.pageSize,
        take: options.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);

    return { users: rows.map(mapUser), total };
  }

  /*
   * Complete set of platform administrators, never capped. Use this (not the
   * take-bounded listAdminUsers) whenever the zero-admin invariant must hold.
   */
  async listPlatformAdmins() {
    return (await this.prisma.user.findMany({ where: { platformAdmin: true } })).map(mapUser);
  }

  async countPlatformAdmins() {
    return this.prisma.user.count({ where: { platformAdmin: true } });
  }

  async listAdminOrganizations() {
    return (await this.prisma.organization.findMany({ orderBy: { createdAt: 'desc' }, take: 500 })).map(
      mapOrganization,
    );
  }

  async listAdminProjects() {
    return (await this.prisma.project.findMany({ orderBy: { updatedAt: 'desc' }, take: 500 })).map(mapProject);
  }

  async listAdminWorkspaces() {
    return (await this.prisma.workspace.findMany({ orderBy: { updatedAt: 'desc' }, take: 500 })).map(mapWorkspace);
  }

  async listAdminDeployments() {
    return (await this.prisma.deployment.findMany({ orderBy: { createdAt: 'desc' }, take: 500 })).map(mapDeployment);
  }

  async listAdminSupportTickets() {
    return (await this.prisma.supportTicket.findMany({ orderBy: { createdAt: 'desc' }, take: 500 })).map(
      mapSupportTicket,
    );
  }

  async listAdminUsageEvents() {
    return (await this.prisma.usageEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 })).map(mapUsageEvent);
  }

  async listAdminAiCosts() {
    return (await this.prisma.aiCostLedger.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 })).map(
      mapAiCostLedger,
    );
  }

  async compareWorkspaceWakeFence(id: string, expected: string | null, next: string | null): Promise<boolean> {
    const changed = await this.prisma.$executeRaw`UPDATE "Workspace" SET "passiveWakeFence" = ${next}
      WHERE id = ${id} AND "passiveWakeFence" IS NOT DISTINCT FROM ${expected}::text
      AND (${!next?.startsWith('stopping:')} OR cardinality("runtimeAdmissionRequests") = 0)`;
    return changed === 1;
  }

  async beginWorkspaceAdmissionRequest(
    workspaceId: string,
    requestId: string,
    expectedOrganizationId: string,
    expectedFence?: string | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const workspace = await tx.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { projectId: true },
      });
      const projects = await tx.$queryRaw<
        Array<{ organizationId: string; deletedAt: Date | null; runtimeDeletionPending: boolean }>
      >`SELECT "organizationId", "deletedAt", "runtimeDeletionPending" FROM "Project" WHERE "id" = ${workspace.projectId} FOR UPDATE`;

      if (projects[0]?.deletedAt || projects[0]?.runtimeDeletionPending) {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_DELETION_PENDING')), {
          statusCode: 409,
          code: 'PROJECT_DELETION_PENDING',
        });
      }

      if (projects[0]?.organizationId !== expectedOrganizationId) {
        throw Object.assign(new Error(appPublicEnglish('WORKSPACE_PROJECT_MISMATCH')), {
          statusCode: 409,
          code: 'WORKSPACE_PROJECT_MISMATCH',
        });
      }

      if (expectedFence !== undefined) {
        const updated = await tx.$executeRaw`UPDATE "Workspace"
          SET "runtimeAdmissionRequests" = array_append("runtimeAdmissionRequests", ${requestId})
          WHERE id = ${workspaceId} AND "passiveWakeFence" IS NOT DISTINCT FROM ${expectedFence}::text`;
        if (updated !== 1) {
          throw Object.assign(new Error(appPublicEnglish('WORKSPACE_TRANSITION_IN_PROGRESS')), {
            statusCode: 409, code: 'WORKSPACE_TRANSITION_IN_PROGRESS',
          });
        }
        return;
      }

      await tx.workspace.update({
        where: { id: workspaceId },
        data: { runtimeAdmissionRequests: { push: requestId } },
      });
    });
  }

  async completeWorkspaceAdmissionRequest(workspaceId: string, requestId: string): Promise<void> {
    // Remove only this confirmed call; a concurrent retry keeps its own marker.
    await this.prisma
      .$executeRaw`UPDATE "Workspace" SET "runtimeAdmissionRequests" = array_remove("runtimeAdmissionRequests", ${requestId}) WHERE "id" = ${workspaceId}`;
  }

  async updateWorkspaceStatus(input: { workspaceId: string; status: WorkspaceRecord['status'] }) {
    return mapWorkspace(
      await this.prisma.workspace.update({ where: { id: input.workspaceId }, data: { status: input.status } }),
    );
  }

  async updateSupportTicket(input: { ticketId: string; status: SupportTicketRecord['status']; response?: string }) {
    /*
     * Serialize the read-modify-write of the metadata JSON blob so two concurrent
     * updates to the same ticket can't clobber each other's merged keys.
     */
    return this.withSerializedMutation(`support-ticket:${input.ticketId}`, async () => {
      const existing = await this.prisma.supportTicket.findUnique({ where: { id: input.ticketId } });
      const existingMetadata = (existing?.metadata as Record<string, unknown> | null) ?? {};

      const metadata = {
        ...existingMetadata,
        ...(input.response ? { latestAdminResponse: input.response } : {}),

        // Stamp the FIRST admin response only — later responses keep the SLA mark.
        ...(input.response && typeof existingMetadata.firstResponseAt !== 'string'
          ? { firstResponseAt: new Date().toISOString() }
          : {}),
      };

      return mapSupportTicket(
        await this.prisma.supportTicket.update({
          where: { id: input.ticketId },
          data: { status: input.status, metadata: metadata as any },
        }),
      );
    });
  }

  async assignSupportTicket(input: { ticketId: string; assigneeUserId?: string }) {
    // Serialize the metadata read-modify-write (see updateSupportTicket).
    return this.withSerializedMutation(`support-ticket:${input.ticketId}`, async () => {
      const existing = await this.prisma.supportTicket.findUnique({ where: { id: input.ticketId } });

      if (!existing) {
        throw Object.assign(new Error(appPublicEnglish('SUPPORT_TICKET_NOT_FOUND')), {
          statusCode: 404,
          code: 'SUPPORT_TICKET_NOT_FOUND',
        });
      }

      const metadata = {
        ...((existing.metadata as Record<string, unknown> | null) ?? {}),

        // `null` (not delete) so the unassign survives the JSON merge above.
        assigneeUserId: input.assigneeUserId ?? null,
      };

      return mapSupportTicket(
        await this.prisma.supportTicket.update({
          where: { id: input.ticketId },
          data: { metadata: metadata as any },
        }),
      );
    });
  }

  async listSecurityAuditEvents() {
    const rows = await this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 2000 });
    return rows
      .filter(
        (event) =>
          event.action.startsWith('auth.') || event.action.includes('security') || event.action.includes('mfa'),
      )
      .map((event) => ({
        id: event.id,
        organizationId: event.organizationId ?? undefined,
        actorUserId: event.actorUserId ?? undefined,
        action: event.action,
        resourceType: event.resourceType,
        resourceId: event.resourceId ?? undefined,
        metadata: (event.metadata as Record<string, unknown> | null) ?? undefined,
        ipAddress: event.ipAddress ?? undefined,
        createdAt: toIso(event.createdAt)!,
      }));
  }

  async listSecurityEventResolutions() {
    return (await this.prisma.securityEventResolution.findMany()).map(mapSecurityEventResolution);
  }

  async resolveSecurityEvent(input: { auditLogId: string; note?: string; resolvedByUserId?: string }) {
    const row = await this.prisma.securityEventResolution.upsert({
      where: { auditLogId: input.auditLogId },
      create: {
        auditLogId: input.auditLogId,
        resolved: true,
        note: input.note,
        resolvedByUserId: input.resolvedByUserId,
      },
      update: {
        resolved: true,
        note: input.note,
        resolvedByUserId: input.resolvedByUserId,
        resolvedAt: new Date(),
      },
    });
    return mapSecurityEventResolution(row);
  }

  async updateAbuseEvent(input: { abuseEventId: string; resolved?: boolean; disposition?: string }) {
    // Serialize the metadata read-modify-write (see updateSupportTicket).
    return this.withSerializedMutation(`abuse-event:${input.abuseEventId}`, async () => {
      const existing = await this.prisma.abuseEvent.findUnique({ where: { id: input.abuseEventId } });

      const metadata = {
        ...((existing?.metadata as Record<string, unknown> | null) ?? {}),
        resolved: input.resolved ?? true,
        resolvedAt: new Date().toISOString(),
        ...(input.disposition ? { disposition: input.disposition } : {}),
      };

      return mapAbuseEvent(
        await this.prisma.abuseEvent.update({
          where: { id: input.abuseEventId },
          data: { metadata: metadata as any },
        }),
      );
    });
  }

  async recordAdminAudit(event: AdminAuditLogRecord) {
    await this.prisma.adminAuditLog.create({
      data: {
        actorUserId: event.actorUserId,
        action: event.action,
        metadata: redactAuditMetadata(event.metadata) as any,
        ipAddress: event.ipAddress,
      },
    });
  }

  async redactAuditLogs(input: { organizationId?: string; actorUserId?: string; before?: string }) {
    const where: Record<string, unknown> = {
      // Skip rows already redacted so the count reflects real work + the op is idempotent.
      ipAddress: { not: null },
    };

    if (input.organizationId) {
      where.organizationId = input.organizationId;
    }

    if (input.actorUserId) {
      where.actorUserId = input.actorUserId;
    }

    if (input.before) {
      const before = new Date(input.before);

      if (!Number.isNaN(before.getTime())) {
        where.createdAt = { lt: before };
      }
    }

    // Guard against an unscoped wipe: a selector is mandatory at the route layer,
    // but defend here too so a future caller can never null the whole trail.
    if (!input.organizationId && !input.actorUserId) {
      return { redacted: 0 };
    }

    const result = await this.prisma.auditLog.updateMany({
      where: where as any,
      data: { ipAddress: null, metadata: { redacted: true, redactedAt: new Date().toISOString() } as any },
    });

    return { redacted: result.count };
  }

  async listAdminAuditLogs() {
    return (await this.prisma.adminAuditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 1000 })).map(
      (event): AdminAuditLogRecord => ({
        actorUserId: event.actorUserId ?? undefined,
        action: event.action,
        metadata: (event.metadata as Record<string, unknown> | null) ?? undefined,
        ipAddress: event.ipAddress ?? undefined,
        createdAt: toIso(event.createdAt)!,
      }),
    );
  }

  private async ensureRole(roleKey: string) {
    return this.prisma.role.upsert({
      where: { key: roleKey },
      create: {
        key: roleKey,
        name: roleKey.charAt(0).toUpperCase() + roleKey.slice(1),
        system: Object.hasOwn(rolePermissions, roleKey),
      },
      update: {},
    });
  }

  private async ensurePlan(planKey: PlanKey) {
    return this.prisma.plan.upsert({
      where: { key: planKey },
      create: { key: planKey, name: planKey.charAt(0).toUpperCase() + planKey.slice(1), monthlyCents: 0, limits: {} },
      update: {},
    });
  }
}

function mapUser(user: any): UserRecord {
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? undefined,
    passwordHash: user.passwordHash ?? undefined,
    emailVerifiedAt: toIso(user.emailVerifiedAt),
    mfaEnabled: user.mfaEnabled,
    mfaSecretEncrypted: user.mfaSecretCiphertext ?? undefined,
    platformAdmin: user.platformAdmin,
    language: user.language ?? undefined,
    timezone: user.timezone ?? undefined,
    preferences:
      user.preferences && typeof user.preferences === 'object' && !Array.isArray(user.preferences)
        ? (user.preferences as Record<string, unknown>)
        : undefined,
    lastActiveAt: toIso(user.lastActiveAt),
    createdAt: toIso(user.createdAt)!,
  };
}

function mapSession(session: any): SessionRecord {
  return {
    id: session.id,
    userId: session.userId,
    tokenHash: session.tokenHash,
    expiresAt: toIso(session.expiresAt)!,
    createdAt: toIso(session.createdAt)!,
    ipAddress: session.ipAddress ?? undefined,
    userAgent: session.userAgent ?? undefined,
    revokedAt: toIso(session.revokedAt),
    lastReauthAt: toIso(session.lastReauthAt),
    lastActiveAt: toIso(session.lastActiveAt),
    impersonatedBy: session.impersonatedBy ?? undefined,
  };
}

function mapOrganization(organization: any): OrganizationRecord {
  return {
    id: organization.id,
    slug: organization.slug,
    name: organization.name,
    createdAt: toIso(organization.createdAt)!,
    billingEmail: organization.billingEmail ?? undefined,
  };
}

function mapMembership(member: any): MembershipRecord {
  return {
    id: member.id,
    organizationId: member.organizationId,
    userId: member.userId,
    roleKey: member.role?.key ?? member.roleKey ?? 'member',
    userName: member.user?.name ?? undefined,
    userEmail: member.user?.email ?? undefined,
  };
}

function mapProject(project: any): ProjectRecord {
  return {
    id: project.id,
    organizationId: project.organizationId,
    name: project.name,
    slug: project.slug,
    description: project.description ?? undefined,
    sourceType: project.sourceType,
    templateName: project.templateName ?? undefined,
    gitRepositoryUrl: project.gitRepositoryUrl ?? undefined,
    gitDefaultBranch: project.gitDefaultBranch ?? undefined,
    persistentVolumeClaim: project.persistentVolumeClaim,
    createdAt: toIso(project.createdAt)!,
    updatedAt: toIso(project.updatedAt)!,
    deletedAt: toIso(project.deletedAt),
    runtimeDeletionPending: project.runtimeDeletionPending ?? false,
    ...(Array.isArray(project.deployments) && {
      hasPublishedDeployment: Boolean(
        !project.deletedAt &&
          project.deployments[0]?.createdAt &&
          isPublicationActive({
            plan: toEntitlementPlanKey(project.organization?.subscriptions?.[0]?.plan?.key),
            publishedAt: project.deployments[0].createdAt,
            now: new Date(),
          }),
      ),
    }),
    ...(typeof project._count?.deployments === 'number' ? { deploymentCount: project._count.deployments } : {}),
  };
}

/*
 * Convention shared with services/api/src/project-storage.ts: each workspace
 * gets its own isolated git working tree under `.vibecore-workspaces/<id>` of
 * the project storage root. Returning a relative path keeps the row portable
 * across PROJECT_STORAGE_DIR overrides (dev vs prod, on-disk vs PVC).
 */
export function workspaceRelativeGitPath(workspaceId: string) {
  return `.vibecore-workspaces/${workspaceId}`;
}

function mapWorkspace(workspace: any): WorkspaceRecord {
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    name: workspace.name,
    status: workspace.status,
    runtimeMode: workspace.runtimeMode,
    passiveWakeFence: workspace.passiveWakeFence ?? undefined,
    runtimeAdmissionRequests: workspace.runtimeAdmissionRequests ?? [],
    gitPath: workspace.gitPath ?? undefined,
    gitRepositoryUrl: workspace.gitRepositoryUrl ?? undefined,
    environment: workspace.environment ?? undefined,
    createdAt: toIso(workspace.createdAt)!,
  };
}

function mapWorkspaceIdeState(state: any): WorkspaceIdeStateRecord {
  return {
    workspaceId: state.workspaceId,
    state: state.state,
    version: state.version,
    updatedByUserId: state.updatedByUserId ?? undefined,
    updatedAt: toIso(state.updatedAt)!,
    createdAt: toIso(state.createdAt)!,
  };
}

function mapSnapshot(snapshot: any): SnapshotRecord {
  return {
    id: snapshot.id,
    projectId: snapshot.projectId,
    label: snapshot.label ?? undefined,
    kind: snapshot.kind,
    manifest: snapshot.manifest,
    storageKey: snapshot.storageKey ?? undefined,
    byteLength: snapshot.byteLength ?? undefined,
    createdByUserId: snapshot.createdByUserId ?? undefined,
    conversationId: snapshot.conversationId ?? undefined,
    turnIndex: snapshot.turnIndex ?? undefined,
    createdAt: toIso(snapshot.createdAt)!,
  };
}

function mapProjectStorageObject(object: any): ProjectStorageObjectRecord {
  return {
    id: object.id,
    projectId: object.projectId ?? undefined,
    key: object.key,
    kind: object.kind,
    contentBase64: object.contentBase64,
    byteLength: object.byteLength,
    contentHash: object.contentHash,
    createdAt: toIso(object.createdAt)!,
  };
}

function normalizeEnvVarScope(scope: unknown): EnvVarScope {
  return ENV_VAR_SCOPES.includes(scope as EnvVarScope) ? (scope as EnvVarScope) : DEFAULT_ENV_VAR_SCOPE;
}

function mapEnvVar(envVar: any): ProjectEnvironmentRecord {
  return {
    id: envVar.id,
    projectId: envVar.projectId,
    key: envVar.key,
    value: envVar.value,
    // Back-compat: rows read before the column was populated fall back to production.
    scope: normalizeEnvVarScope(envVar.scope),
    createdAt: toIso(envVar.createdAt)!,
    updatedAt: toIso(envVar.updatedAt)!,
  };
}

function mapSecret(secret: any): ProjectSecretRecord {
  return {
    id: secret.id,
    projectId: secret.projectId,
    key: secret.key,
    valueEncrypted: secret.valueEncrypted ?? '',
    createdAt: toIso(secret.createdAt)!,
    updatedAt: toIso(secret.updatedAt)!,
  };
}

function mapProjectCollaborator(collaborator: any): ProjectCollaboratorRecord {
  return {
    id: collaborator.id,
    projectId: collaborator.projectId,
    userId: collaborator.userId,
    roleKey: collaborator.roleKey,
    expiresAt: toIso(collaborator.expiresAt),
    createdAt: toIso(collaborator.createdAt)!,
  };
}

function mapProjectActivity(activity: any): ProjectActivityRecord {
  return {
    id: activity.id,
    projectId: activity.projectId,
    actorUserId: activity.actorUserId ?? undefined,
    action: activity.action,
    metadata: activity.metadata ?? undefined,
    createdAt: toIso(activity.createdAt)!,
  };
}

function mapProjectIdeState(state: any): ProjectIdeStateRecord {
  return {
    projectId: state.projectId,
    state: state.state,
    version: state.version,
    updatedByUserId: state.updatedByUserId ?? undefined,
    updatedAt: toIso(state.updatedAt)!,
    createdAt: toIso(state.createdAt)!,
  };
}

function mapCollaborationPresence(presence: any): CollaborationPresenceRecord {
  return {
    id: presence.id,
    projectId: presence.projectId,
    userId: presence.userId,
    sessionId: presence.sessionId,
    status: presence.status,
    filePath: presence.filePath ?? undefined,
    cursor: presence.cursor ?? undefined,
    selection: presence.selection ?? undefined,
    mode: presence.mode,
    terminalAccess: presence.terminalAccess,
    createdAt: toIso(presence.createdAt)!,
    updatedAt: toIso(presence.updatedAt)!,
  };
}

function mapCollaborationComment(comment: any): CollaborationCommentRecord {
  return {
    id: comment.id,
    projectId: comment.projectId,
    userId: comment.userId,
    filePath: comment.filePath ?? undefined,
    line: comment.line ?? undefined,
    selection: comment.selection ?? undefined,
    body: comment.body,
    resolvedAt: toIso(comment.resolvedAt),
    createdAt: toIso(comment.createdAt)!,
  };
}

function mapProjectShareLink(link: any): ProjectShareLinkRecord {
  return {
    id: link.id,
    projectId: link.projectId,
    tokenHash: link.tokenHash,
    roleKey: link.roleKey,
    expiresAt: toIso(link.expiresAt)!,
    createdByUserId: link.createdByUserId ?? undefined,
    revokedAt: toIso(link.revokedAt),
    createdAt: toIso(link.createdAt)!,
  };
}

function mapChatShare(share: any): ChatShareRecord {
  return {
    id: share.id,
    tokenHash: share.tokenHash,
    conversationId: share.conversationId,
    projectId: share.projectId,
    authorUserId: share.authorUserId,
    title: share.title ?? undefined,
    payload: share.payloadJson,
    allowFork: share.allowFork,
    expiresAt: toIso(share.expiresAt),
    revokedAt: toIso(share.revokedAt),
    createdAt: toIso(share.createdAt)!,
  };
}

function mapAgentPatchProposal(row: any): AgentPatchProposalRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    artifactId: row.artifactId,
    messageId: row.messageId,
    actionId: row.actionId,
    filePath: row.filePath,
    relativePath: row.relativePath,
    originalContent: row.originalContent,
    proposedContent: row.proposedContent,
    hunks: row.hunks,
    status: row.status,
    error: row.error ?? undefined,
    createdAt: toIso(row.createdAt)!,
    updatedAt: toIso(row.updatedAt)!,
  };
}

function mapAgentRepairEvent(row: any): AgentRepairEventRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    messageId: row.messageId ?? undefined,
    artifactId: row.artifactId ?? undefined,
    actionId: row.actionId ?? undefined,
    relativePath: row.relativePath,
    attempt: row.attempt,
    outcome: row.outcome,
    validationError: row.validationError ?? undefined,
    repairError: row.repairError ?? undefined,
    createdAt: toIso(row.createdAt)!,
  };
}

function mapConsensusRecord(row: any): ConsensusRecordSummary {
  return {
    id: row.id,
    runId: row.runId,
    algorithm: row.algorithm,
    threshold: row.threshold,
    outcome: row.outcome,
    agreementScore: row.agreementScore,
    roundCount: row.rounds,
    durationMs: row.durationMs,
    createdAt: toIso(row.createdAt)!,
  };
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function mapClaimVote(value: any): ConsensusClaimVote {
  return {
    claim: typeof value?.claim === 'string' ? value.claim : '',
    type: typeof value?.type === 'string' ? value.type : '',
    supporters: asStringArray(value?.supporters),
    dissenters: asStringArray(value?.dissenters),
    abstainers: asStringArray(value?.abstainers),
    agreementRatio: typeof value?.agreementRatio === 'number' ? value.agreementRatio : 0,
    decision: typeof value?.decision === 'string' ? value.decision : 'inconclusive',
  };
}

function mapConflict(value: any): ConsensusConflict {
  return {
    type: typeof value?.type === 'string' ? value.type : '',
    description: typeof value?.description === 'string' ? value.description : '',
    involvedRoles: asStringArray(value?.involvedRoles),
    severity: typeof value?.severity === 'string' ? value.severity : 'low',
  };
}

function mapConsolidated(value: any): ConsensusConsolidated | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  return {
    summary: typeof value.summary === 'string' ? value.summary : '',
    acceptedRisks: asStringArray(value.acceptedRisks),
    acceptedVerification: asStringArray(value.acceptedVerification),
    acceptedFiles: asStringArray(value.acceptedFiles),
    rejectedClaims: Array.isArray(value.rejectedClaims)
      ? value.rejectedClaims.map((claim: any) => ({
          claim: typeof claim?.claim === 'string' ? claim.claim : '',
          type: typeof claim?.type === 'string' ? claim.type : '',
        }))
      : [],
    perRoleSummaries: Array.isArray(value.perRoleSummaries)
      ? value.perRoleSummaries.map((entry: any) => ({
          roleId: typeof entry?.roleId === 'string' ? entry.roleId : '',
          summary: typeof entry?.summary === 'string' ? entry.summary : '',
          status: typeof entry?.status === 'string' ? entry.status : '',
        }))
      : [],
  };
}

function mapConsensusRecordDetail(row: any): ConsensusRecordDetail {
  return {
    ...mapConsensusRecord(row),
    claimVotes: Array.isArray(row.claimVotes) ? row.claimVotes.map(mapClaimVote) : [],
    conflicts: Array.isArray(row.conflicts) ? row.conflicts.map(mapConflict) : [],
    consolidated: mapConsolidated(row.consolidated),
  };
}

function mapDeployment(deployment: any): DeploymentRecord {
  return {
    id: deployment.id,
    projectId: deployment.projectId,
    workspaceId: deployment.workspaceId ?? undefined,
    provider: deployment.provider,
    environment: deployment.environmentName ?? 'preview',
    status: deployment.status,
    url: deployment.url ?? undefined,
    previewUrl: deployment.previewUrl ?? undefined,
    productionUrl: deployment.productionUrl ?? undefined,
    framework: deployment.framework ?? undefined,
    buildCommand: deployment.buildCommand ?? undefined,
    outputDirectory: deployment.outputDirectory ?? undefined,
    branch: deployment.branch ?? undefined,
    commitSha: deployment.commitSha ?? undefined,
    customDomain: deployment.customDomain ?? undefined,
    logs: Array.isArray(deployment.logs) ? deployment.logs : [],
    metadata: deployment.metadata ?? undefined,
    rolledBackFromId: deployment.rolledBackFromId ?? undefined,
    parentDeploymentId: deployment.parentDeploymentId ?? undefined,
    machineSize: deployment.machineSize ?? undefined,
    lastMeteredAt: toIso(deployment.lastMeteredAt),
    startedAt: toIso(deployment.startedAt),
    finishedAt: toIso(deployment.finishedAt),
    canceledAt: toIso(deployment.canceledAt),
    createdAt: toIso(deployment.createdAt)!,
    updatedAt: toIso(deployment.updatedAt),
  };
}

function mapReleaseManifest(row: any): ReleaseManifestRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    deploymentId: row.deploymentId,
    environment: row.environment,
    version: row.version,
    provider: row.provider,
    artifactKind: row.artifactKind,
    artifactRef: row.artifactRef,
    artifactDigest: row.artifactDigest,
    storeGeneration: row.storeGeneration ?? undefined,
    configDigest: row.configDigest ?? undefined,
    dbMigrationPoint: row.dbMigrationPoint ?? undefined,
    createdAt: toIso(row.createdAt)!,
  };
}

function mapSupportTicket(ticket: any): SupportTicketRecord {
  /*
   * assigneeUserId / firstResponseAt live in the metadata JSON blob (like
   * latestAdminResponse) rather than dedicated columns, so the admin triage
   * fields ship without a schema migration.
   */
  const metadata = (ticket.metadata ?? {}) as Record<string, unknown>;

  return {
    id: ticket.id,
    organizationId: ticket.organizationId,
    userId: ticket.userId,
    subject: ticket.subject,
    status: ticket.status,
    category: typeof ticket.metadata?.category === 'string' ? ticket.metadata.category : undefined,
    createdAt: toIso(ticket.createdAt)!,
    assigneeUserId: typeof metadata.assigneeUserId === 'string' ? metadata.assigneeUserId : undefined,
    firstResponseAt: typeof metadata.firstResponseAt === 'string' ? metadata.firstResponseAt : undefined,
  };
}

function mapTicketMessage(message: any): TicketMessageRecord {
  return {
    id: message.id,
    ticketId: message.ticketId,
    authorType: message.authorType,
    authorUserId: message.authorUserId ?? undefined,
    body: message.body,
    createdAt: toIso(message.createdAt)!,
  };
}

function mapFeatureFlag(flag: any): FeatureFlagRecord {
  const rawRollout = flag.rules?.rolloutPercent;

  const rolloutPercent =
    typeof rawRollout === 'number' && Number.isFinite(rawRollout)
      ? Math.max(0, Math.min(100, Math.round(rawRollout)))
      : undefined;

  return {
    id: flag.id,
    organizationId: flag.organizationId ?? undefined,
    key: flag.key,
    enabled: flag.enabled,
    rolloutPercent,
  };
}

function mapSecurityEventResolution(row: any): SecurityEventResolutionRecord {
  return {
    id: row.id,
    auditLogId: row.auditLogId,
    resolved: row.resolved,
    note: row.note ?? undefined,
    resolvedByUserId: row.resolvedByUserId ?? undefined,
    resolvedAt: toIso(row.resolvedAt)!,
    createdAt: toIso(row.createdAt)!,
  };
}

function mapAbuseEvent(event: any): AbuseEventRecord {
  const metadata = (event.metadata as Record<string, unknown> | null) ?? {};
  return {
    id: event.id,
    organizationId: event.organizationId ?? undefined,
    userId: event.userId ?? undefined,
    type: event.type,
    severity: event.severity,
    createdAt: toIso(event.createdAt)!,
    resolved: typeof metadata.resolved === 'boolean' ? (metadata.resolved as boolean) : undefined,
    disposition: typeof metadata.disposition === 'string' ? (metadata.disposition as string) : undefined,
    resolvedAt: typeof metadata.resolvedAt === 'string' ? (metadata.resolvedAt as string) : undefined,
  };
}

function mapIntegrationFeatureRequest(request: any): IntegrationFeatureRequestRecord {
  return {
    id: request.id,
    userId: request.userId,
    organizationId: request.organizationId ?? undefined,
    integrationName: request.integrationName,
    useCaseDescription: request.useCaseDescription,
    status: request.status,
    createdAt: toIso(request.createdAt)!,
  };
}

function mapAiMessageFeedback(feedback: any): AiMessageFeedbackRecord {
  return {
    id: feedback.id,
    userId: feedback.userId,
    messageId: feedback.messageId,
    chatId: feedback.chatId ?? undefined,
    vote: feedback.vote as AiMessageFeedbackVote,
    createdAt: toIso(feedback.createdAt)!,
    updatedAt: toIso(feedback.updatedAt)!,
  };
}

function mapSystemSetting(setting: any): SystemSettingRecord {
  return { key: setting.key, value: setting.value, updatedAt: toIso(setting.updatedAt)! };
}

function mapEnterpriseSettings(settings: any): EnterpriseSettingsRecord {
  return {
    organizationId: settings.organizationId,
    ipAllowlist: settings.ipAllowlist,
    sessionDurationMinutes: settings.sessionDurationMinutes,
    requireMfaForAdmins: settings.requireMfaForAdmins,
    dataRetentionDays: settings.dataRetentionDays,
    legalHoldEnabled: settings.legalHoldEnabled,
    ssoEnforced: settings.ssoEnforced ?? false,
    ssoEnforcedAt: toIso(settings.ssoEnforcedAt) ?? null,
    updatedAt: toIso(settings.updatedAt)!,
  };
}

function mapDomainVerification(domain: any): DomainVerificationRecord {
  return {
    id: domain.id,
    organizationId: domain.organizationId,
    domain: domain.domain,
    verificationToken: domain.verificationToken,
    verifiedAt: toIso(domain.verifiedAt),
    redirectWww: domain.redirectWww ?? true,
    wildcardEnabled: domain.wildcardEnabled ?? false,
    sslStatus: domain.sslStatus ?? 'pending_dns',
    createdAt: toIso(domain.createdAt)!,
  };
}

function mapSsoConfig(config: any): SsoConfigRecord {
  return {
    id: config.id,
    organizationId: config.organizationId,
    type: config.type,
    enabled: config.enabled,
    encryptedConfig: config.encryptedConfig,
    createdAt: toIso(config.createdAt)!,
    updatedAt: toIso(config.updatedAt)!,
  };
}

function mapScimToken(token: any): ScimTokenRecord {
  return {
    id: token.id,
    organizationId: token.organizationId,
    name: token.name,
    tokenHash: token.tokenHash,
    createdAt: toIso(token.createdAt)!,
    lastUsedAt: toIso(token.lastUsedAt),
  };
}

function mapCustomRole(role: any): CustomRoleRecord {
  return {
    id: role.id,
    organizationId: role.organizationId,
    key: role.key,
    name: role.name,
    permissions: role.permissions,
    createdAt: toIso(role.createdAt)!,
  };
}

function mapSiemWebhook(webhook: any): SiemWebhookRecord {
  return {
    id: webhook.id,
    organizationId: webhook.organizationId,
    url: webhook.url,
    secretHash: webhook.secretHash,
    secretCiphertext: webhook.secretCiphertext,
    enabled: webhook.enabled,
    lastDeliveredAt: toIso(webhook.lastDeliveredAt),
    lastDeliveredId: webhook.lastDeliveredId ?? undefined,
    createdAt: toIso(webhook.createdAt)!,
  };
}

function mapApiKey(key: any): ApiKeyRecord {
  return {
    id: key.id,
    organizationId: key.organizationId ?? undefined,
    userId: key.userId ?? undefined,
    name: key.name,
    keyHash: key.keyHash,
    keyPrefix: key.keyPrefix ?? undefined,
    scopes: ((key.scopes ?? []) as string[]).filter((scope): scope is ApiKeyScope =>
      API_KEY_SCOPES.includes(scope as ApiKeyScope),
    ),
    lastUsedAt: toIso(key.lastUsedAt),
    expiresAt: toIso(key.expiresAt),
    createdAt: toIso(key.createdAt)!,
  };
}

function mapOrganizationInvite(invite: any): OrganizationInviteRecord {
  return {
    id: invite.id,
    organizationId: invite.organizationId,
    email: invite.email,
    roleKey: invite.role?.key ?? 'member',
    tokenHash: invite.tokenHash,
    expiresAt: toIso(invite.expiresAt)!,
    acceptedAt: toIso(invite.acceptedAt),
    createdAt: toIso(invite.createdAt)!,
  };
}

function mapOAuthConnection(connection: any): OAuthConnectionRecord {
  return {
    id: connection.id,
    userId: connection.userId,
    provider: connection.provider,
    externalId: connection.externalId,
    accessHash: connection.accessHash,
    refreshHash: connection.refreshHash ?? undefined,
    createdAt: toIso(connection.createdAt)!,
  };
}

function mapUserConnection(connection: any): UserConnectionRecord {
  return {
    id: connection.id,
    userId: connection.userId,
    provider: connection.provider,
    externalAccountId: connection.externalAccountId,
    externalAccountLabel: connection.externalAccountLabel,
    accessTokenEncrypted: connection.accessTokenEncrypted ?? undefined,
    refreshTokenEncrypted: connection.refreshTokenEncrypted ?? undefined,
    apiKeyFieldsEncrypted: (connection.apiKeyFieldsEncrypted as Record<string, string> | undefined) ?? undefined,
    scopes: connection.scopes ?? [],
    tokenExpiresAt: toIso(connection.tokenExpiresAt),
    status: connection.status as UserConnectionStatus,
    lastUsedAt: toIso(connection.lastUsedAt),
    forAgentUse: connection.forAgentUse,
    oauthAppSource: connection.oauthAppSource as 'e_code_default' | 'org_override',
    oauthAppOverrideId: connection.oauthAppOverrideId ?? undefined,
    createdByUserId: connection.createdByUserId,
    createdAt: toIso(connection.createdAt)!,
    updatedAt: toIso(connection.updatedAt)!,
    revokedAt: toIso(connection.revokedAt),
  };
}

function mapProjectConnectionLink(link: any): ProjectConnectionLinkRecord {
  return {
    id: link.id,
    projectId: link.projectId,
    userConnectionId: link.userConnectionId,
    linkedByUserId: link.linkedByUserId,
    linkedAt: toIso(link.linkedAt)!,
    unlinkedAt: toIso(link.unlinkedAt),
  };
}

function mapNotification(notification: any): NotificationRecord {
  return {
    id: notification.id,
    userId: notification.userId,
    category: notification.category,
    title: notification.title,
    body: notification.body ?? undefined,
    messageKey: notification.messageKey ?? undefined,
    messageParams: (notification.messageParams as Record<string, unknown> | null) ?? undefined,
    linkUrl: notification.linkUrl ?? undefined,
    metadata: (notification.metadata as Record<string, unknown> | null) ?? undefined,
    readAt: toIso(notification.readAt),
    createdAt: toIso(notification.createdAt)!,
  };
}

function mapReconnectionAlert(alert: any): ReconnectionAlertRecord {
  return {
    id: alert.id,
    userConnectionId: alert.userConnectionId,
    reason: alert.reason,
    detectedAt: toIso(alert.detectedAt)!,
    resolvedAt: toIso(alert.resolvedAt),
    notifiedAt: toIso(alert.notifiedAt),
    provider: alert.userConnection?.provider ?? '',
    externalAccountLabel: alert.userConnection?.externalAccountLabel ?? '',
  };
}

function mapAiConversation(conversation: any): AiConversationRecord {
  return {
    id: conversation.id,
    projectId: conversation.projectId ?? undefined,
    userId: conversation.userId,
    title: conversation.title ?? undefined,
    createdAt: toIso(conversation.createdAt)!,
  };
}

function mapAiMessage(message: any): AiMessageRecord {
  return {
    id: message.id,
    conversationId: message.conversationId,
    role: message.role,
    content: message.content,
    ...(message.terminalReceipt ? { terminalReceipt: message.terminalReceipt } : {}),
    createdAt: toIso(message.createdAt)!,
  };
}

function mapAiToolCall(toolCall: any): AiToolCallRecord {
  return {
    id: toolCall.id,
    messageId: toolCall.messageId,
    name: toolCall.name,
    input: toolCall.input ?? undefined,
    output: toolCall.output ?? undefined,
    createdAt: toIso(toolCall.createdAt)!,
  };
}

function mapAiTokenUsage(usage: any): AiTokenUsageRecord {
  return {
    id: usage.id,
    messageId: usage.messageId,
    provider: usage.provider,
    model: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    estimatedCostCents: usage.estimatedCostCents,
    createdAt: toIso(usage.createdAt)!,
  };
}

function mapAiCostLedger(cost: any): AiCostLedgerRecord {
  return {
    id: cost.id,
    organizationId: cost.organizationId,
    projectId: cost.projectId ?? undefined,
    conversationId: cost.conversationId ?? undefined,
    messageId: cost.messageId ?? undefined,
    provider: cost.provider,
    model: cost.model,
    inputTokens: cost.inputTokens,
    outputTokens: cost.outputTokens,
    costCents: cost.costCents,
    reason: cost.reason,
    source: cost.source ?? 'declared',
    createdAt: toIso(cost.createdAt)!,
  };
}

function mapCreditWallet(wallet: any): CreditWalletRecord {
  return {
    id: wallet.id,
    organizationId: wallet.organizationId,
    balanceCents: wallet.balanceCents,
    currency: wallet.currency,
    budgetCapCents: wallet.budgetCapCents ?? undefined,
    serviceShutdownCents: wallet.serviceShutdownCents ?? undefined,
    autoTopupCents: wallet.autoTopupCents ?? undefined,
    lastSpendAlertPct: wallet.lastSpendAlertPct ?? undefined,
    lastSpendAlertPeriodStart: toIso(wallet.lastSpendAlertPeriodStart),
    createdAt: toIso(wallet.createdAt)!,
    updatedAt: toIso(wallet.updatedAt)!,
  };
}

function mapCreditPack(pack: any): CreditPackRecord {
  return {
    id: pack.id,
    organizationId: pack.organizationId,
    purchasedCents: pack.purchasedCents,
    remainingCents: pack.remainingCents,
    expiresAt: toIso(pack.expiresAt)!,
    stripePaymentIntentId: pack.stripePaymentIntentId ?? undefined,
    createdAt: toIso(pack.createdAt)!,
  };
}

function mapCreditLedger(entry: any): CreditLedgerRecord {
  return {
    id: entry.id,
    walletId: entry.walletId,
    organizationId: entry.organizationId,
    deltaCents: entry.deltaCents,
    kind: entry.kind,
    reason: entry.reason,
    checkpointId: entry.checkpointId ?? undefined,
    expiresAt: toIso(entry.expiresAt) ?? undefined,
    metadata: entry.metadata ?? undefined,
    createdAt: toIso(entry.createdAt)!,
  };
}

function mapAgentCheckpoint(checkpoint: any): AgentCheckpointRecord {
  return {
    id: checkpoint.id,
    organizationId: checkpoint.organizationId,
    userId: checkpoint.userId ?? undefined,
    projectId: checkpoint.projectId ?? undefined,
    conversationId: checkpoint.conversationId ?? undefined,
    runId: checkpoint.runId ?? undefined,
    status: checkpoint.status,
    highPowerModel: checkpoint.highPowerModel,
    extendedThinking: checkpoint.extendedThinking,
    buildTier: checkpoint.buildTier,
    turboMode: checkpoint.turboMode,
    inputTokens: checkpoint.inputTokens,
    outputTokens: checkpoint.outputTokens,
    wallMs: checkpoint.wallMs,
    computeCents: checkpoint.computeCents,
    rawProviderCents: checkpoint.rawProviderCents,
    creditCents: checkpoint.creditCents,
    startedAt: toIso(checkpoint.startedAt)!,
    completedAt: toIso(checkpoint.completedAt) ?? undefined,
  };
}

function mapProviderConfig(config: any): ProviderConfigRecord {
  return {
    id: config.id,
    provider: config.provider,
    displayName: config.displayName,
    enabled: config.enabled,
    apiKeySecret: config.apiKeySecret ?? undefined,
    apiKeyEnc: config.apiKeyEnc ?? undefined,
    baseUrl: config.baseUrl ?? undefined,
    byokAllowed: config.byokAllowed,
    createdAt: toIso(config.createdAt)!,
    updatedAt: toIso(config.updatedAt)!,
  };
}

function mapModelConfig(config: any): ModelConfigRecord {
  return {
    id: config.id,
    providerConfigId: config.providerConfigId,
    provider: config.providerConfig?.provider ?? undefined,
    modelId: config.modelId,
    displayName: config.displayName,
    enabled: config.enabled,
    enabledPlans: Array.isArray(config.enabledPlans) ? config.enabledPlans : [],
    isHighPower: config.isHighPower,
    supportsThinking: config.supportsThinking,
    inputCentsPerM: config.inputCentsPerM,
    outputCentsPerM: config.outputCentsPerM,
    contextWindow: config.contextWindow,
    createdAt: toIso(config.createdAt)!,
    updatedAt: toIso(config.updatedAt)!,
  };
}

function mapBillingCustomer(customer: any): BillingCustomerRecord {
  return {
    id: customer.id,
    organizationId: customer.organizationId,
    provider: customer.provider,
    externalId: customer.externalId,
    createdAt: toIso(customer.createdAt)!,
  };
}

function mapBillingPlan(plan: any): BillingPlanRecord {
  return {
    id: plan.id,
    key: plan.key,
    name: plan.name,
    monthlyCents: plan.monthlyCents,
    limits: plan.limits ?? {},
    stripeProductId: plan.stripeProductId ?? undefined,
    stripePriceId: plan.stripePriceId ?? undefined,
    stripePriceMonthlyId: plan.stripePriceMonthlyId ?? undefined,
    stripePriceAnnualId: plan.stripePriceAnnualId ?? undefined,
  };
}

function mapSubscription(subscription: any): SubscriptionRecord {
  return {
    id: subscription.id,
    organizationId: subscription.organizationId,
    planId: subscription.planId,
    planKey: subscription.plan?.key ?? 'free',
    externalId: subscription.externalId ?? undefined,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    trialEndsAt: toIso(subscription.trialEndsAt),
    currentPeriodStart: toIso(subscription.currentPeriodStart),
    currentPeriodEnd: toIso(subscription.currentPeriodEnd),
    createdAt: toIso(subscription.createdAt)!,
    updatedAt: toIso(subscription.updatedAt),
    lastStripeEventAt: toIso(subscription.lastStripeEventAt),
  };
}

function mapUsageEvent(event: any): UsageEventRecord {
  return {
    id: event.id,
    organizationId: event.organizationId,
    userId: event.userId ?? undefined,
    type: event.type,
    quantity: event.quantity,
    metadata: event.metadata ?? undefined,
    createdAt: toIso(event.createdAt)!,
  };
}

function mapQuotaOverride(override: any): QuotaOverrideRecord {
  return {
    id: override.id,
    organizationId: override.organizationId,
    key: override.key,
    limit: override.limit,
    reason: override.reason,
    createdByUserId: override.createdByUserId ?? undefined,
    expiresAt: toIso(override.expiresAt),
    createdAt: toIso(override.createdAt)!,
  };
}

function mapStripeEvent(event: any): StripeEventRecord {
  return {
    id: event.id,
    organizationId: event.organizationId ?? undefined,
    type: event.type,
    processedAt: toIso(event.processedAt)!,
    payload: event.payload,
  };
}

function mapStripeWebhookFailure(failure: any): StripeWebhookFailureRecord {
  return {
    id: failure.id,
    eventId: failure.eventId,
    type: failure.type,
    payload: failure.payload,
    attempts: failure.attempts,
    lastError: failure.lastError,
    failedAt: toIso(failure.failedAt)!,
    resolvedAt: toIso(failure.resolvedAt),
  };
}

function mapEmailDeliveryEvent(event: any): EmailDeliveryEventRecord {
  return {
    id: event.id,
    provider: event.provider,
    providerEventId: event.providerEventId,
    type: event.type,
    email: event.email,
    emailMessageId: event.emailMessageId ?? undefined,
    subject: event.subject ?? undefined,
    fromAddress: event.fromAddress ?? undefined,
    payload: event.payload,
    receivedAt: toIso(event.receivedAt)!,
  };
}
