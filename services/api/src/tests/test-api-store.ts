import {
  bindTranscriptTerminal,
  readTranscriptTerminal,
  terminalSnapshotDecision,
  type TranscriptTerminal,
} from '../transcript-terminal.js';
import { decisionEcritureMessage } from '../message-ne-raccourcit-pas.js';
import { matchesExplicitExtensionPolicy } from '../explicit-budget-extension-policy.js';
import {
  extensionPermit,
  stableExtensionApproval,
  explicitBudgetSnapshotDigest,
} from '../explicit-budget-extension.js';
import { redactAuditMetadata, type AuditEvent } from '@vibecore/audit';
import { hashToken } from '@vibecore/auth';
import {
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
import { rolePermissions, type PermissionKey } from '@vibecore/rbac';
import { appPublicEnglish } from '../app-public-copy.js';
import {
  CLEARED_LOCKOUT,
  nextStateOnFailure,
  type LoginLockoutState,
  type LoginThrottleConfig,
} from '../login-throttle.js';
import { isSessionIdleExpired, sessionIdleTimeoutMs } from '../session-idle.js';
import {
  passwordEvidenceActions,
  accountLinkIntervalSeconds,
  type AccountLinkInput,
  creditPackConflict,
  creditPackPurchaseKeys,
  validateCreditPackReceipt,
  type StripeCreditPackPurchase,
  DEFAULT_ENV_VAR_SCOPE,
  projectSnapshotManifest,
} from '../store.js';
import type {
  EnvVarScope,
  AbuseEventRecord,
  SecurityEventResolutionRecord,
  AgentPatchProposalRecord,
  AgentPatchProposalStatus,
  AgentRepairEventRecord,
  AgentRepairOutcome,
  ConsensusRecordSummary,
  ConsensusRecordDetail,
  ConsensusClaimVote,
  ConsensusConflict,
  ConsensusConsolidated,
  ContactRequestRecord,
  ApiKeyRecord,
  ApiKeyScope,
  ApiStore,
  AiCostLedgerRecord,
  AiConversationRecord,
  AiMessageRecord,
  IntegrationFeatureRequestRecord,
  AiMessageFeedbackRecord,
  AiMessageFeedbackVote,
  NotificationRecord,
  AiTokenUsageRecord,
  AiToolCallRecord,
  AgentCheckpointRecord,
  UserSpendLimitRecord,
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
  ProjectConnectionLinkRecord,
  ReconnectionAlertRecord,
  UserConnectionRecord,
  UserConnectionStatus,
  OrganizationInviteRecord,
  OrganizationRecord,
  ProjectActivityListOptions,
  ProjectActivityRecord,
  ProjectCollaboratorRecord,
  ProjectEnvironmentRecord,
  ProjectIdeStateRecord,
  ProjectRecord,
  ProjectSecretRecord,
  ProjectShareLinkRecord,
  ChatShareRecord,
  ProjectStorageObjectRecord,
  DatabaseInstanceRecord,
  DatabaseProvisioningReconciliation,
  DatabaseSnapshotRecord,
  DatabaseRestoreRecord,
  GalleryListingRecord,
  ProjectTemplateRecord,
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
} from '../store.js';

function id(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function now() {
  return new Date().toISOString();
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export class TestApiStore implements ApiStore {
  readonly users = new Map<string, UserRecord>();
  readonly sessions = new Map<string, SessionRecord>();
  readonly organizations = new Map<string, OrganizationRecord>();
  readonly memberships = new Map<string, MembershipRecord>();
  readonly projects = new Map<string, ProjectRecord>();
  readonly workspaces = new Map<string, WorkspaceRecord>();
  readonly snapshots = new Map<string, SnapshotRecord>();
  readonly projectStorageObjects = new Map<string, ProjectStorageObjectRecord>();
  readonly databaseInstances = new Map<string, DatabaseInstanceRecord>();
  readonly databaseSnapshots = new Map<string, DatabaseSnapshotRecord>();
  readonly databaseRestores = new Map<string, DatabaseRestoreRecord>();
  readonly projectEnvVars = new Map<string, ProjectEnvironmentRecord>();
  readonly projectSecrets = new Map<string, ProjectSecretRecord>();
  readonly projectCollaborators = new Map<string, ProjectCollaboratorRecord>();
  readonly projectActivity = new Map<string, ProjectActivityRecord>();
  readonly projectIdeStates = new Map<string, ProjectIdeStateRecord>();
  readonly workspaceIdeStates = new Map<string, WorkspaceIdeStateRecord>();
  readonly collaborationPresence = new Map<string, CollaborationPresenceRecord>();
  readonly collaborationComments = new Map<string, CollaborationCommentRecord>();
  readonly projectShareLinks = new Map<string, ProjectShareLinkRecord>();
  readonly chatShares = new Map<string, ChatShareRecord>();
  readonly agentPatchProposals = new Map<string, AgentPatchProposalRecord>();
  readonly projectTemplates = new Map<string, ProjectTemplateRecord>();
  readonly deployments = new Map<string, DeploymentRecord>();
  readonly supportTickets = new Map<string, SupportTicketRecord>();
  readonly ticketMessages: TicketMessageRecord[] = [];
  readonly featureFlags = new Map<string, FeatureFlagRecord>();
  readonly abuseEvents = new Map<string, AbuseEventRecord>();
  readonly securityEventResolutions = new Map<string, SecurityEventResolutionRecord>();
  readonly integrationFeatureRequests = new Map<string, IntegrationFeatureRequestRecord>();

  // Keyed `${userId}:${messageId}` — mirrors the prisma @@unique([userId, messageId]).
  readonly aiMessageFeedback = new Map<string, AiMessageFeedbackRecord>();
  readonly systemSettings = new Map<string, SystemSettingRecord>();
  readonly emailVerifications = new Map<
    string,
    { userId: string; tokenHash: string; createdAt: string; expiresAt: string; usedAt?: string; email?: string }
  >();
  readonly passwordResets = new Map<
    string,
    { userId: string; tokenHash: string; createdAt: string; expiresAt: string; usedAt?: string }
  >();
  readonly recoveryCodes = new Map<string, RecoveryCodeRecord>();
  readonly enterpriseSettings = new Map<string, EnterpriseSettingsRecord>();
  readonly domainVerifications = new Map<string, DomainVerificationRecord>();
  readonly ssoConfigs = new Map<string, SsoConfigRecord>();
  readonly scimTokens = new Map<string, ScimTokenRecord>();
  readonly customRoles = new Map<string, CustomRoleRecord>();
  readonly siemWebhooks = new Map<string, SiemWebhookRecord>();
  readonly apiKeys = new Map<string, ApiKeyRecord>();
  readonly organizationInvites = new Map<string, OrganizationInviteRecord>();
  readonly oauthConnections = new Map<string, OAuthConnectionRecord>();
  readonly userConnections = new Map<string, UserConnectionRecord>();
  readonly projectConnectionLinks = new Map<string, ProjectConnectionLinkRecord>();
  readonly reconnectionAlerts = new Map<string, ReconnectionAlertRecord>();
  readonly notifications = new Map<string, NotificationRecord>();
  readonly aiConversations = new Map<string, AiConversationRecord>();
  readonly aiMessages = new Map<string, AiMessageRecord>();
  readonly aiToolCalls = new Map<string, AiToolCallRecord>();
  readonly aiTokenUsages = new Map<string, AiTokenUsageRecord>();
  readonly providerRequestMetrics: Array<{
    provider: string;
    model: string | null;
    latencyMs: number;
    errored: boolean;
    statusCode: number | null;
    source: string | null;
    createdAt: string;
  }> = [];
  readonly aiCostLedger = new Map<string, AiCostLedgerRecord>();
  readonly creditWallets = new Map<string, CreditWalletRecord>();
  readonly creditLedger = new Map<string, CreditLedgerRecord>();
  readonly creditPacks = new Map<string, CreditPackRecord>();
  readonly agentCheckpoints = new Map<string, AgentCheckpointRecord>();
  readonly userSpendLimits = new Map<string, UserSpendLimitRecord>();
  readonly providerConfigs = new Map<string, ProviderConfigRecord>();
  readonly modelConfigs = new Map<string, ModelConfigRecord>();
  readonly billingCustomers = new Map<string, BillingCustomerRecord>();
  readonly billingPlans = new Map<PlanKey, BillingPlanRecord>();
  readonly subscriptions = new Map<string, SubscriptionRecord>();
  readonly usageEvents = new Map<string, UsageEventRecord>();
  readonly quotaOverrides = new Map<string, QuotaOverrideRecord>();
  readonly stripeEvents = new Map<string, StripeEventRecord>();
  readonly emailDeliveryEvents: EmailDeliveryEventRecord[] = [];
  readonly auditLogs: Array<AuditEvent & { id: string; createdAt: string }> = [];
  readonly adminAuditLogs: AdminAuditLogRecord[] = [];

  async ping(): Promise<void> {
    // In-memory store is always reachable.
  }

  /**
   * Chaîne de promesses PAR CLÉ — reflète fidèlement
   * `pg_advisory_xact_lock(hashtext(key))` de PrismaApiStore : deux sections
   * critiques de même clé ne s'entrelacent jamais.
   *
   * L'implémentation précédente exécutait `fn()` directement. Dans la boucle
   * d'événements Node, deux requêtes concurrentes s'entrelacent à CHAQUE `await`,
   * si bien qu'un test « concurrent » lisait deux fois « 0 publication active »
   * et validait un comportement que la production n'a pas. Sérialiser ici rend le
   * test concurrent significatif.
   */
  readonly #mutationChains = new Map<string, Promise<unknown>>();

  async withSerializedMutation<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#mutationChains.get(key) ?? Promise.resolve();

    /*
     * On chaîne sur l'issue (succès OU échec) du précédent : une section qui
     * échoue doit quand même relâcher le verrou.
     */
    const run = previous.then(fn, fn);
    this.#mutationChains.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );

    return run;
  }

  async createUser(input: {
    email: string;
    name?: string;
    passwordHash: string;
    platformAdmin?: boolean;
    language?: string;
  }) {
    const user = {
      id: id('user'),
      email: input.email.toLowerCase(),
      name: input.name,
      passwordHash: input.passwordHash,
      platformAdmin: input.platformAdmin,
      language: input.language,
      createdAt: now(),
    };
    this.users.set(user.id, user);

    return user;
  }

  async updateUser(input: {
    userId: string;
    email?: string;
    name?: string;
    passwordHash?: string;
    emailVerifiedAt?: string;
    mfaEnabled?: boolean;
    mfaSecretEncrypted?: string;
    platformAdmin?: boolean;
    language?: string | null;
    timezone?: string | null;
    preferences?: Record<string, unknown> | null;
  }) {
    const user = this.users.get(input.userId);

    if (!user) {
      throw Object.assign(new Error('User not found'), { statusCode: 404, code: 'USER_NOT_FOUND' });
    }

    Object.assign(user, {
      email: input.email?.toLowerCase() ?? user.email,
      name: input.name ?? user.name,
      passwordHash: input.passwordHash ?? user.passwordHash,
      emailVerifiedAt: input.emailVerifiedAt ?? user.emailVerifiedAt,
      mfaEnabled: input.mfaEnabled ?? user.mfaEnabled,
      mfaSecretEncrypted: input.mfaSecretEncrypted ?? user.mfaSecretEncrypted,
      platformAdmin: input.platformAdmin ?? user.platformAdmin,
      language: input.language === undefined ? user.language : (input.language ?? undefined),
      timezone: input.timezone === undefined ? user.timezone : (input.timezone ?? undefined),
      preferences: input.preferences === undefined ? user.preferences : (input.preferences ?? undefined),
    });

    return user;
  }

  async deleteUser(userId: string) {
    const deleted = this.users.delete(userId);

    for (const [tokenHash, session] of this.sessions.entries()) {
      if (session.userId === userId) {
        this.sessions.delete(tokenHash);
      }
    }

    for (const [id, membership] of this.memberships.entries()) {
      if (membership.userId === userId) {
        this.memberships.delete(id);
      }
    }

    return deleted;
  }

  async findUserByEmail(email: string) {
    return [...this.users.values()].find((user) => user.email === email.toLowerCase());
  }

  async findUserById(userId: string) {
    return this.users.get(userId);
  }

  async touchUserActivity(userId: string, nowMs?: number) {
    const user = this.users.get(userId);

    if (!user) {
      return null;
    }

    const at = new Date(Number.isFinite(nowMs) ? (nowMs as number) : Date.now()).toISOString();
    user.lastActiveAt = at;

    return at;
  }

  async listInactiveUserCandidates(input: { cutoffMs: number; take?: number }) {
    const take = Math.max(1, Math.min(input.take ?? 500, 5000));
    return [...this.users.values()]
      .map((user) => ({
        id: user.id,
        email: user.email,
        lastActiveAtMs: new Date(user.lastActiveAt ?? user.createdAt).getTime(),
      }))
      .filter((entry) => Number.isFinite(entry.lastActiveAtMs) && entry.lastActiveAtMs < input.cutoffMs)
      .sort((a, b) => a.lastActiveAtMs - b.lastActiveAtMs)
      .slice(0, take);
  }

  async createSession(input: {
    userId: string;
    token: string;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
    impersonatedBy?: string;
  }) {
    const session = {
      id: id('session'),
      userId: input.userId,
      tokenHash: hashToken(input.token),
      expiresAt: input.expiresAt.toISOString(),
      createdAt: now(),
      lastActiveAt: now() as string | undefined,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      impersonatedBy: input.impersonatedBy,
    };
    this.sessions.set(session.tokenHash, session);

    return session;
  }

  async findSessionByToken(token: string) {
    const session = this.sessions.get(hashToken(token));

    if (!session || session.revokedAt || new Date(session.expiresAt).getTime() < Date.now()) {
      return undefined;
    }

    const lastActiveMs = new Date(session.lastActiveAt ?? session.createdAt).getTime();

    if (isSessionIdleExpired(lastActiveMs, Date.now(), sessionIdleTimeoutMs())) {
      return undefined;
    }

    return session;
  }

  /** Test hook: force touchSession to throw (fail-open-on-write proof). */
  touchSessionShouldThrow = false;

  async touchSession(sessionId: string, nowMs: number, throttleMs = 60_000): Promise<void> {
    if (this.touchSessionShouldThrow) {
      throw new Error('simulated touchSession failure');
    }

    for (const session of this.sessions.values()) {
      if (session.id !== sessionId || session.revokedAt) {
        continue;
      }

      const lastActiveMs = session.lastActiveAt ? new Date(session.lastActiveAt).getTime() : 0;

      if (nowMs - lastActiveMs >= throttleMs) {
        session.lastActiveAt = new Date(nowMs).toISOString();
      }
    }
  }

  async listSessions(userId: string) {
    return [...this.sessions.values()].filter((session) => session.userId === userId && !session.revokedAt);
  }

  async revokeSession(userId: string, sessionId: string) {
    const session = [...this.sessions.values()].find((item) => item.userId === userId && item.id === sessionId);

    if (!session) {
      return false;
    }

    session.revokedAt = now();

    return true;
  }

  async revokeAllSessions(userId: string, exceptSessionId?: string) {
    let revoked = 0;

    for (const session of this.sessions.values()) {
      if (session.userId === userId && session.id !== exceptSessionId && !session.revokedAt) {
        session.revokedAt = now();
        revoked += 1;
      }
    }

    return revoked;
  }

  async markSessionReauthenticated(sessionId: string) {
    const session = [...this.sessions.values()].find((item) => item.id === sessionId);

    if (session) {
      session.lastReauthAt = now();
    }

    return session;
  }

  async issueAccountLink(input: AccountLinkInput) {
    const owner = this.users.get(input.userId);

    if (!owner || owner.email !== input.email || (input.kind === 'verify' && owner.emailVerifiedAt)) {
      return false;
    }

    const records = input.kind === 'verify' ? this.emailVerifications : this.passwordResets;
    const pending = [...records.values()].filter((row) => row.userId === input.userId && !row.usedAt);

    if (
      pending.some(
        (row) =>
          (input.kind === 'reset' || ('email' in row && row.email === input.email)) &&
          Date.parse(row.expiresAt) > Date.now() &&
          Date.parse(row.createdAt) > Date.now() - accountLinkIntervalSeconds * 1000,
      )
    ) {
      return false;
    }

    for (const row of pending) {
      row.usedAt = now();
    }

    const tokenHash = hashToken(input.token);
    const row = { userId: input.userId, tokenHash, createdAt: now(), expiresAt: input.expiresAt.toISOString() };

    if (input.kind === 'verify') {
      this.emailVerifications.set(tokenHash, { ...row, email: input.email });
    } else {
      this.passwordResets.set(tokenHash, row);
    }

    return true;
  }

  async cancelAccountLink(kind: AccountLinkInput['kind'], token: string) {
    const record = (kind === 'verify' ? this.emailVerifications : this.passwordResets).get(hashToken(token));

    if (record && !record.usedAt) {
      record.usedAt = now();
    }
  }

  async consumeEmailVerification(token: string) {
    const record = this.emailVerifications.get(hashToken(token));

    if (!record || record.usedAt || new Date(record.expiresAt).getTime() < Date.now()) {
      return undefined;
    }

    // Mirror prisma-store: a token only verifies the user's CURRENT email.
    if (record.email) {
      const tokenUser = this.users.get(record.userId);

      if (!tokenUser || tokenUser.email.toLowerCase() !== record.email.toLowerCase()) {
        return undefined;
      }
    }

    for (const row of this.emailVerifications.values()) {
      if (row.userId === record.userId && !row.usedAt) {
        row.usedAt = now();
      }
    }

    return this.updateUser({ userId: record.userId, emailVerifiedAt: now() });
  }

  async consumePasswordReset(token: string, passwordHash: string) {
    const record = this.passwordResets.get(hashToken(token));

    if (!record || record.usedAt || new Date(record.expiresAt).getTime() < Date.now()) {
      return undefined;
    }

    for (const row of this.passwordResets.values()) {
      if (row.userId === record.userId && !row.usedAt) {
        row.usedAt = now();
      }
    }

    return this.updateUser({ userId: record.userId, passwordHash });
  }

  async setRecoveryCodes(userId: string, codeHashes: string[]) {
    for (const [idValue, record] of this.recoveryCodes.entries()) {
      if (record.userId === userId) {
        this.recoveryCodes.delete(idValue);
      }
    }

    const records = codeHashes.map((codeHash) => ({ id: id('recovery'), userId, codeHash, createdAt: now() }));

    for (const record of records) {
      this.recoveryCodes.set(record.id, record);
    }

    return records;
  }

  async consumeRecoveryCode(userId: string, codeHash: string) {
    const record = [...this.recoveryCodes.values()].find(
      (item) => item.userId === userId && item.codeHash === codeHash && !item.usedAt,
    );

    if (!record) {
      return false;
    }

    record.usedAt = now();

    return true;
  }

  async countUnusedRecoveryCodes(userId: string) {
    return [...this.recoveryCodes.values()].filter((item) => item.userId === userId && !item.usedAt).length;
  }

  private loginLockouts = new Map<string, LoginLockoutState>();

  /** Test hook: force getLoginLockout/recordFailedLogin to throw (fail-open proof). */
  loginLockoutShouldThrow = false;

  async getLoginLockout(userId: string): Promise<LoginLockoutState | undefined> {
    if (this.loginLockoutShouldThrow) {
      throw new Error('simulated lockout store outage');
    }

    return this.loginLockouts.get(userId);
  }

  async recordFailedLogin(userId: string, nowMs: number, config: LoginThrottleConfig): Promise<LoginLockoutState> {
    if (this.loginLockoutShouldThrow) {
      throw new Error('simulated lockout store outage');
    }

    const next = nextStateOnFailure(this.loginLockouts.get(userId) ?? CLEARED_LOCKOUT, nowMs, config);
    this.loginLockouts.set(userId, next);

    return next;
  }

  async clearLoginLockout(userId: string): Promise<void> {
    this.loginLockouts.delete(userId);
  }

  async createOrganization(input: { name: string; slug: string; ownerUserId: string }) {
    const slug = input.slug || slugify(input.name);

    /*
     * Fidèle à Postgres : Organization.slug est @unique. Sans cette garde, le
     * magasin de test acceptait deux organisations au même slug, et l'erreur 500
     * de l'inscription (UIB-10) ne pouvait rougir dans aucun test.
     */
    if ([...this.organizations.values()].some((existing) => existing.slug === slug)) {
      throw Object.assign(new Error('Unique constraint failed on the fields: (`slug`)'), { code: 'P2002' });
    }

    const org = { id: id('org'), slug, name: input.name, createdAt: now() };
    this.organizations.set(org.id, org);
    await this.addMember({ organizationId: org.id, userId: input.ownerUserId, roleKey: 'owner' });

    return org;
  }

  async listOrganizations(userId: string) {
    const orgIds = [...this.memberships.values()]
      .filter((member) => member.userId === userId)
      .map((member) => member.organizationId);

    return orgIds.map((orgId) => this.organizations.get(orgId)).filter(Boolean) as OrganizationRecord[];
  }

  async getOrganization(id: string) {
    return this.organizations.get(id);
  }

  async setOrganizationBillingEmail(organizationId: string, email: string | null) {
    const organization = this.organizations.get(organizationId);

    if (!organization) {
      throw new Error(`Organization ${organizationId} not found`);
    }

    organization.billingEmail = email ?? undefined;

    return organization;
  }

  async addMember(input: { organizationId: string; userId: string; roleKey: string }) {
    const existing = await this.getMembership(input.userId, input.organizationId);

    if (existing) {
      existing.roleKey = input.roleKey;
      return existing;
    }

    const member = { id: id('member'), ...input };
    this.memberships.set(member.id, member);

    return member;
  }

  async getMembership(userId: string, organizationId: string) {
    return [...this.memberships.values()].find(
      (member) => member.userId === userId && member.organizationId === organizationId,
    );
  }

  async listMembers(organizationId: string) {
    /*
     * Mirror the real store: listMembers joins the user row so userName/userEmail
     * are populated (single-record paths leave them undefined). Callers rely on
     * userEmail (e.g. the invite ALREADY_MEMBER guard).
     */
    return [...this.memberships.values()]
      .filter((member) => member.organizationId === organizationId)
      .map((member) => {
        const user = this.users.get(member.userId);

        return { ...member, userName: user?.name, userEmail: user?.email };
      });
  }

  async removeMember(organizationId: string, userId: string) {
    const membership = await this.getMembership(userId, organizationId);

    if (!membership) {
      return undefined;
    }

    this.memberships.delete(membership.id);

    return membership;
  }

  async createProject(input: {
    id?: string;
    organizationId: string;
    name: string;
    slug: string;
    description?: string;
    sourceType?: ProjectRecord['sourceType'];
    templateName?: string;
    gitRepositoryUrl?: string;
    gitDefaultBranch?: string;
  }) {
    const createdAt = now();

    const project: ProjectRecord = {
      id: input.id ?? id('project'),
      organizationId: input.organizationId,
      name: input.name,
      slug: input.slug || slugify(input.name),
      description: input.description,
      sourceType: input.sourceType ?? 'blank',
      templateName: input.templateName,
      gitRepositoryUrl: input.gitRepositoryUrl,
      gitDefaultBranch: input.gitDefaultBranch,
      persistentVolumeClaim: `pvc-${input.organizationId}-${slugify(input.name)}`,
      createdAt,
      updatedAt: createdAt,
    };
    this.projects.set(project.id, project);

    return project;
  }

  async getProject(id: string) {
    return this.projects.get(id);
  }

  async getProjectBySlugs(input: { organizationSlug: string; projectSlug: string }) {
    const organization = [...this.organizations.values()].find((org) => org.slug === input.organizationSlug);

    if (!organization) {
      return undefined;
    }

    return [...this.projects.values()].find(
      (project) =>
        project.organizationId === organization.id && project.slug === input.projectSlug && !project.deletedAt,
    );
  }

  async updateProject(input: {
    projectId: string;
    name?: string;
    description?: string;
    gitRepositoryUrl?: string;
    gitDefaultBranch?: string;
  }) {
    const project = this.projects.get(input.projectId);

    if (!project) {
      throw Object.assign(new Error('Project not found'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
    }

    Object.assign(project, {
      name: input.name ?? project.name,
      description: input.description ?? project.description,
      gitRepositoryUrl: input.gitRepositoryUrl ?? project.gitRepositoryUrl,
      gitDefaultBranch: input.gitDefaultBranch ?? project.gitDefaultBranch,
      updatedAt: now(),
    });

    return project;
  }

  async updateProjectSettings(input: Parameters<ApiStore['updateProjectSettings']>[0]) {
    const project = this.projects.get(input.projectId);

    if (!project || project.organizationId !== input.organizationId || project.deletedAt) {
      throw Object.assign(new Error('Project not found'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
    }

    if (input.slug !== undefined) {
      await this.renameProjectSlug({ projectId: input.projectId, newSlug: input.slug });
    }

    return this.updateProject(input);
  }

  readonly projectSlugRedirects: Array<{ projectId: string; oldSlug: string; expiresAt: Date }> = [];

  async renameProjectSlug(input: { projectId: string; newSlug: string; redirectTtlDays?: number }) {
    const project = this.projects.get(input.projectId);

    if (!project) {
      throw Object.assign(new Error('Project not found'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
    }

    if (project.slug === input.newSlug) {
      return project;
    }

    const clash = [...this.projects.values()].some(
      (candidate) =>
        candidate.organizationId === project.organizationId &&
        candidate.slug === input.newSlug &&
        candidate.id !== project.id,
    );

    if (clash) {
      throw Object.assign(new Error(appPublicEnglish('PROJECT_SLUG_TAKEN')), {
        statusCode: 409,
        code: 'PROJECT_SLUG_TAKEN',
      });
    }

    const ttlDays = input.redirectTtlDays ?? 30;
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);

    const existing = this.projectSlugRedirects.find(
      (row) => row.projectId === project.id && row.oldSlug === project.slug,
    );

    if (existing) {
      existing.expiresAt = expiresAt;
    } else {
      this.projectSlugRedirects.push({ projectId: project.id, oldSlug: project.slug, expiresAt });
    }

    // Drop a self-redirect if renaming back to a previously-used slug.
    for (let i = this.projectSlugRedirects.length - 1; i >= 0; i -= 1) {
      const row = this.projectSlugRedirects[i];

      if (row.projectId === project.id && row.oldSlug === input.newSlug) {
        this.projectSlugRedirects.splice(i, 1);
      }
    }

    project.slug = input.newSlug;
    project.updatedAt = now();

    return project;
  }

  async resolveProjectSlugRedirect(input: { organizationSlug: string; oldSlug: string; now?: Date }) {
    const organization = [...this.organizations.values()].find((org) => org.slug === input.organizationSlug);

    if (!organization) {
      return undefined;
    }

    const cutoff = input.now ?? new Date();

    const match = this.projectSlugRedirects.find((row) => {
      if (row.oldSlug !== input.oldSlug || row.expiresAt <= cutoff) {
        return false;
      }

      const project = this.projects.get(row.projectId);

      return Boolean(project && !project.deletedAt && project.organizationId === organization.id);
    });

    return match ? this.projects.get(match.projectId) : undefined;
  }

  async listProjects(organizationId: string, options: { includeArchived?: boolean } = {}) {
    return [...this.projects.values()].filter(
      (project) => project.organizationId === organizationId && (options.includeArchived || !project.deletedAt),
    );
  }

  async countProjects(organizationId: string) {
    return (await this.listProjects(organizationId)).length;
  }

  newsletterSubscribers = new Map<string, { email: string; source: string; unsubscribedAt: string | null }>();

  async subscribeNewsletter(input: { email: string; source?: string }) {
    const email = input.email.trim().toLowerCase();
    const existing = this.newsletterSubscribers.get(email);

    this.newsletterSubscribers.set(email, {
      email,
      source: existing?.source ?? input.source ?? 'footer',
      unsubscribedAt: null,
    });

    return { alreadySubscribed: Boolean(existing && !existing.unsubscribedAt) };
  }

  contactRequests = new Map<string, ContactRequestRecord>();

  async createContactRequest(input: {
    email: string;
    name?: string;
    company: string;
    teamSize?: string;
    message: string;
    pagePath?: string;
  }): Promise<ContactRequestRecord> {
    const record: ContactRequestRecord = {
      id: id('contact'),
      email: input.email.trim().toLowerCase(),
      name: input.name,
      company: input.company,
      teamSize: input.teamSize,
      message: input.message,
      pagePath: input.pagePath,
      createdAt: now(),
    };
    this.contactRequests.set(record.id, record);

    return record;
  }

  async softDeleteProject(projectId: string) {
    const project = await this.updateProject({ projectId });
    project.deletedAt = now();
    project.updatedAt = now();

    return project;
  }

  async restoreProject(projectId: string) {
    return this.withSerializedMutation(`project-owner:${projectId}`, async () => {
      const project = await this.updateProject({ projectId });

      if (project.runtimeDeletionPending) {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_DELETION_PENDING')), {
          statusCode: 409,
          code: 'PROJECT_DELETION_PENDING',
        });
      }

      project.deletedAt = undefined;
      project.updatedAt = now();

      return project;
    });
  }

  async prepareProjectDeletion(
    projectId: string,
    expectedOrganizationId: string,
    confirmPending?: (workspaceId: string, pins: string[]) => Promise<boolean>,
  ) {
    return this.withSerializedMutation(`project-owner:${projectId}`, async () => {
      const project = await this.updateProject({ projectId });

      if (project.organizationId !== expectedOrganizationId) {
        throw Object.assign(new Error(appPublicEnglish('WORKSPACE_PROJECT_MISMATCH')), {
          statusCode: 409,
          code: 'WORKSPACE_PROJECT_MISMATCH',
        });
      }

      const workspaces = await this.listWorkspaces(projectId);
      for (const workspace of workspaces) {
        const pins = workspace.runtimeAdmissionRequests ?? [];
        if (!pins.length || (await confirmPending?.(workspace.id, pins))) {
          continue;
        }

        throw Object.assign(new Error(appPublicEnglish('PROJECT_TRANSFER_RUNTIME_UNCONFIRMED')), {
          statusCode: 409,
          code: 'PROJECT_TRANSFER_RUNTIME_UNCONFIRMED',
        });
      }

      for (const workspace of workspaces) {
        workspace.runtimeAdmissionRequests = [];
      }

      project.deletedAt = now();
      project.runtimeDeletionPending = true;

      return project;
    });
  }

  async hardDeleteProject(projectId: string) {
    const project = await this.updateProject({ projectId });
    this.projects.delete(projectId);

    return project;
  }

  async transferProject(input: {
    projectId: string;
    targetOrganizationId: string;
    expectedSourceOrganizationId?: string;
    validateRuntimeOwnership?: (workspaces: WorkspaceRecord[]) => Promise<void>;
  }) {
    return this.withSerializedMutation(`project-owner:${input.projectId}`, async () => {
      const project = await this.updateProject({ projectId: input.projectId });

      if (input.expectedSourceOrganizationId && project.organizationId !== input.expectedSourceOrganizationId) {
        throw Object.assign(new Error(appPublicEnglish('WORKSPACE_PROJECT_MISMATCH')), {
          statusCode: 409,
          code: 'WORKSPACE_PROJECT_MISMATCH',
        });
      }

      if (project.runtimeDeletionPending) {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_DELETION_PENDING')), {
          statusCode: 409,
          code: 'PROJECT_DELETION_PENDING',
        });
      }

      const workspaces = await this.listWorkspaces(input.projectId);

      if (workspaces.some((workspace) => workspace.runtimeAdmissionRequests?.length)) {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_TRANSFER_RUNTIME_UNCONFIRMED')), {
          statusCode: 409,
          code: 'PROJECT_TRANSFER_RUNTIME_UNCONFIRMED',
        });
      }

      await input.validateRuntimeOwnership?.(workspaces);
      project.organizationId = input.targetOrganizationId;
      project.updatedAt = now();

      return project;
    });
  }

  async duplicateProject(input: { projectId: string; name: string; slug: string; organizationId?: string }) {
    const source = this.projects.get(input.projectId);

    if (!source) {
      throw Object.assign(new Error('Project not found'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
    }

    return this.createProject({
      organizationId: input.organizationId ?? source.organizationId,
      name: input.name,
      slug: input.slug,
      description: source.description,
      sourceType: 'duplicate',
      templateName: source.templateName,
      gitRepositoryUrl: source.gitRepositoryUrl,
      gitDefaultBranch: source.gitDefaultBranch,
    });
  }

  async createProjectTemplate(input: {
    sourceProjectId: string;
    organizationId: string;
    name: string;
    description?: string;
  }) {
    const template: ProjectTemplateRecord = { id: id('template'), ...input, createdAt: now() };
    this.projectTemplates.set(template.id, template);

    return template;
  }

  async listProjectTemplates(organizationId: string) {
    return [...this.projectTemplates.values()].filter((template) => template.organizationId === organizationId);
  }

  async upsertProjectEnvVar(input: {
    projectId: string;
    key: string;
    value: string;
    scope?: EnvVarScope;
    expectedValue?: string | null;
  }) {
    // Omitted scope defaults to production (pre-scope back-compat).
    const scope = input.scope ?? DEFAULT_ENV_VAR_SCOPE;
    const key = `${input.projectId}:${input.key}:${scope}`;
    const existing = this.projectEnvVars.get(key);

    if (input.key === 'VIBECORE_PORTS_STATE') {
      if (input.expectedValue === undefined) {
        throw Object.assign(new Error(), { statusCode: 409, code: 'PORTS_STATE_PRECONDITION_REQUIRED' });
      }
      if ((existing?.value ?? null) !== input.expectedValue) {
        throw Object.assign(new Error(), { statusCode: 409, code: 'PORTS_STATE_CONFLICT' });
      }
    }

    if (input.key === 'VIBECORE_DEBUGGER_STATE' && input.expectedValue !== undefined) {
      if (existing?.value === input.value) return existing;
      if ((existing?.value ?? null) !== input.expectedValue) {
        throw Object.assign(new Error(), { statusCode: 409, code: 'DEBUG_STATE_CONFLICT' });
      }
    }

    const envVar: ProjectEnvironmentRecord = {
      id: existing?.id ?? id('env'),
      projectId: input.projectId,
      key: input.key,
      value: input.value,
      scope,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.projectEnvVars.set(key, envVar);

    return envVar;
  }

  async listProjectEnvVars(projectId: string) {
    return [...this.projectEnvVars.values()].filter((envVar) => envVar.projectId === projectId);
  }

  async deleteProjectEnvVar(projectId: string, key: string, scope?: EnvVarScope) {
    const targetScope = scope ?? DEFAULT_ENV_VAR_SCOPE;
    const mapKey = `${projectId}:${key}:${targetScope}`;
    const existing = this.projectEnvVars.get(mapKey);
    this.projectEnvVars.delete(mapKey);

    return existing;
  }

  async upsertProjectSecret(input: { projectId: string; key: string; valueEncrypted: string }) {
    const key = `${input.projectId}:${input.key}`;
    const existing = this.projectSecrets.get(key);

    const secret: ProjectSecretRecord = {
      id: existing?.id ?? id('secret'),
      ...input,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.projectSecrets.set(key, secret);

    return secret;
  }

  async listProjectSecrets(projectId: string) {
    return [...this.projectSecrets.values()]
      .filter((secret) => secret.projectId === projectId)
      .map(({ valueEncrypted: _valueEncrypted, ...safeSecret }) => safeSecret);
  }

  async getProjectSecret(projectId: string, key: string) {
    return this.projectSecrets.get(`${projectId}:${key}`);
  }

  async deleteProjectSecret(projectId: string, key: string) {
    const mapKey = `${projectId}:${key}`;
    const existing = this.projectSecrets.get(mapKey);
    this.projectSecrets.delete(mapKey);

    return existing;
  }

  async addProjectCollaborator(input: { projectId: string; userId: string; roleKey: string; expiresAt?: Date | null }) {
    const expiresAt = input.expiresAt ? input.expiresAt.toISOString() : undefined;

    const existing = [...this.projectCollaborators.values()].find(
      (collaborator) => collaborator.projectId === input.projectId && collaborator.userId === input.userId,
    );

    if (existing) {
      existing.roleKey = input.roleKey;
      existing.expiresAt = expiresAt;

      return existing;
    }

    const collaborator: ProjectCollaboratorRecord = {
      id: id('collab'),
      projectId: input.projectId,
      userId: input.userId,
      roleKey: input.roleKey,
      expiresAt,
      createdAt: now(),
    };
    this.projectCollaborators.set(collaborator.id, collaborator);

    return collaborator;
  }

  async listProjectCollaborators(projectId: string) {
    return [...this.projectCollaborators.values()].filter((collaborator) => collaborator.projectId === projectId);
  }

  async removeProjectCollaborator(input: { projectId: string; userId: string }) {
    const existing = [...this.projectCollaborators.values()].find(
      (collaborator) => collaborator.projectId === input.projectId && collaborator.userId === input.userId,
    );

    if (!existing) {
      return false;
    }

    this.projectCollaborators.delete(existing.id);

    return true;
  }

  async recordProjectActivity(input: {
    projectId: string;
    actorUserId?: string;
    action: string;
    metadata?: Record<string, unknown>;
  }) {
    const activity: ProjectActivityRecord = { id: id('activity'), ...input, createdAt: now() };
    this.projectActivity.set(activity.id, activity);

    return activity;
  }

  async listProjectActivity(projectId: string, options: ProjectActivityListOptions = {}) {
    const limit = options.limit ? Math.min(Math.max(options.limit, 1), 200) : undefined;
    const search = options.search?.trim().toLowerCase();

    const activities = [...this.projectActivity.values()]
      .filter((activity) => activity.projectId === projectId)
      .filter((activity) => !options.action || activity.action === options.action)
      .filter((activity) => !options.actorUserId || activity.actorUserId === options.actorUserId)
      .filter((activity) => !options.since || new Date(activity.createdAt) >= new Date(options.since))
      .filter((activity) => !options.until || new Date(activity.createdAt) <= new Date(options.until))
      .filter(
        (activity) =>
          !search ||
          activity.action.toLowerCase().includes(search) ||
          activity.actorUserId?.toLowerCase().includes(search) ||
          JSON.stringify(activity.metadata ?? {})
            .toLowerCase()
            .includes(search),
      )
      .sort((left, right) => {
        const delta = new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
        return options.order === 'desc' ? -delta : delta;
      });

    return typeof limit === 'number' ? activities.slice(0, limit) : activities;
  }

  async getFirstProjectIdea(projectId: string) {
    const record = await this.getProjectIdeState(projectId);
    return (record?.state as { chat?: { firstProjectIdea?: unknown } } | undefined)?.chat?.firstProjectIdea;
  }

  async getProjectIdeState(projectId: string) {
    return this.projectIdeStates.get(projectId);
  }

  async upsertProjectIdeState(input: { projectId: string; state: unknown; updatedByUserId?: string; expectedVersion?: number | null }) {
    const existing = this.projectIdeStates.get(input.projectId);

    if (input.expectedVersion !== undefined && input.expectedVersion !== (existing?.version ?? null)) {
      throw Object.assign(new Error('IDE_STATE_VERSION_CONFLICT'), { code: 'IDE_STATE_VERSION_CONFLICT' });
    }

    const record: ProjectIdeStateRecord = {
      projectId: input.projectId,
      state: input.state,
      version: existing ? existing.version + 1 : 1,
      updatedByUserId: input.updatedByUserId,
      updatedAt: now(),
      createdAt: existing?.createdAt ?? now(),
    };
    this.projectIdeStates.set(input.projectId, record);

    return record;
  }

  async getWorkspaceIdeState(workspaceId: string) {
    return this.workspaceIdeStates.get(workspaceId);
  }

  async upsertWorkspaceIdeState(input: { workspaceId: string; state: unknown; updatedByUserId?: string }) {
    const existing = this.workspaceIdeStates.get(input.workspaceId);

    const record: WorkspaceIdeStateRecord = {
      workspaceId: input.workspaceId,
      state: input.state,
      version: existing ? existing.version + 1 : 1,
      updatedByUserId: input.updatedByUserId,
      updatedAt: now(),
      createdAt: existing?.createdAt ?? now(),
    };
    this.workspaceIdeStates.set(input.workspaceId, record);

    return record;
  }

  async updateWorkspaceGitRepositoryUrl(input: { workspaceId: string; gitRepositoryUrl: string | null }) {
    const workspace = this.workspaces.get(input.workspaceId);

    if (!workspace) {
      throw Object.assign(new Error('Workspace not found'), { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' });
    }

    const updated: WorkspaceRecord = {
      ...workspace,
      gitRepositoryUrl: input.gitRepositoryUrl ?? undefined,
    };
    this.workspaces.set(workspace.id, updated);

    return updated;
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
    const existing = [...this.collaborationPresence.values()].find(
      (presence) => presence.projectId === input.projectId && presence.sessionId === input.sessionId,
    );

    // Mirror prisma-store: a session belongs to one user; reject cross-user hijack.
    if (existing && existing.userId !== input.userId) {
      throw Object.assign(new Error('Presence session belongs to another user'), {
        statusCode: 403,
        code: 'PRESENCE_FORBIDDEN',
      });
    }

    const record: CollaborationPresenceRecord = {
      id: existing?.id ?? id('presence'),
      projectId: input.projectId,
      userId: input.userId,
      sessionId: input.sessionId,
      status: input.status ?? 'online',
      filePath: input.filePath,
      cursor: input.cursor,
      selection: input.selection,
      mode: input.mode ?? 'editing',
      terminalAccess: input.terminalAccess ?? existing?.terminalAccess ?? false,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.collaborationPresence.set(record.id, record);

    return record;
  }

  async removeCollaborationPresence(projectId: string, sessionId: string) {
    const existing = [...this.collaborationPresence.values()].find(
      (presence) => presence.projectId === projectId && presence.sessionId === sessionId,
    );

    if (!existing) {
      return false;
    }

    this.collaborationPresence.delete(existing.id);

    return true;
  }

  async listCollaborationPresence(projectId: string) {
    return [...this.collaborationPresence.values()].filter((presence) => presence.projectId === projectId);
  }

  async createCollaborationComment(input: {
    projectId: string;
    userId: string;
    filePath?: string;
    line?: number;
    selection?: unknown;
    body: string;
  }) {
    const comment: CollaborationCommentRecord = { id: id('comment'), ...input, createdAt: now() };
    this.collaborationComments.set(comment.id, comment);

    return comment;
  }

  async listCollaborationComments(projectId: string) {
    return [...this.collaborationComments.values()].filter((comment) => comment.projectId === projectId);
  }

  async createProjectShareLink(input: {
    projectId: string;
    tokenHash: string;
    roleKey: ProjectShareLinkRecord['roleKey'];
    expiresAt: Date;
    createdByUserId?: string;
  }) {
    const link: ProjectShareLinkRecord = {
      id: id('share'),
      projectId: input.projectId,
      tokenHash: input.tokenHash,
      roleKey: input.roleKey,
      expiresAt: input.expiresAt.toISOString(),
      createdByUserId: input.createdByUserId,
      createdAt: now(),
    };
    this.projectShareLinks.set(link.id, link);

    return link;
  }

  async listProjectShareLinks(projectId: string) {
    return [...this.projectShareLinks.values()].filter((link) => link.projectId === projectId);
  }

  async findProjectShareLinkByToken(token: string) {
    const tokenHash = hashToken(token);
    const link = [...this.projectShareLinks.values()].find((candidate) => candidate.tokenHash === tokenHash);

    if (!link || link.revokedAt || new Date(link.expiresAt).getTime() < Date.now()) {
      return undefined;
    }

    return link;
  }

  async revokeProjectShareLink(input: { projectId: string; id: string }) {
    const link = this.projectShareLinks.get(input.id);

    if (!link || link.projectId !== input.projectId || link.revokedAt) {
      return false;
    }

    this.projectShareLinks.set(input.id, { ...link, revokedAt: now() });

    return true;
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
    const share: ChatShareRecord = {
      id: id('cshare'),
      tokenHash: input.tokenHash,
      conversationId: input.conversationId,
      projectId: input.projectId,
      authorUserId: input.authorUserId,
      title: input.title,
      payload: input.payload,
      allowFork: input.allowFork ?? false,
      expiresAt: input.expiresAt?.toISOString(),
      createdAt: now(),
    };
    this.chatShares.set(share.tokenHash, share);

    return share;
  }

  async findChatShareByTokenHash(tokenHash: string) {
    const share = this.chatShares.get(tokenHash);

    if (!share || share.revokedAt || (share.expiresAt && new Date(share.expiresAt).getTime() < Date.now())) {
      return undefined;
    }

    return share;
  }

  async listChatShares(projectId: string) {
    return [...this.chatShares.values()].filter((share) => share.projectId === projectId);
  }

  async revokeChatShare(input: { id: string; authorUserId?: string; projectId?: string }) {
    for (const [key, share] of this.chatShares.entries()) {
      if (
        share.id === input.id &&
        !share.revokedAt &&
        (!input.authorUserId || share.authorUserId === input.authorUserId) &&
        (!input.projectId || share.projectId === input.projectId)
      ) {
        this.chatShares.set(key, { ...share, revokedAt: now() });
        return true;
      }
    }

    return false;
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
    const existing = this.agentPatchProposals.get(input.id);

    if (existing && existing.projectId !== input.projectId) {
      throw Object.assign(new Error('Agent patch proposal not found'), {
        statusCode: 404,
        code: 'AGENT_PATCH_PROPOSAL_NOT_FOUND',
      });
    }

    const proposal: AgentPatchProposalRecord = {
      id: input.id,
      projectId: input.projectId,
      artifactId: input.artifactId,
      messageId: input.messageId,
      actionId: input.actionId,
      filePath: input.filePath,
      relativePath: input.relativePath,
      originalContent: existing?.originalContent ?? input.originalContent,
      proposedContent: input.proposedContent,
      hunks: input.hunks,
      status: input.status,
      error: input.error,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.agentPatchProposals.set(input.id, proposal);

    return proposal;
  }

  async listOpenAgentPatchProposals(projectId: string) {
    return [...this.agentPatchProposals.values()]
      .filter((proposal) => proposal.projectId === projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async deleteAgentPatchProposal(projectId: string, id: string) {
    const existing = this.agentPatchProposals.get(id);

    if (!existing || existing.projectId !== projectId) {
      return false;
    }

    this.agentPatchProposals.delete(id);

    return true;
  }

  readonly agentRepairEvents: AgentRepairEventRecord[] = [];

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
    const event: AgentRepairEventRecord = {
      id: id('repair_event'),
      projectId: input.projectId,
      messageId: input.messageId,
      artifactId: input.artifactId,
      actionId: input.actionId,
      relativePath: input.relativePath,
      attempt: input.attempt ?? 1,
      outcome: input.outcome,
      validationError: input.validationError,
      repairError: input.repairError,
      createdAt: now(),
    };
    this.agentRepairEvents.push(event);

    return event;
  }

  async listAgentRepairEvents(projectId: string, options?: { take?: number }) {
    return this.agentRepairEvents
      .filter((event) => event.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.min(Math.max(options?.take ?? 100, 1), 500));
  }

  /**
   * In-memory consensus records keyed by projectId. The real store scopes via
   * AgentRun.projectId; here the fixture stores the projectId directly so tests
   * can assert tenant isolation.
   */
  readonly consensusRecords: (ConsensusRecordSummary & {
    projectId: string;
    claimVotes?: ConsensusClaimVote[];
    conflicts?: ConsensusConflict[];
    consolidated?: ConsensusConsolidated | null;
  })[] = [];

  async listConsensusRecords(projectId: string, options?: { take?: number }) {
    return this.consensusRecords
      .filter((record) => record.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.min(Math.max(options?.take ?? 50, 1), 200))
      .map(({ projectId: _projectId, claimVotes: _cv, conflicts: _cf, consolidated: _cs, ...record }) => record);
  }

  async getConsensusRecordDetail(projectId: string, runId: string): Promise<ConsensusRecordDetail | undefined> {
    const found = this.consensusRecords.find((record) => record.projectId === projectId && record.runId === runId);

    if (!found) {
      return undefined;
    }

    const { projectId: _projectId, claimVotes, conflicts, consolidated, ...summary } = found;

    return {
      ...summary,
      claimVotes: claimVotes ?? [],
      conflicts: conflicts ?? [],
      consolidated: consolidated ?? null,
    };
  }

  readonly projectSkillOverrides = new Map<string, { skillId: string; enabled: boolean; updatedAt: string }>();

  async listProjectSkillOverrides(projectId: string) {
    return [...this.projectSkillOverrides.entries()]
      .filter(([key]) => key.startsWith(`${projectId}:`))
      .map(([, row]) => row);
  }

  async setProjectSkillEnabled(input: { projectId: string; skillId: string; enabled: boolean }) {
    const record = { skillId: input.skillId, enabled: input.enabled, updatedAt: new Date().toISOString() };
    this.projectSkillOverrides.set(`${input.projectId}:${input.skillId}`, record);

    return record;
  }

  readonly installedSkills = new Map<string, InstalledSkillRecord>();

  #installedSkillKey(scope: InstalledSkillScope, scopeId: string, ownerRepo: string) {
    return `${scope}:${scopeId}:${ownerRepo}`;
  }

  async listInstalledSkills(scope: InstalledSkillScope, scopeId: string): Promise<InstalledSkillRecord[]> {
    return [...this.installedSkills.values()]
      .filter((row) => row.scope === scope && row.scopeId === scopeId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async installSkill(input: InstallSkillInput): Promise<{ record: InstalledSkillRecord; created: boolean }> {
    const key = this.#installedSkillKey(input.scope, input.scopeId, input.ownerRepo);
    const existing = this.installedSkills.get(key);

    if (existing) {
      return { record: existing, created: false };
    }

    const now = new Date().toISOString();

    const record: InstalledSkillRecord = {
      id: id('iskill'),
      scope: input.scope,
      scopeId: input.scopeId,
      ownerRepo: input.ownerRepo,
      name: input.name,
      description: input.description,
      instructions: input.instructions,
      homepageUrl: input.homepageUrl ?? null,
      enabled: input.enabled ?? true,
      installedByUserId: input.installedByUserId ?? null,
      createdAt: now,
      updatedAt: now,
      origin: input.origin ?? 'github',
      contentHash: input.contentHash ?? null,
      auditVerdict: input.auditVerdict ?? null,
      auditFindings: input.auditFindings ?? [],
      auditedAt: input.auditedAt ?? null,
      manifestName: input.manifestName ?? null,
      resources: input.resources ?? [],
      revokedAt: null,
      revokedByUserId: null,
      revokeReason: null,
    };

    this.installedSkills.set(key, record);

    return { record, created: true };
  }

  async uninstallSkill(scope: InstalledSkillScope, scopeId: string, ownerRepo: string): Promise<boolean> {
    return this.installedSkills.delete(this.#installedSkillKey(scope, scopeId, ownerRepo));
  }

  async setInstalledSkillEnabled(input: {
    scope: InstalledSkillScope;
    scopeId: string;
    ownerRepo: string;
    enabled: boolean;
  }): Promise<InstalledSkillRecord | undefined> {
    const key = this.#installedSkillKey(input.scope, input.scopeId, input.ownerRepo);
    const existing = this.installedSkills.get(key);

    if (!existing) {
      return undefined;
    }

    // Fail-closed: a revoked or audit-rejected skill can never be enabled.
    if (input.enabled && (existing.revokedAt !== null || existing.auditVerdict === 'rejected')) {
      return existing;
    }

    const updated: InstalledSkillRecord = { ...existing, enabled: input.enabled, updatedAt: new Date().toISOString() };
    this.installedSkills.set(key, updated);

    return updated;
  }

  async revokeSkill(input: {
    scope: InstalledSkillScope;
    scopeId: string;
    ownerRepo: string;
    revokedByUserId?: string | null;
    reason?: string | null;
  }): Promise<InstalledSkillRecord | undefined> {
    const key = this.#installedSkillKey(input.scope, input.scopeId, input.ownerRepo);
    const existing = this.installedSkills.get(key);

    if (!existing) {
      return undefined;
    }

    const updated: InstalledSkillRecord = {
      ...existing,
      enabled: false,
      revokedAt: existing.revokedAt ?? new Date().toISOString(),
      revokedByUserId: input.revokedByUserId ?? existing.revokedByUserId ?? null,
      revokeReason: input.reason ?? existing.revokeReason ?? null,
      updatedAt: new Date().toISOString(),
    };
    this.installedSkills.set(key, updated);

    return updated;
  }

  readonly skillAuditEvents: SkillAuditEventRecord[] = [];

  async recordSkillAudit(input: RecordSkillAuditInput): Promise<SkillAuditEventRecord> {
    const record: SkillAuditEventRecord = {
      id: id('skillaudit'),
      scope: input.scope,
      scopeId: input.scopeId,
      ownerRepo: input.ownerRepo,
      action: input.action,
      verdict: input.verdict ?? null,
      findings: input.findings ?? [],
      contentHash: input.contentHash ?? null,
      actorUserId: input.actorUserId ?? null,
      createdAt: new Date().toISOString(),
    };

    this.skillAuditEvents.push(record);

    return record;
  }

  async listSkillAuditEvents(
    scope: InstalledSkillScope,
    scopeId: string,
    options: { ownerRepo?: string; limit?: number } = {},
  ): Promise<SkillAuditEventRecord[]> {
    return this.skillAuditEvents
      .filter(
        (row) =>
          row.scope === scope && row.scopeId === scopeId && (!options.ownerRepo || row.ownerRepo === options.ownerRepo),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.min(Math.max(options.limit ?? 100, 1), 500));
  }

  async countInstallsByRepo(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};

    for (const row of this.installedSkills.values()) {
      counts[row.ownerRepo] = (counts[row.ownerRepo] ?? 0) + 1;
    }

    return counts;
  }

  async createWorkspace(input: {
    id?: string;
    projectId: string;
    name: string;
    runtimeMode: string;
    environment?: string;
  }) {
    const workspaceId = input.id ?? id('workspace');

    const workspace: WorkspaceRecord = {
      id: workspaceId,
      projectId: input.projectId,
      name: input.name,
      runtimeMode: input.runtimeMode,
      status: 'PENDING',
      gitPath: `.vibecore-workspaces/${workspaceId}`,
      environment: input.environment ?? 'development',
      createdAt: now(),
    };
    this.workspaces.set(workspace.id, workspace);

    return workspace;
  }

  async getWorkspace(id: string) {
    return this.workspaces.get(id);
  }

  async listWorkspaces(projectId: string) {
    return [...this.workspaces.values()].filter((workspace) => workspace.projectId === projectId);
  }

  #orgProjectIds(organizationId: string) {
    return new Set(
      [...this.projects.values()]
        .filter((project) => project.organizationId === organizationId && !project.deletedAt)
        .map((project) => project.id),
    );
  }

  async countActiveWorkspaces(organizationId: string, excludedWorkspaceIds: string[] = []) {
    const projectIds = this.#orgProjectIds(organizationId);
    return [...this.workspaces.values()].filter(
      (workspace) =>
        projectIds.has(workspace.projectId) &&
        !excludedWorkspaceIds.includes(workspace.id) &&
        ['PENDING', 'STARTING', 'RUNNING'].includes(workspace.status),
    ).length;
  }

  async listActiveWorkspaces(organizationId: string) {
    const projectIds = this.#orgProjectIds(organizationId);
    return [...this.workspaces.values()]
      .filter(
        (workspace) =>
          projectIds.has(workspace.projectId) && ['PENDING', 'STARTING', 'RUNNING'].includes(workspace.status),
      )
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }

  /*
   * FIDÈLE À `since`, délibérément.
   *
   * Ce double l'ignorait. Un double qui laisse tomber la contrainte rend le test
   * VERT quel que soit le code : on ne peut plus distinguer « la fenêtre est
   * respectée » de « la fenêtre n'existe pas ». Le quota d'instantanés était
   * précisément un compteur À VIE, et aucun test ne pouvait l'attraper.
   */
  async countSnapshots(organizationId: string, since?: Date) {
    const projectIds = this.#orgProjectIds(organizationId);

    return [...this.snapshots.values()].filter(
      (snapshot) =>
        projectIds.has(snapshot.projectId) && (!since || new Date(snapshot.createdAt).getTime() >= since.getTime()),
    ).length;
  }

  /*
   * FIDÈLE au vrai magasin sur ses DEUX filtres, et ce n'était le cas sur
   * aucun des deux.
   *
   * TypeScript ne signale rien quand un double déclare MOINS de paramètres que
   * son interface : une méthode à un paramètre reste assignable à une signature
   * à deux. Le `periodStart` que `app.ts` transmet était donc silencieusement
   * jeté, et ce double rendait toujours un total À VIE.
   *
   * Conséquence : tout test du quota de déploiements écrit contre ce double
   * était VERT quel que soit le comportement de production. Retirer
   * `periodStart` du site d'appel — le défaut exact que le commentaire du vrai
   * magasin décrit comme ayant « verrouillé tous les déploiements » — n'aurait
   * fait rougir aucun test.
   *
   * Les deux filtres du vrai magasin, tous deux absents ici :
   *   - `status: { notIn: ['FAILED', 'CANCELED'] }` — une construction ratée ne
   *     consomme pas de quota, elle n'a produit aucun déploiement vivant ;
   *   - `since` — borne le compte à la période d'usage courante ; sans lui,
   *     c'est un total monotone à vie.
   */
  async countDeployments(organizationId: string, since?: Date) {
    const projectIds = this.#orgProjectIds(organizationId);

    return [...this.deployments.values()].filter((deployment) => {
      if (!projectIds.has(deployment.projectId)) {
        return false;
      }

      if (deployment.status === 'FAILED' || deployment.status === 'CANCELED') {
        return false;
      }

      if (since && new Date((deployment as { createdAt?: string }).createdAt ?? 0) < since) {
        return false;
      }

      return true;
    }).length;
  }

  async countPublishedApps(organizationId: string, options: { excludeProjectId?: string } = {}) {
    const projectIds = this.#orgProjectIds(organizationId);
    const published = new Set<string>();

    for (const deployment of this.deployments.values()) {
      if (!projectIds.has(deployment.projectId)) {
        continue;
      }

      if (options.excludeProjectId && deployment.projectId === options.excludeProjectId) {
        continue;
      }

      if (deployment.environment === 'production' && deployment.status === 'READY') {
        published.add(deployment.projectId);
      }
    }

    return published.size;
  }

  async listExpiryCandidateDeployments(options: { take?: number } = {}) {
    const out: any[] = [];

    for (const deployment of this.deployments.values()) {
      const project = this.projects.get(deployment.projectId);

      if (!project || project.deletedAt) {
        continue;
      }

      if ((deployment as any).environment !== 'production' || deployment.status !== 'READY') {
        continue;
      }

      if (deployment.provider !== 'server') {
        continue;
      }

      const subscription = this.subscriptions.get(project.organizationId);
      out.push({
        id: deployment.id,
        projectId: deployment.projectId,
        organizationId: project.organizationId,
        provider: deployment.provider,
        environmentName: (deployment as any).environment,
        status: deployment.status,
        createdAt: (deployment as any).createdAt ?? now(),
        planKey: subscription?.status === 'ACTIVE' ? subscription.planKey : undefined,
        expiredAt: ((deployment as any).metadata ?? {})?.expiredAt,
      });
    }

    return out.slice(0, options.take ?? 500);
  }

  async listPublishedProjects(organizationId: string) {
    const projectIds = this.#orgProjectIds(organizationId);
    const latest = new Map<string, string>();

    for (const deployment of this.deployments.values()) {
      if (!projectIds.has(deployment.projectId)) {
        continue;
      }

      if (deployment.environment !== 'production' || deployment.status !== 'READY') {
        continue;
      }

      const at = (deployment as any).createdAt ?? now();
      const seen = latest.get(deployment.projectId);

      // Publication la PLUS RÉCENTE par projet (comme l'implémentation Prisma).
      if (!seen || new Date(at).getTime() > new Date(seen).getTime()) {
        latest.set(deployment.projectId, at);
      }
    }

    return [...latest.entries()].map(([projectId, publishedAt]) => ({ projectId, publishedAt }));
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
    const snapshot: SnapshotRecord = { id: id('snapshot'), ...input, kind: input.kind ?? 'manual', createdAt: now() };
    this.snapshots.set(snapshot.id, snapshot);

    return snapshot;
  }

  async getSnapshot(id: string) {
    return this.snapshots.get(id);
  }

  /*
   * PANEL-PERF — même contrat que le magasin Prisma, et la projection vient de
   * la MÊME fonction partagée : un garde-fou qui recopierait la règle ici
   * resterait vert pendant que le produit diverge.
   *
   * `reverse()` avant le tri : `Array.prototype.sort` est stable, donc à
   * `createdAt` égal (fréquent — plusieurs instantanés dans le même tour) les
   * plus récemment insérés restent devant, comme le tri secondaire sur `id`
   * côté Prisma.
   */
  async listSnapshots(projectId: string, options?: SnapshotListOptions) {
    const toutes = [...this.snapshots.values()].filter((snapshot) => snapshot.projectId === projectId).reverse();
    toutes.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const depart = options?.cursor ? toutes.findIndex((snapshot) => snapshot.id === options.cursor) + 1 : 0;
    const fenetre = toutes.slice(depart, options?.take ? depart + options.take : undefined);

    return fenetre.map((snapshot) => projectSnapshotManifest(snapshot, options?.manifest));
  }

  async putProjectStorageObject(input: {
    projectId?: string;
    key: string;
    kind: ProjectStorageObjectRecord['kind'];
    contentBase64: string;
    byteLength: number;
    contentHash: string;
  }) {
    const existing = this.projectStorageObjects.get(input.key);

    const object: ProjectStorageObjectRecord = {
      id: existing?.id ?? id('storage_object'),
      ...input,
      createdAt: existing?.createdAt ?? now(),
    };
    this.projectStorageObjects.set(input.key, object);

    return object;
  }

  async getProjectStorageObject(key: string) {
    return this.projectStorageObjects.get(key);
  }

  async aggregateStorageBytesByOrg() {
    const byOrg = new Map<string, number>();

    for (const object of this.projectStorageObjects.values()) {
      if (!object.projectId) {
        continue;
      }

      const organizationId = this.projects.get(object.projectId)?.organizationId;

      if (!organizationId) {
        continue;
      }

      byOrg.set(organizationId, (byOrg.get(organizationId) ?? 0) + (object.byteLength ?? 0));
    }

    return [...byOrg.entries()].map(([organizationId, bytes]) => ({ organizationId, bytes }));
  }

  async getDatabaseInstanceByProject(projectId: string, environment = 'development') {
    for (const instance of this.databaseInstances.values()) {
      if (instance.projectId === projectId && instance.environment === environment) {
        return instance;
      }
    }

    return undefined;
  }

  migrationExecutions = new Map<string, any>();

  /*
   * Reproduit les DEUX index uniques réels (`activeLock` et
   * `(projectId, idempotencyKey)`) en levant une erreur portant le code Prisma
   * `P2002`. Sans ça, le double en mémoire accepterait deux migrations
   * concurrentes et les tests vaudraient pour une fiction plus permissive que
   * la production — c'est précisément l'invariant I-MIG-2 qu'ils doivent prouver.
   */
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
    for (const row of this.migrationExecutions.values()) {
      if (row.activeLock != null && row.activeLock === input.activeLock) {
        throw Object.assign(new Error('Unique constraint failed on the fields: (`activeLock`)'), { code: 'P2002' });
      }

      if (row.projectId === input.projectId && row.idempotencyKey === input.idempotencyKey) {
        throw Object.assign(new Error('Unique constraint failed on the fields: (`idempotencyKey`)'), { code: 'P2002' });
      }
    }

    const row = {
      ...input,
      id: input.id ?? id('dbmig'),
      appliedStatements: 0,
      startedAt: now(),
      error: undefined,
      backupId: undefined,
      backupVerifiedAt: undefined,
      backupVerificationMethod: undefined,
      completedAt: undefined,
    };
    this.migrationExecutions.set(row.id, row);

    return { id: row.id, state: row.state };
  }

  async updateMigrationExecution(idv: string, patch: Record<string, unknown>) {
    const row = this.migrationExecutions.get(idv);

    if (row) {
      Object.assign(row, patch);
    }
  }

  async getMigrationExecutionByIdempotencyKey(projectId: string, idempotencyKey: string) {
    for (const row of this.migrationExecutions.values()) {
      if (row.projectId === projectId && row.idempotencyKey === idempotencyKey) {
        return { id: row.id, state: row.state, appliedStatements: row.appliedStatements };
      }
    }

    return undefined;
  }

  async getMigrationExecution(idv: string) {
    return this.migrationExecutions.get(idv);
  }

  async listDatabaseSnapshots(databaseInstanceId: string) {
    return [...this.databaseSnapshots.values()]
      .filter((snapshot) => snapshot.databaseInstanceId === databaseInstanceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listDatabaseRestores(databaseInstanceId: string) {
    return [...this.databaseRestores.values()]
      .filter((restore) => restore.databaseInstanceId === databaseInstanceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createDatabaseRestore(input: {
    databaseInstanceId: string;
    snapshotId?: string;
    targetTimestamp?: string;
    requestedByUserId?: string;
  }) {
    const restore: DatabaseRestoreRecord = {
      id: id('database_restore'),
      databaseInstanceId: input.databaseInstanceId,
      snapshotId: input.snapshotId,
      targetTimestamp: input.targetTimestamp,
      status: 'PENDING',
      requestedByUserId: input.requestedByUserId,
      createdAt: now(),
    };
    this.databaseRestores.set(restore.id, restore);

    return restore;
  }

  async createDatabaseInstance(input: {
    projectId: string;
    organizationId: string;
    retentionDays: number;
    region?: string;
    environment?: string;
  }) {
    const instance: DatabaseInstanceRecord = {
      id: id('database_instance'),
      projectId: input.projectId,
      organizationId: input.organizationId,
      environment: input.environment === 'production' ? 'production' : 'development',
      status: 'PROVISIONING',
      engine: 'postgres',
      region: input.region,
      sizeBytes: 0,
      retentionDays: input.retentionDays,
      pitrEnabled: input.retentionDays > 0,
      createdAt: now(),
      updatedAt: now(),
    };
    this.databaseInstances.set(instance.id, instance);

    return instance;
  }

  async updateDatabaseInstance(
    instanceId: string,
    patch: Partial<Pick<DatabaseInstanceRecord, 'status' | 'sizeBytes' | 'pitrEnabled' | 'region'>>,
  ) {
    const instance = this.databaseInstances.get(instanceId);

    if (!instance) {
      return undefined;
    }

    const updated: DatabaseInstanceRecord = { ...instance, ...patch, updatedAt: now() };
    this.databaseInstances.set(instanceId, updated);

    return updated;
  }

  async reconcileDatabaseProvisioning(input: DatabaseProvisioningReconciliation) {
    const expected = input.expected;
    const current = this.databaseInstances.get(expected.id);
    const project = this.projects.get(expected.projectId);
    if (
      !current ||
      !project ||
      project.deletedAt ||
      project.runtimeDeletionPending ||
      project.organizationId !== expected.organizationId ||
      expected.status !== 'PROVISIONING' ||
      current.status !== expected.status ||
      current.updatedAt !== expected.updatedAt ||
      current.projectId !== expected.projectId ||
      current.organizationId !== expected.organizationId ||
      current.environment !== expected.environment ||
      current.activeTargetRef ||
      expected.activeTargetRef ||
      (current.bindingVersion ?? 0) !== 0 ||
      (expected.bindingVersion ?? 0) !== 0
    ) {
      return undefined;
    }
    const key = `${expected.projectId}:${expected.environment === 'production' ? 'PROD_DATABASE_URL' : 'DATABASE_URL'}`;
    const secret = this.projectSecrets.get(key);
    if (
      input.binding &&
      (secret?.id !== input.binding.expectedSecret?.id ||
        secret?.valueEncrypted !== input.binding.expectedSecret?.valueEncrypted)
    ) {
      return undefined;
    }
    const updated: DatabaseInstanceRecord = {
      ...current,
      status: input.binding ? 'ACTIVE' : 'PROVISIONING',
      updatedAt: now(),
    };
    if (input.binding) {
      this.projectSecrets.set(key, {
        id: secret?.id ?? id('secret'),
        projectId: expected.projectId,
        key: expected.environment === 'production' ? 'PROD_DATABASE_URL' : 'DATABASE_URL',
        valueEncrypted: input.binding.valueEncrypted,
        createdAt: secret?.createdAt ?? now(),
        updatedAt: now(),
      });
    }
    this.databaseInstances.set(expected.id, updated);
    return updated;
  }

  async createDatabaseSnapshot(input: {
    authorizedProject?: { projectId: string; organizationId: string };
    expectedSnapshotIds?: string[];
    databaseInstanceId: string;
    kind: 'auto' | 'manual';
    label?: string;
    createdByUserId?: string;
    expiresAt?: string;
  }) {
    if (input.authorizedProject) {
      const { projectId, organizationId } = input.authorizedProject;
      const owner = this.projects.get(projectId);
      const instance = this.databaseInstances.get(input.databaseInstanceId);
      if (!owner || owner.deletedAt || owner.runtimeDeletionPending || owner.organizationId !== organizationId ||
          instance?.projectId !== projectId || instance.organizationId !== organizationId) {
        throw new Error('RESTORE_INSTANCE_CHANGED');
      }
    }
    if (input.kind === 'auto' && input.expectedSnapshotIds) {
      const current = [...this.databaseSnapshots.values()].filter(
        (row) => row.databaseInstanceId === input.databaseInstanceId,
      );

      if (
        current.length !== input.expectedSnapshotIds.length ||
        current.some((row) => !input.expectedSnapshotIds?.includes(row.id))
      ) {
        throw new Error('BACKUP_ADMISSION_CHANGED');
      }
    }
    const snapshot: DatabaseSnapshotRecord = {
      id: id('database_snapshot'),
      databaseInstanceId: input.databaseInstanceId,
      kind: input.kind,
      label: input.label,
      sizeBytes: 0,
      createdByUserId: input.createdByUserId,
      createdAt: now(),
      expiresAt: input.expiresAt,
    };
    this.databaseSnapshots.set(snapshot.id, snapshot);

    return snapshot;
  }

  async pruneExpiredDatabaseSnapshots(nowMs: number) {
    let pruned = 0;

    for (const [key, snapshot] of this.databaseSnapshots) {
      if (snapshot.expiresAt && new Date(snapshot.expiresAt).getTime() < nowMs) {
        this.databaseSnapshots.delete(key);
        pruned += 1;
      }
    }

    return pruned;
  }

  async updateDatabaseRestore(
    restoreId: string,
    patch: Partial<Pick<DatabaseRestoreRecord, 'status' | 'error' | 'startedAt' | 'completedAt'>>,
  ) {
    const restore = this.databaseRestores.get(restoreId);

    if (!restore) {
      return undefined;
    }

    const updated: DatabaseRestoreRecord = { ...restore, ...patch };
    this.databaseRestores.set(restoreId, updated);

    return updated;
  }

  async listActiveDatabaseInstances(take = 500) {
    return [...this.databaseInstances.values()].filter((i) => i.status === 'ACTIVE').slice(0, take);
  }

  async listPendingDatabaseRestores(take = 100) {
    return [...this.databaseRestores.values()]
      .filter((r) => r.status === 'PENDING' || r.status === 'RUNNING')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, take);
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
    startedAt?: string;
    finishedAt?: string;
    canceledAt?: string;
  }) {
    const deployment: DeploymentRecord = {
      id: id('deployment'),
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      provider: input.provider,
      environment: input.environment ?? 'preview',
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
      logs: input.logs ?? [],
      metadata: input.metadata,
      rolledBackFromId: input.rolledBackFromId,
      parentDeploymentId: input.parentDeploymentId,
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      canceledAt: input.canceledAt,
      createdAt: now(),
      updatedAt: now(),
    };
    this.deployments.set(deployment.id, deployment);

    return deployment;
  }

  async getDeployment(projectId: string, deploymentId: string) {
    const deployment = this.deployments.get(deploymentId);
    return deployment?.projectId === projectId ? deployment : undefined;
  }

  async getDeploymentOwnerStatus(deploymentId: string) {
    const deployment = this.deployments.get(deploymentId);

    if (!deployment) {
      return undefined;
    }

    const project = this.projects.get(deployment.projectId);

    const subscription = project ? this.subscriptions.get(project.organizationId) : undefined;

    return {
      projectId: deployment.projectId,
      status: deployment.status,
      projectDeletedAt: project?.deletedAt ?? null,
      createdAt: (deployment as any).createdAt ?? now(),
      environmentName: (deployment as any).environment,
      organizationId: project?.organizationId,
      planKey: subscription?.status === 'ACTIVE' ? subscription.planKey : undefined,

      // P104: see store.ts — omitting this fails OPEN on the static-serve gate.
      metadata: deployment.metadata as Record<string, unknown> | undefined,
    };
  }

  async updateDeployment(
    projectId: string,
    deploymentId: string,
    input: Partial<Omit<DeploymentRecord, 'id' | 'projectId' | 'createdAt'>>,
  ) {
    const deployment = await this.getDeployment(projectId, deploymentId);

    if (!deployment) {
      throw new Error(`Deployment not found: ${deploymentId}`);
    }

    const updated: DeploymentRecord = { ...deployment, ...input, updatedAt: now() };
    this.deployments.set(updated.id, updated);

    return updated;
  }

  async listDeployments(projectId: string) {
    /*
     * NEWEST FIRST, like the real store (`prisma-store.ts` orders
     * `createdAt: 'desc'`). This double used to return raw Map insertion order,
     * i.e. OLDEST first — so any code taking `[0]` as "the current release"
     * behaved one way in production and the opposite way under test. SEC-13
     * (inheriting a deployment's access config on re-publish) is exactly such
     * code, and the divergence made a wrong implementation look correct.
     *
     * Reverse first, then sort by createdAt descending: the sort is stable, so
     * deployments created within the same millisecond — routine in tests — keep
     * newest-inserted first instead of resolving to the oldest.
     */
    return [...this.deployments.values()]
      .filter((deployment) => deployment.projectId === projectId)
      .reverse()
      .sort((a, b) => Date.parse(b.createdAt ?? '') - Date.parse(a.createdAt ?? ''));
  }

  async listStaleDeployments(cutoffIso: string) {
    const cutoff = new Date(cutoffIso).getTime();

    return [...this.deployments.values()].filter(
      (deployment) =>
        (deployment.status === 'QUEUED' || deployment.status === 'BUILDING') &&
        new Date(deployment.updatedAt ?? deployment.createdAt).getTime() < cutoff,
    );
  }

  async listActiveServerDeployments() {
    return [...this.deployments.values()].filter(
      (deployment) => deployment.provider === 'server' && deployment.status === 'READY',
    );
  }

  readonly releaseManifests: ReleaseManifestRecord[] = [];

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
  }): Promise<ReleaseManifestRecord> {
    const row: ReleaseManifestRecord = {
      id: `rm-${this.releaseManifests.length + 1}-${input.deploymentId}`,
      projectId: input.projectId,
      deploymentId: input.deploymentId,
      environment: input.environment,
      version: input.version,
      provider: input.provider,
      artifactKind: input.artifactKind,
      artifactRef: input.artifactRef,
      artifactDigest: input.artifactDigest,
      storeGeneration: input.storeGeneration,
      configDigest: input.configDigest,
      dbMigrationPoint: input.dbMigrationPoint,
      createdAt: new Date().toISOString(),
    };
    this.releaseManifests.push(row);

    return row;
  }

  async finalizeStaticRollback(input: Parameters<ApiStore['finalizeStaticRollback']>[0]) {
    const { manifest, url } = input;
    const [current] = await this.listReleaseManifests(manifest.projectId, manifest.environment);
    const dest = await this.getDeployment(manifest.projectId, manifest.deploymentId);

    if (!dest || dest.status !== 'QUEUED' || !current || current.deploymentId !== input.expectedCurrentId) {
      throw new Error(appPublicEnglish('ROLLBACK_RESTORE_FAILED_LOG'));
    }

    await this.createReleaseManifest({ ...manifest, version: current.version + 1 });

    return this.updateDeployment(manifest.projectId, manifest.deploymentId, {
      status: 'READY',
      url,
      ...(manifest.environment === 'production' ? { productionUrl: url } : { previewUrl: url }),
      logs: input.logs,
      finishedAt: new Date().toISOString(),
    });
  }

  async listReleaseManifests(
    projectId: string,
    environment: string,
    options?: { take?: number },
  ): Promise<ReleaseManifestRecord[]> {
    return this.releaseManifests
      .filter((m) => m.projectId === projectId && m.environment === environment)
      .sort((a, b) => b.version - a.version)
      .slice(0, options?.take ?? 100);
  }

  /** No DB-backed rate card in tests: callers fall back to the built-in card. */
  async getActiveRateCard(): Promise<{ version: number; data: unknown } | undefined> {
    return undefined;
  }

  /*
   * AGM agent routing — in-memory versioned cards + call log, enough for the
   * admin endpoints and the record-usage AGM branch to run in tests.
   */
  agentRoutingCards: Array<{
    version: number;
    active: boolean;
    data: unknown;
    effectiveFrom: string;
    effectiveTo?: string;
    sourceDate?: string;
    createdAt: string;
    createdByUserId?: string;
    createdByEmail?: string;
  }> = [];

  agentCalls: Array<{
    id: string;
    createdAt: string;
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
  }> = [];

  async getActiveAgentRoutingCard(): Promise<{ version: number; data: unknown } | undefined> {
    const active = this.agentRoutingCards.filter((card) => card.active).sort((a, b) => b.version - a.version)[0];
    return active ? { version: active.version, data: active.data } : undefined;
  }

  projectCheckpoints = new Map<
    string,
    {
      id: string;
      projectId: string;
      state: string;
      logicalBarrierId?: string;
      consistencyLevel?: string;
      manifest?: unknown;
      error?: string;
      expiresAt?: string;
      barrierExpiresAt?: string | null;
      createdAt: string;
    }
  >();

  async createProjectCheckpoint(input: { projectId: string; createdByUserId?: string }) {
    const row = { id: id('ckpt'), projectId: input.projectId, state: 'PREPARING', createdAt: now() };
    this.projectCheckpoints.set(row.id, row);

    return { id: row.id, state: row.state };
  }

  async updateProjectCheckpoint(idv: string, patch: Record<string, unknown>) {
    const row = this.projectCheckpoints.get(idv);

    if (row) {
      Object.assign(row, patch);
    }
  }

  /** Mirrors PrismaApiStore: barrier read from the shared row, expiry = thaw. */
  async getActiveCheckpointBarrier(projectId: string) {
    const rows = [...this.projectCheckpoints.values()]
      .filter(
        (r) =>
          r.projectId === projectId &&
          r.barrierExpiresAt != null &&
          new Date(r.barrierExpiresAt).getTime() > Date.now() &&
          r.logicalBarrierId,
      )
      .sort((a, b) => new Date(b.barrierExpiresAt!).getTime() - new Date(a.barrierExpiresAt!).getTime());

    const row = rows[0];

    return row
      ? { checkpointId: row.id, barrierId: row.logicalBarrierId!, expiresAt: row.barrierExpiresAt! }
      : undefined;
  }

  async getProjectCheckpoint(idv: string) {
    return this.projectCheckpoints.get(idv);
  }

  remixJobs = new Map<
    string,
    {
      id: string;
      sourceProjectId: string;
      targetProjectId?: string;
      organizationId: string;
      state: string;
      detachedKeys?: unknown;
      storagePolicy: string;
      scanFindings?: unknown;
      scrubbedCount: number;
      dbForked: boolean;
      error?: string;
      sourceSnapshotId?: string;
      sourceListingId?: string;
      licenseSnapshot?: unknown;
      consentVersion?: string;
      piiFindings?: unknown;
      piiMaskedCount: number;
      createdAt: string;
    }
  >();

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
    const row = {
      id: id('remix'),
      sourceProjectId: input.sourceProjectId,
      organizationId: input.organizationId,
      state: 'SNAPSHOT_PINNED',
      storagePolicy: input.storagePolicy,
      scrubbedCount: 0,
      dbForked: false,
      sourceSnapshotId: input.sourceSnapshotId,
      sourceListingId: input.sourceListingId,
      licenseSnapshot: input.licenseSnapshot,
      consentVersion: input.consentVersion,
      piiMaskedCount: 0,
      createdAt: now(),
    };
    this.remixJobs.set(row.id, row);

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
    const row = this.remixJobs.get(id);

    if (row) {
      Object.assign(row, patch);
    }
  }

  async getRemixJob(id: string) {
    return this.remixJobs.get(id);
  }

  galleryListings = new Map<string, GalleryListingRecord>();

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
  }): Promise<GalleryListingRecord> {
    const status = input.status ?? 'PUBLISHED';

    const row: GalleryListingRecord = {
      id: id('gallery'),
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
      authorUserId: input.authorUserId,
      appUrl: input.appUrl,
      thumbnailUrl: input.thumbnailUrl,
      remixAllowed: input.remixAllowed ?? false, // FAIL-CLOSED : jamais remixable sans choix explicite
      licenseId: input.licenseId,
      licenseText: input.licenseText,
      licenseTextSha256: input.licenseTextSha256,
      piiConsentVersion: input.piiConsentVersion,
      rightsConfirmedAt: input.rightsConfirmedAt,
      rightsConfirmedBy: input.rightsConfirmedBy,
      piiPolicyAcceptedAt: input.piiPolicyAcceptedAt,
      piiPolicyAcceptedBy: input.piiPolicyAcceptedBy,
      viewCount: 0,
      useCount: 0,
      createdAt: now(),
      publishedAt: input.publishedAt ?? (status === 'PUBLISHED' ? now() : undefined),
    };
    this.galleryListings.set(row.id, row);

    return row;
  }

  async listGalleryListings(opts?: {
    status?: string;
    category?: string;
    query?: string;
    featured?: boolean;
    limit?: number;
  }): Promise<GalleryListingRecord[]> {
    const status = opts?.status ?? 'PUBLISHED';
    const query = opts?.query?.trim().toLowerCase();

    let rows = [...this.galleryListings.values()].filter((row) => {
      if (row.status !== status) {
        return false;
      }

      if (opts?.category && opts.category !== 'all' && row.category !== opts.category) {
        return false;
      }

      if (opts?.featured !== undefined && row.featured !== opts.featured) {
        return false;
      }

      if (query) {
        const hay = [row.title, row.description, row.authorName, ...row.tags].join(' ').toLowerCase();

        if (!hay.includes(query)) {
          return false;
        }
      }

      return true;
    });
    rows = rows.sort((a, b) => {
      if (a.featured !== b.featured) {
        return a.featured ? -1 : 1;
      }

      return (b.publishedAt ?? b.createdAt).localeCompare(a.publishedAt ?? a.createdAt);
    });

    return opts?.limit ? rows.slice(0, opts.limit) : rows;
  }

  async getGalleryListingBySlug(slug: string) {
    return [...this.galleryListings.values()].find((row) => row.slug === slug);
  }

  async getGalleryListingById(id: string) {
    return this.galleryListings.get(id);
  }

  async incrementGalleryListingViews(id: string) {
    const row = this.galleryListings.get(id);

    if (row) {
      row.viewCount += 1;
    }
  }

  async incrementGalleryListingUses(id: string) {
    const row = this.galleryListings.get(id);

    if (row) {
      row.useCount += 1;
    }
  }

  importJobs = new Map<
    string,
    {
      id: string;
      organizationId: string;
      provider: string;
      state: string;
      sourceRef?: string;
      idempotencyKey?: string;
      findings?: unknown;
      consent?: unknown;
      targetProjectId?: string;
      stagedFileCount: number;
      redactedCount: number;
      creditsReserved: boolean;
      error?: string;
      expiresAt?: string;
      createdAt: string;
    }
  >();

  async createImportJob(input: {
    organizationId: string;
    actorUserId?: string;
    provider: string;
    sourceRef?: string;
    expiresAt?: string;
    idempotencyKey?: string;
  }) {
    const row = {
      id: id('import'),
      organizationId: input.organizationId,
      provider: input.provider,
      state: 'RECEIVED',
      sourceRef: input.sourceRef,
      idempotencyKey: input.idempotencyKey,
      stagedFileCount: 0,
      redactedCount: 0,
      creditsReserved: false,
      expiresAt: input.expiresAt,
      createdAt: now(),
    };
    this.importJobs.set(row.id, row);

    return { id: row.id, state: row.state };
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
    const row = this.importJobs.get(id);

    if (row) {
      Object.assign(row, patch);
    }
  }

  async getImportJob(id: string) {
    return this.importJobs.get(id);
  }

  /*
   * AUDX-014 — the durable pieces. Held on the STORE, not on the app instance,
   * which is the whole point: two `buildApiApp` instances sharing one store are
   * two pods sharing one PostgreSQL.
   */
  readonly importStagedFiles = new Map<string, Array<{ path: string; content: string; encoding?: string }>>();

  async findImportJobByIdempotencyKey(organizationId: string, idempotencyKey: string) {
    for (const row of this.importJobs.values()) {
      if (row.organizationId === organizationId && row.idempotencyKey === idempotencyKey) {
        return { id: row.id };
      }
    }

    return undefined;
  }

  async putImportStagedFiles(importJobId: string, files: Array<{ path: string; content: string; encoding?: string }>) {
    this.importStagedFiles.set(
      importJobId,
      files.map((file) => ({ ...file })),
    );
  }

  async getImportStagedFiles(importJobId: string) {
    return this.importStagedFiles.get(importJobId);
  }

  async deleteImportStagedFiles(importJobId: string) {
    this.importStagedFiles.delete(importJobId);
  }

  async reapExpiredImportJobs(nowIso: string): Promise<string[]> {
    const now = new Date(nowIso).getTime();
    const terminal = new Set(['COMMITTED', 'ROLLING_BACK', 'EXPIRED', 'CANCELLED']);
    const ids: string[] = [];

    for (const row of this.importJobs.values()) {
      if (!terminal.has(row.state) && row.expiresAt && new Date(row.expiresAt).getTime() < now) {
        row.state = 'EXPIRED';
        row.error = 'Import staging expired before it was committed.';

        // targetProjectId is intentionally left untouched (never mounted).
        ids.push(row.id);
      }
    }

    return ids;
  }

  async countAgentRoutingCards(): Promise<number> {
    return this.agentRoutingCards.length;
  }

  async insertAgentRoutingCard(input: {
    version: number;
    data: unknown;
    sourceDate?: string;
    effectiveFrom?: string;
    active: boolean;
    createdByUserId?: string;
  }): Promise<void> {
    this.agentRoutingCards.push({
      version: input.version,
      active: input.active,
      data: input.data,
      effectiveFrom: input.effectiveFrom ?? now(),
      sourceDate: input.sourceDate,
      createdAt: now(),
      createdByUserId: input.createdByUserId,
    });
  }

  async createAgentRoutingCardVersion(input: {
    data: unknown;
    sourceDate?: string;
    createdByUserId?: string;
  }): Promise<{ version: number; effectiveFrom: string }> {
    const effectiveFrom = now();
    const version = Math.max(0, ...this.agentRoutingCards.map((card) => card.version)) + 1;

    for (const card of this.agentRoutingCards) {
      if (card.active) {
        card.active = false;
        card.effectiveTo = effectiveFrom;
      }
    }

    this.agentRoutingCards.push({
      version,
      active: true,
      data: { ...(input.data as Record<string, unknown>), version, effectiveFrom },
      effectiveFrom,
      sourceDate: input.sourceDate,
      createdAt: effectiveFrom,
      createdByUserId: input.createdByUserId,
    });

    return { version, effectiveFrom };
  }

  async listAgentRoutingCards(limit = 50) {
    return [...this.agentRoutingCards].sort((a, b) => b.version - a.version).slice(0, limit);
  }

  async recordAgentCall(input: Omit<(typeof this.agentCalls)[number], 'id' | 'createdAt'>): Promise<void> {
    this.agentCalls.push({ id: id('agentcall'), createdAt: now(), ...input });
  }

  async aggregateAgentCallVolume(sinceIso: string) {
    const byLine = new Map<
      string,
      {
        lineKey: string;
        calls: number;
        tokensIn: number;
        tokensOut: number;
        costMillicents: number;
        creditCents: number;
        marginMillicents: number;
      }
    >();

    for (const call of this.agentCalls) {
      if (call.createdAt < sinceIso) {
        continue;
      }

      const entry = byLine.get(call.lineKey) ?? {
        lineKey: call.lineKey,
        calls: 0,
        tokensIn: 0,
        tokensOut: 0,
        costMillicents: 0,
        creditCents: 0,
        marginMillicents: 0,
      };
      entry.calls += 1;
      entry.tokensIn += call.tokensIn;
      entry.tokensOut += call.tokensOut;
      entry.costMillicents += call.costMillicents;
      entry.creditCents += call.creditCents;
      entry.marginMillicents += call.marginMillicents;
      byLine.set(call.lineKey, entry);
    }

    return [...byLine.values()];
  }

  async listAgentCalls(limit = 100) {
    return [...this.agentCalls].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit);
  }

  async createSupportTicket(input: { organizationId: string; userId: string; subject: string; category?: string }) {
    const ticket: SupportTicketRecord = { id: id('ticket'), ...input, status: 'OPEN', createdAt: now() };
    this.supportTickets.set(ticket.id, ticket);

    return ticket;
  }

  async listSupportTickets(organizationId: string) {
    return [...this.supportTickets.values()].filter((ticket) => ticket.organizationId === organizationId);
  }

  async getSupportTicket(organizationId: string, ticketId: string) {
    const ticket = this.supportTickets.get(ticketId);
    return ticket && ticket.organizationId === organizationId ? ticket : null;
  }

  async listTicketMessages(ticketId: string) {
    return this.ticketMessages
      .filter((message) => message.ticketId === ticketId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async addTicketMessage(input: {
    ticketId: string;
    authorType: TicketMessageRecord['authorType'];
    authorUserId?: string;
    body: string;
  }) {
    const message: TicketMessageRecord = {
      id: id('ticketmsg'),
      ticketId: input.ticketId,
      authorType: input.authorType,
      authorUserId: input.authorUserId,
      body: input.body,
      createdAt: now(),
    };
    this.ticketMessages.push(message);

    return message;
  }

  async setFeatureFlag(input: { organizationId?: string; key: string; enabled: boolean; rolloutPercent?: number }) {
    const flagId = `${input.organizationId ?? 'system'}:${input.key}`;

    const rolloutPercent =
      input.rolloutPercent === undefined ? undefined : Math.max(0, Math.min(100, Math.round(input.rolloutPercent)));
    const flag: FeatureFlagRecord = {
      id: flagId,
      organizationId: input.organizationId,
      key: input.key,
      enabled: input.enabled,
      rolloutPercent,
    };
    this.featureFlags.set(flagId, flag);

    return flag;
  }

  async listFeatureFlags(organizationId?: string) {
    return [...this.featureFlags.values()].filter((flag) => flag.organizationId === organizationId);
  }

  async findFeatureFlag(key: string, organizationId?: string) {
    if (organizationId) {
      const scoped = [...this.featureFlags.values()].find(
        (flag) => flag.organizationId === organizationId && flag.key === key,
      );

      if (scoped) {
        return scoped;
      }
    }

    return [...this.featureFlags.values()].find((flag) => !flag.organizationId && flag.key === key);
  }

  async listEffectiveFeatureFlags(organizationId?: string) {
    const byKey = new Map<string, FeatureFlagRecord>();

    for (const flag of this.featureFlags.values()) {
      if (!flag.organizationId) {
        byKey.set(flag.key, flag);
      }
    }

    if (organizationId) {
      for (const flag of this.featureFlags.values()) {
        if (flag.organizationId === organizationId) {
          byKey.set(flag.key, flag);
        }
      }
    }

    return [...byKey.values()];
  }

  async createAbuseEvent(input: { organizationId?: string; userId?: string; type: string; severity: string }) {
    const event = { id: id('abuse'), ...input, createdAt: now() };
    this.abuseEvents.set(event.id, event);

    return event;
  }

  async listAbuseEvents(filter?: { organizationId?: string; type?: string; take?: number }) {
    let events = [...this.abuseEvents.values()];

    if (filter?.organizationId) {
      events = events.filter((event) => event.organizationId === filter.organizationId);
    }

    if (filter?.type) {
      events = events.filter((event) => event.type === filter.type);
    }

    // Most-recent-first, matching prisma-store's orderBy: { createdAt: 'desc' }.
    events.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

    const take = filter?.take ?? 1000;

    return events.slice(0, take);
  }

  async createIntegrationFeatureRequest(input: {
    userId: string;
    organizationId?: string;
    integrationName: string;
    useCaseDescription: string;
  }) {
    const request: IntegrationFeatureRequestRecord = {
      id: id('intreq'),
      userId: input.userId,
      organizationId: input.organizationId,
      integrationName: input.integrationName,
      useCaseDescription: input.useCaseDescription,
      status: 'pending',
      createdAt: now(),
    };
    this.integrationFeatureRequests.set(request.id, request);

    return request;
  }

  async listIntegrationFeatureRequests(filter: { userId: string; organizationId?: string; take?: number }) {
    const requests = [...this.integrationFeatureRequests.values()].filter((request) =>
      filter.organizationId
        ? request.userId === filter.userId || request.organizationId === filter.organizationId
        : request.userId === filter.userId,
    );

    // Most-recent-first, matching prisma-store's orderBy: { createdAt: 'desc' }.
    requests.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

    return requests.slice(0, filter.take ?? 200);
  }

  async upsertAiMessageFeedback(input: {
    userId: string;
    messageId: string;
    vote: AiMessageFeedbackVote;
    chatId?: string;
  }) {
    const key = `${input.userId}:${input.messageId}`;
    const existing = this.aiMessageFeedback.get(key);

    const record: AiMessageFeedbackRecord = {
      id: existing?.id ?? id('msgfb'),
      userId: input.userId,
      messageId: input.messageId,

      // Prisma skips an undefined chatId on update, keeping the stored one.
      chatId: input.chatId ?? existing?.chatId,
      vote: input.vote,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.aiMessageFeedback.set(key, record);

    return record;
  }

  async deleteAiMessageFeedback(input: { userId: string; messageId: string }) {
    return this.aiMessageFeedback.delete(`${input.userId}:${input.messageId}`);
  }

  async setSystemSetting(input: { key: string; value?: unknown }) {
    const setting = { ...input, updatedAt: now() };
    this.systemSettings.set(setting.key, setting);

    return setting;
  }

  async mutateSystemSettingIds(key: string, change: { add?: string; remove?: string }): Promise<string[]> {
    const existing = this.systemSettings.get(key);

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
    this.systemSettings.set(key, { key, value: next, updatedAt: now() });

    return next;
  }

  async getExplicitRunBudgetSummary(projectId: string) {
    const row = this.systemSettings.get(`agent.explicit-run.v1:${projectId}`);
    return summarizeExplicitRunBudget(row ? row.value : undefined, projectId);
  }

  async getExplicitRunBudgetState(projectId: string): Promise<unknown> {
    return this.systemSettings.get(`agent.explicit-run.v1:${projectId}`)?.value;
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
    const project = await this.getProject(input.projectId);
    const org = project && (await this.getOrganization(project.organizationId));
    if (!project || org?.slug !== expectedOrganizationSlug)
      return { ok: false, code: 'EXPLICIT_RUN_EXTENSION_CONFLICT' };
    const permit = extensionPermit({
      projectId: input.projectId,
      card: await this.getActiveAgentRoutingCard(),
      provider: await this.getExplicitRunProviderConfiguration(),
      subscription: await this.getSubscription(project.organizationId),
      routingVersion: input.routingVersion,
    });
    if (!permit) return { ok: false, code: 'EXPLICIT_RUN_EXTENSION_UNAVAILABLE' };
    const key = `agent.explicit-run.v1:${input.projectId}`;
    const existing = this.systemSettings.get(key);
    const result = applyExplicitBudgetExtension(existing?.value, stableExtensionApproval(existing?.value, approval));
    if (result.ok && explicitBudgetSnapshotDigest(existing?.value) !== expectedLedgerSha256)
      return { ok: false, code: 'EXPLICIT_RUN_EXTENSION_CONFLICT' };
    if (result.ok && !result.idempotent) {
      this.systemSettings.set(key, { key, value: result.state, updatedAt: now() });
      await this.recordAudit({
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
      });
    }
    return result;
  }

  async hasExplicitRunBudget(projectId: string): Promise<boolean> {
    return this.systemSettings.has(`agent.explicit-run.v1:${projectId}`);
  }

  async getExplicitRunProviderConfiguration() {
    const config = this.providerConfigs.get('OpenAI');
    return config ? { enabled: config.enabled, baseUrl: config.baseUrl } : undefined;
  }

  async getExplicitRunPermit(projectId: string, runId: string): Promise<ExplicitRunPermit | undefined> {
    const key = `agent.explicit-run.v1:${projectId}`;
    const row = this.systemSettings.get(key);
    const value = row?.value as { permits?: ExplicitRunPermit[] } | undefined;

    return Array.isArray(value?.permits)
      ? value.permits.find(
          (permit) => permit.projectId === projectId && permit.runId === runId && permit.kind === 'bounded-explicit-v1',
        )
      : undefined;
  }

  async reserveExplicitRun(permit: ExplicitRunPermit): Promise<ExplicitRunReservation> {
    const key = `agent.explicit-run.v1:${permit.projectId}`;
    const existing = this.systemSettings.get(key);
    const extension = (existing?.value as { extension?: { approvalId?: string } } | undefined)?.extension;
    if (extension) {
      const project = await this.getProject(permit.projectId);
      const org = project && (await this.getOrganization(project.organizationId));
      const card = await this.getActiveAgentRoutingCard();
      if (
        !matchesExplicitExtensionPolicy({
          projectId: permit.projectId,
          expectedOrganizationSlug: org?.slug ?? '',
          approvalId: extension.approvalId ?? '',
        }) ||
        card?.version !== permit.routingVersion
      )
        return { ok: false, code: 'EXPLICIT_RUN_BUDGET_INVALID' };
    }
    // Re-read after async checks so competing synthetic reservations remain serialized.
    const latest = this.systemSettings.get(key);
    const result = reserveExplicitRunBudget(latest ? latest.value : undefined, permit);

    if (result.ok) {
      this.systemSettings.set(key, { key, value: result.state, updatedAt: now() });
    }

    return result;
  }

  async listSystemSettings() {
    return [...this.systemSettings.values()];
  }

  async getEnterpriseSettings(organizationId: string) {
    const existing = this.enterpriseSettings.get(organizationId);

    if (existing) {
      return existing;
    }

    const defaults: EnterpriseSettingsRecord = {
      organizationId,
      ipAllowlist: [],
      sessionDurationMinutes: 60 * 24 * 30,
      requireMfaForAdmins: false,
      dataRetentionDays: 365,
      legalHoldEnabled: false,
      ssoEnforced: false,
      ssoEnforcedAt: null,
      updatedAt: now(),
    };
    this.enterpriseSettings.set(organizationId, defaults);

    return defaults;
  }

  async updateEnterpriseSettings(
    input: Partial<Omit<EnterpriseSettingsRecord, 'updatedAt'>> & { organizationId: string },
  ) {
    const current = await this.getEnterpriseSettings(input.organizationId);
    const updated = { ...current, ...input, updatedAt: now() };
    this.enterpriseSettings.set(input.organizationId, updated);

    return updated;
  }

  async createDomainVerification(input: {
    organizationId: string;
    domain: string;
    verificationToken: string;
    redirectWww?: boolean;
    wildcardEnabled?: boolean;
  }) {
    const record: DomainVerificationRecord = {
      id: id('domain'),
      ...input,
      domain: input.domain.toLowerCase(),
      redirectWww: input.redirectWww ?? true,
      wildcardEnabled: input.wildcardEnabled ?? false,
      sslStatus: 'pending_dns',
      createdAt: now(),
    };
    this.domainVerifications.set(record.id, record);

    return record;
  }

  async verifyDomain(input: { organizationId: string; domain: string }) {
    const record = [...this.domainVerifications.values()].find(
      (item) => item.organizationId === input.organizationId && item.domain === input.domain.toLowerCase(),
    );

    if (record) {
      record.verifiedAt = now();
      record.sslStatus = 'dns_verified';
    }

    return record;
  }

  async updateDomainVerificationConfig(input: {
    organizationId: string;
    domain: string;
    redirectWww?: boolean;
    wildcardEnabled?: boolean;
  }) {
    const record = [...this.domainVerifications.values()].find(
      (item) => item.organizationId === input.organizationId && item.domain === input.domain.toLowerCase(),
    );

    if (record) {
      if (typeof input.redirectWww === 'boolean') {
        record.redirectWww = input.redirectWww;
      }

      if (typeof input.wildcardEnabled === 'boolean') {
        record.wildcardEnabled = input.wildcardEnabled;
      }
    }

    return record;
  }

  async listDomainVerifications(organizationId: string) {
    return [...this.domainVerifications.values()].filter((item) => item.organizationId === organizationId);
  }

  async upsertSsoConfig(input: {
    organizationId: string;
    type: 'oidc' | 'saml';
    enabled: boolean;
    encryptedConfig: string;
  }) {
    const key = `${input.organizationId}:${input.type}`;
    const current = this.ssoConfigs.get(key);

    const record: SsoConfigRecord = {
      id: current?.id ?? id('sso'),
      organizationId: input.organizationId,
      type: input.type,
      enabled: input.enabled,
      encryptedConfig: input.encryptedConfig,
      createdAt: current?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.ssoConfigs.set(key, record);

    return record;
  }

  async getSsoConfig(organizationId: string, type: 'oidc' | 'saml') {
    return this.ssoConfigs.get(`${organizationId}:${type}`);
  }

  async createScimToken(input: { organizationId: string; name: string; token: string }) {
    const record: ScimTokenRecord = {
      id: id('scim'),
      organizationId: input.organizationId,
      name: input.name,
      tokenHash: hashToken(input.token),
      createdAt: now(),
    };
    this.scimTokens.set(record.id, record);

    return record;
  }

  async findScimToken(token: string) {
    const tokenHash = hashToken(token);
    const windowStartMs = Date.now() - 24 * 60 * 60 * 1000;

    // F16 — dual-valid: current hash, OR a previous hash still within its 24h window.
    const record = [...this.scimTokens.values()].find(
      (item) =>
        item.tokenHash === tokenHash ||
        (item.previousTokenHash === tokenHash &&
          item.rotatedAt !== undefined &&
          new Date(item.rotatedAt).getTime() >= windowStartMs),
    );

    if (record) {
      record.lastUsedAt = now();
    }

    return record;
  }

  async listScimTokens(organizationId: string) {
    return [...this.scimTokens.values()]
      .filter((token) => token.organizationId === organizationId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async revokeScimToken(tokenId: string) {
    const record = this.scimTokens.get(tokenId);

    if (!record) {
      return undefined;
    }

    this.scimTokens.delete(tokenId);

    return record;
  }

  async rotateScimToken(tokenId: string, newToken: string) {
    const record = this.scimTokens.get(tokenId);

    if (!record) {
      return undefined;
    }

    record.previousTokenHash = record.tokenHash;
    record.tokenHash = hashToken(newToken);
    record.rotatedAt = now();

    return record;
  }

  async createCustomRole(input: { organizationId: string; key: string; name: string; permissions: PermissionKey[] }) {
    const record: CustomRoleRecord = { id: id('role'), ...input, createdAt: now() };
    this.customRoles.set(`${input.organizationId}:${input.key}`, record);

    return record;
  }

  async listCustomRoles(organizationId: string) {
    return [...this.customRoles.values()].filter((role) => role.organizationId === organizationId);
  }

  async createSiemWebhook(input: {
    organizationId: string;
    url: string;
    secret: string;
    secretCiphertext: string;
    enabled: boolean;
  }) {
    const record: SiemWebhookRecord = {
      id: id('siem'),
      organizationId: input.organizationId,
      url: input.url,
      secretHash: hashToken(input.secret),
      secretCiphertext: input.secretCiphertext,
      enabled: input.enabled,
      createdAt: now(),
    };
    this.siemWebhooks.set(record.id, record);

    return record;
  }

  async listSiemWebhooks(organizationId: string) {
    return [...this.siemWebhooks.values()].filter((webhook) => webhook.organizationId === organizationId);
  }

  async deleteSiemWebhook(organizationId: string, webhookId: string) {
    const existing = this.siemWebhooks.get(webhookId);

    if (!existing || existing.organizationId !== organizationId) {
      return null;
    }

    this.siemWebhooks.delete(webhookId);

    return existing;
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
    const record: ApiKeyRecord = {
      id: id('apikey'),
      userId: input.userId,
      organizationId: input.organizationId,
      name: input.name,
      keyHash: input.keyHash,
      keyPrefix: input.keyPrefix,
      scopes: input.scopes,
      expiresAt: input.expiresAt?.toISOString(),
      createdAt: now(),
    };
    this.apiKeys.set(record.id, record);

    return record;
  }

  async listApiKeys(scope: { userId?: string; organizationId?: string }) {
    return [...this.apiKeys.values()]
      .filter((key) =>
        scope.organizationId ? key.organizationId === scope.organizationId : key.userId === scope.userId,
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async findApiKeyByHash(keyHash: string) {
    return [...this.apiKeys.values()].find((key) => key.keyHash === keyHash);
  }

  async touchApiKey(id: string) {
    const key = this.apiKeys.get(id);

    if (key) {
      key.lastUsedAt = now();
    }
  }

  async deleteApiKey(input: { id: string; userId?: string; organizationId?: string }) {
    const key = this.apiKeys.get(input.id);

    if (!key || (input.organizationId ? key.organizationId !== input.organizationId : key.userId !== input.userId)) {
      return false;
    }

    return this.apiKeys.delete(input.id);
  }

  async createOrganizationInvite(input: {
    organizationId: string;
    email: string;
    roleKey: string;
    token: string;
    expiresAt: Date;
  }) {
    const record: OrganizationInviteRecord = {
      id: id('invite'),
      organizationId: input.organizationId,
      email: input.email.toLowerCase(),
      roleKey: input.roleKey,
      tokenHash: hashToken(input.token),
      expiresAt: input.expiresAt.toISOString(),
      createdAt: now(),
    };
    this.organizationInvites.set(record.id, record);

    return record;
  }

  async findOrganizationInviteByToken(token: string) {
    const tokenHash = hashToken(token);
    const invite = [...this.organizationInvites.values()].find((item) => item.tokenHash === tokenHash);

    if (!invite || invite.acceptedAt || new Date(invite.expiresAt).getTime() < Date.now()) {
      return undefined;
    }

    return invite;
  }

  async consumeOrganizationInvite(token: string, userId: string) {
    const tokenHash = hashToken(token);
    const invite = [...this.organizationInvites.values()].find((item) => item.tokenHash === tokenHash);

    if (!invite || invite.acceptedAt || new Date(invite.expiresAt).getTime() < Date.now()) {
      return undefined;
    }

    invite.acceptedAt = now();

    // Mirror prisma-store: do not overwrite an existing member's role on accept.
    const existingMembership = await this.getMembership(userId, invite.organizationId);

    const membership =
      existingMembership ??
      (await this.addMember({ organizationId: invite.organizationId, userId, roleKey: invite.roleKey }));

    return { invitation: invite, roleKey: membership.roleKey };
  }

  async listOrganizationInvites(organizationId: string) {
    return [...this.organizationInvites.values()].filter((invite) => invite.organizationId === organizationId);
  }

  async resendOrganizationInvite(inviteId: string, token: string, expiresAt: Date) {
    const invite = this.organizationInvites.get(inviteId);

    if (!invite || invite.acceptedAt) {
      return undefined;
    }

    invite.tokenHash = hashToken(token);
    invite.expiresAt = expiresAt.toISOString();

    return invite;
  }

  async expireOrganizationInvite(inviteId: string) {
    const invite = this.organizationInvites.get(inviteId);

    if (!invite) {
      return undefined;
    }

    invite.expiresAt = now();

    return invite;
  }

  async upsertOAuthConnection(input: {
    userId: string;
    provider: string;
    externalId: string;
    accessToken: string;
    refreshToken?: string;
  }) {
    const key = `${input.provider}:${input.externalId}`;
    const existing = this.oauthConnections.get(key);

    if (existing && existing.userId !== input.userId && (input.provider === 'github' || input.provider === 'google')) {
      throw Object.assign(new Error('OAuth account already linked'), { statusCode: 409, code: 'OAUTH_ALREADY_LINKED' });
    }

    const record: OAuthConnectionRecord = {
      id: existing?.id ?? id('oauth'),
      userId: input.userId,
      provider: input.provider,
      externalId: input.externalId,
      accessHash: hashToken(input.accessToken),
      refreshHash: input.refreshToken ? hashToken(input.refreshToken) : existing?.refreshHash,
      createdAt: existing?.createdAt ?? now(),
    };
    this.oauthConnections.set(key, record);

    return record;
  }

  async listOAuthConnections(userId: string) {
    return [...this.oauthConnections.values()]
      .filter((connection) => connection.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async findOAuthConnectionByExternalId(provider: string, externalId: string) {
    return this.oauthConnections.get(`${provider}:${externalId}`) ?? null;
  }

  async hasPasswordSignInEvidence(userId: string) {
    return this.auditLogs.some(
      (event) =>
        event.resourceType === 'user' && event.resourceId === userId && passwordEvidenceActions.includes(event.action),
    );
  }

  async deleteOAuthConnection(userId: string, provider: string) {
    let removed = false;

    for (const [key, connection] of this.oauthConnections) {
      if (connection.userId === userId && connection.provider === provider) {
        this.oauthConnections.delete(key);
        removed = true;
      }
    }

    return removed;
  }

  private userConnectionKey(userId: string, provider: string, externalAccountId: string) {
    return `${userId}:${provider}:${externalAccountId}`;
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
  }): Promise<UserConnectionRecord> {
    const key = this.userConnectionKey(input.userId, input.provider, input.externalAccountId);

    const existing = Array.from(this.userConnections.values()).find(
      (row) => this.userConnectionKey(row.userId, row.provider, row.externalAccountId) === key,
    );
    const record: UserConnectionRecord = {
      id: existing?.id ?? id('uconn'),
      userId: input.userId,
      provider: input.provider,
      externalAccountId: input.externalAccountId,
      externalAccountLabel: input.externalAccountLabel,
      accessTokenEncrypted: input.accessTokenEncrypted,
      refreshTokenEncrypted: input.refreshTokenEncrypted,
      apiKeyFieldsEncrypted: input.apiKeyFieldsEncrypted,
      scopes: input.scopes,
      tokenExpiresAt: input.tokenExpiresAt?.toISOString(),
      status: 'active',
      lastUsedAt: existing?.lastUsedAt,
      forAgentUse: input.forAgentUse ?? true,
      oauthAppSource: input.oauthAppSource ?? 'e_code_default',
      oauthAppOverrideId: input.oauthAppOverrideId,
      createdByUserId: input.createdByUserId,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
      revokedAt: undefined,
    };
    this.userConnections.set(record.id, record);

    return record;
  }

  async getUserConnectionById(connectionId: string) {
    return this.userConnections.get(connectionId);
  }

  async listUserConnectionsByUser(userId: string, opts?: { provider?: string }) {
    return Array.from(this.userConnections.values())
      .filter((row) => row.userId === userId && (!opts?.provider || row.provider === opts.provider))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async markUserConnectionStatus(input: {
    id: string;
    status: UserConnectionStatus;
    revokedAt?: Date;
    clearTokens?: boolean;
  }) {
    const existing = this.userConnections.get(input.id);

    if (!existing) {
      return undefined;
    }

    const updated: UserConnectionRecord = {
      ...existing,
      status: input.status,
      revokedAt: input.revokedAt?.toISOString(),
      updatedAt: now(),

      /*
       * Mirror prisma-store's markUserConnectionStatus: on revoke the caller
       * passes clearTokens to destroy the stored credentials so a revoked /
       * needs_reconnect row no longer carries usable, decryptable secrets.
       */
      ...(input.clearTokens
        ? { accessTokenEncrypted: undefined, refreshTokenEncrypted: undefined, apiKeyFieldsEncrypted: undefined }
        : {}),
    };
    this.userConnections.set(updated.id, updated);

    return updated;
  }

  private projectConnectionLinkKey(projectId: string, userConnectionId: string) {
    return `${projectId}:${userConnectionId}`;
  }

  async linkProjectToUserConnection(input: { projectId: string; userConnectionId: string; linkedByUserId: string }) {
    const key = this.projectConnectionLinkKey(input.projectId, input.userConnectionId);

    const existing = Array.from(this.projectConnectionLinks.values()).find(
      (row) => this.projectConnectionLinkKey(row.projectId, row.userConnectionId) === key,
    );
    const link: ProjectConnectionLinkRecord = {
      id: existing?.id ?? id('plink'),
      projectId: input.projectId,
      userConnectionId: input.userConnectionId,
      linkedByUserId: input.linkedByUserId,
      linkedAt: existing?.linkedAt ?? now(),
      unlinkedAt: undefined,
    };
    this.projectConnectionLinks.set(link.id, link);

    return link;
  }

  async unlinkProjectFromUserConnection(input: { projectId: string; userConnectionId: string }) {
    const key = this.projectConnectionLinkKey(input.projectId, input.userConnectionId);

    const existing = Array.from(this.projectConnectionLinks.values()).find(
      (row) => this.projectConnectionLinkKey(row.projectId, row.userConnectionId) === key,
    );

    if (!existing) {
      return undefined;
    }

    const updated: ProjectConnectionLinkRecord = { ...existing, unlinkedAt: now() };
    this.projectConnectionLinks.set(existing.id, updated);

    return updated;
  }

  async listProjectConnectionLinks(projectId: string, opts?: { includeUnlinked?: boolean }) {
    return Array.from(this.projectConnectionLinks.values()).filter(
      (row) => row.projectId === projectId && (opts?.includeUnlinked || !row.unlinkedAt),
    );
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
    const notification: NotificationRecord = {
      id: id('notif'),
      userId: input.userId,
      category: input.category ?? 'system',
      title: input.title,
      body: input.body,
      messageKey: input.messageKey,
      messageParams: input.messageParams,
      linkUrl: input.linkUrl,
      metadata: input.metadata,
      readAt: undefined,
      createdAt: now(),
    };
    this.notifications.set(notification.id, notification);

    return notification;
  }

  async listNotificationsByUser(input: { userId: string; limit?: number }) {
    return (
      Array.from(this.notifications.values())
        .filter((notification) => notification.userId === input.userId)
        // Unread first, then newest — matches the prisma-store ordering.
        .sort((a, b) => {
          const aRead = a.readAt ? 1 : 0;
          const bRead = b.readAt ? 1 : 0;

          if (aRead !== bRead) {
            return aRead - bRead;
          }

          return b.createdAt.localeCompare(a.createdAt);
        })
        .slice(0, Math.min(Math.max(input.limit ?? 50, 1), 200))
    );
  }

  async countUnreadNotificationsByUser(userId: string) {
    return Array.from(this.notifications.values()).filter(
      (notification) => notification.userId === userId && !notification.readAt,
    ).length;
  }

  async getNotificationById(idValue: string) {
    return this.notifications.get(idValue);
  }

  async markNotificationRead(input: { id: string; readAt?: Date }) {
    const existing = this.notifications.get(input.id);

    if (!existing) {
      return undefined;
    }

    const updated: NotificationRecord = {
      ...existing,
      readAt: (existing.readAt ? new Date(existing.readAt) : (input.readAt ?? new Date())).toISOString(),
    };
    this.notifications.set(updated.id, updated);

    return updated;
  }

  async markAllNotificationsRead(input: { userId: string; readAt?: Date }) {
    const readAt = (input.readAt ?? new Date()).toISOString();

    let count = 0;

    for (const notification of this.notifications.values()) {
      if (notification.userId === input.userId && !notification.readAt) {
        this.notifications.set(notification.id, { ...notification, readAt });
        count += 1;
      }
    }

    return count;
  }

  /**
   * Test helper mirroring how the worker token-health sweep / connector-proxy
   * create ReconnectionAlert rows (there is no store interface method — the
   * platform only ever reads and resolves them from the user-facing surface).
   */
  seedReconnectionAlert(input: {
    userConnectionId: string;
    reason: string;
    detectedAt?: Date;
    resolvedAt?: Date;
    notifiedAt?: Date;
  }): ReconnectionAlertRecord {
    const connection = this.userConnections.get(input.userConnectionId);

    const alert: ReconnectionAlertRecord = {
      id: id('recon'),
      userConnectionId: input.userConnectionId,
      reason: input.reason,
      detectedAt: input.detectedAt ? input.detectedAt.toISOString() : now(),
      resolvedAt: input.resolvedAt?.toISOString(),
      notifiedAt: input.notifiedAt?.toISOString(),
      provider: connection?.provider ?? '',
      externalAccountLabel: connection?.externalAccountLabel ?? '',
    };
    this.reconnectionAlerts.set(alert.id, alert);

    return alert;
  }

  async listUnresolvedReconnectionAlertsByUser(userId: string) {
    return Array.from(this.reconnectionAlerts.values())
      .filter((alert) => {
        if (alert.resolvedAt) {
          return false;
        }

        return this.userConnections.get(alert.userConnectionId)?.userId === userId;
      })
      .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  }

  async getReconnectionAlertById(idValue: string) {
    return this.reconnectionAlerts.get(idValue);
  }

  async resolveReconnectionAlert(input: { id: string; resolvedAt?: Date }) {
    const existing = this.reconnectionAlerts.get(input.id);

    if (!existing) {
      return undefined;
    }

    const updated: ReconnectionAlertRecord = {
      ...existing,
      resolvedAt: (input.resolvedAt ?? new Date()).toISOString(),
    };
    this.reconnectionAlerts.set(updated.id, updated);

    return updated;
  }

  async createAiConversation(input: { projectId?: string; userId: string; title?: string }) {
    const conversation: AiConversationRecord = { id: id('ai_conv'), ...input, createdAt: now() };
    this.aiConversations.set(conversation.id, conversation);

    return conversation;
  }

  async getAiConversation(idValue: string) {
    return this.aiConversations.get(idValue);
  }

  async listAiConversations(input: { projectId: string; userId: string; limit?: number }) {
    const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);

    return Array.from(this.aiConversations.values())
      .filter((conversation) => conversation.projectId === input.projectId && conversation.userId === input.userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async createAiMessage(input: {
    id?: string;
    conversationId: string;
    role: AiMessageRecord['role'];
    content: string;
  }) {
    const existing = input.id ? this.aiMessages.get(input.id) : undefined;

    if (existing) {
      const message: AiMessageRecord = {
        ...existing,
        role: input.role,
        content: input.content,
      };
      this.aiMessages.set(message.id, message);

      return message;
    }

    const { id: requestedId, ...messageInput } = input;
    const message: AiMessageRecord = { id: requestedId ?? id('ai_msg'), ...messageInput, createdAt: now() };
    this.aiMessages.set(message.id, message);

    return message;
  }

  async syncAiTranscriptMessage(input: {
    id: string;
    conversationId: string;
    role: AiMessageRecord['role'];
    content: string;
    terminalReceipt?: TranscriptTerminal;
  }) {
    if (input.terminalReceipt) bindTranscriptTerminal(input.content, input.terminalReceipt, input.id);
    const current = this.aiMessages.get(input.id);

    if (current && current.conversationId !== input.conversationId) {
      throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
    }

    if (current && !decisionEcritureMessage(current.content, input.content).ecrire) {
      return { message: current, stale: true };
    }

    const decision =
      current && input.terminalReceipt
        ? terminalSnapshotDecision(current, { content: input.content, terminalReceipt: input.terminalReceipt })
        : 'write';
    if (decision === 'conflict')
      throw Object.assign(new Error(appPublicEnglish('TRANSCRIPT_CONFLICT')), { statusCode: 409, code: 'TRANSCRIPT_CONFLICT' });
    if (decision === 'confirmed' && current) return { message: current, stale: false };
    const retained = current && readTranscriptTerminal(input.content, current.terminalReceipt, input.id);
    const receipt = input.role === 'assistant' ? (input.terminalReceipt ?? retained) : undefined;

    const message: AiMessageRecord = {
      id: input.id,
      conversationId: input.conversationId,
      role: input.role,
      content: decision === 'receipt-only' && current ? current.content : input.content,
      createdAt: current?.createdAt ?? now(),
      ...(receipt ? { terminalReceipt: bindTranscriptTerminal(input.content, receipt, input.id) } : {}),
    };
    this.aiMessages.set(input.id, message);

    return { message, stale: false };
  }

  async listAiMessages(conversationId: string) {
    return [...this.aiMessages.values()].filter((message) => message.conversationId === conversationId);
  }

  async listAiMessageIds(conversationId: string) {
    return [...this.aiMessages.values()]
      .filter((message) => message.conversationId === conversationId)
      .map((message) => message.id);
  }

  async createAiToolCall(input: { messageId: string; name: string; input?: unknown; output?: unknown }) {
    const toolCall: AiToolCallRecord = { id: id('ai_tool'), ...input, createdAt: now() };
    this.aiToolCalls.set(toolCall.id, toolCall);

    return toolCall;
  }

  async listAiToolCallsByMessageIds(messageIds: string[]) {
    const ids = new Set(messageIds);
    return [...this.aiToolCalls.values()].filter((toolCall) => ids.has(toolCall.messageId));
  }

  async createAiTokenUsage(input: {
    messageId: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostCents: number;
  }) {
    const usage: AiTokenUsageRecord = { id: id('ai_usage'), ...input, createdAt: now() };
    this.aiTokenUsages.set(usage.id, usage);

    return usage;
  }

  async createProviderRequestMetric(input: {
    provider: string;
    model?: string | null;
    latencyMs: number;
    errored: boolean;
    statusCode?: number | null;
    source?: string | null;
  }) {
    this.providerRequestMetrics.push({
      provider: input.provider,
      model: input.model ?? null,
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
      errored: input.errored,
      statusCode: input.statusCode ?? null,
      source: input.source ?? null,
      createdAt: now(),
    });
  }

  async listProviderRequestMetricsSince(since: Date, limit = 50_000) {
    return this.providerRequestMetrics
      .filter((row) => new Date(row.createdAt).getTime() >= since.getTime())
      .slice(-limit)
      .map((row) => ({ provider: row.provider, latencyMs: row.latencyMs, errored: row.errored }));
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
    const cost: AiCostLedgerRecord = { id: id('ai_cost'), source: 'declared', ...input, createdAt: now() };
    this.aiCostLedger.set(cost.id, cost);

    return cost;
  }

  async listAiCosts(organizationId: string, range?: { from?: string; to?: string }) {
    const fromMs = range?.from ? new Date(range.from).getTime() : undefined;
    const toMs = range?.to ? new Date(range.to).getTime() : undefined;

    return [...this.aiCostLedger.values()].filter((cost) => {
      if (cost.organizationId !== organizationId) {
        return false;
      }

      const created = new Date(cost.createdAt).getTime();

      if (fromMs !== undefined && created < fromMs) {
        return false;
      }

      if (toMs !== undefined && created > toMs) {
        return false;
      }

      return true;
    });
  }

  // --- Replit-parity: credit wallet ------------------------------------------

  async getSpendableCreditBalance(organizationId: string) {
    const wallet = await this.ensureCreditWallet(organizationId);
    return Math.max(0, wallet.balanceCents - (this.heldCents.get(organizationId) ?? 0));
  }

  async getCreditWallet(organizationId: string) {
    return this.creditWallets.get(organizationId);
  }

  async ensureCreditWallet(organizationId: string) {
    let wallet = this.creditWallets.get(organizationId);

    if (!wallet) {
      const ts = now();
      wallet = {
        id: id('wallet'),
        organizationId,
        balanceCents: 0,
        currency: 'usd',
        createdAt: ts,
        updatedAt: ts,
      };
      this.creditWallets.set(organizationId, wallet);
    }

    return wallet;
  }

  readonly heldCents = new Map<string, number>();

  readonly creditReservations = new Map<
    string,
    {
      id: string;
      organizationId: string;
      amountCents: number;
      status: string;
      expiresAt: number;
      settledCents?: number;
    }
  >();

  /*
   * Mirrors the SQL implementation's ATOMICITY: availability is computed and the
   * hold taken without an await in between, so the JS single-threaded run-to-
   * completion gives the same all-or-nothing behaviour the conditional UPDATE
   * gives in Postgres. A test double that read, awaited, then wrote would pass
   * the concurrency test while the real thing races.
   */
  async reserveCredits(input: {
    organizationId: string;
    projectId?: string;
    conversationId?: string;
    amountCents: number;
    expiresAtMs: number;
  }) {
    const amount = Math.max(0, Math.ceil(input.amountCents));

    if (amount <= 0) {
      return undefined;
    }

    const wallet = await this.ensureCreditWallet(input.organizationId);
    const held = this.heldCents.get(input.organizationId) ?? 0;

    if (wallet.balanceCents - held < amount) {
      return undefined;
    }

    this.heldCents.set(input.organizationId, held + amount);

    const reservation = {
      id: id('credit_res'),
      organizationId: input.organizationId,
      amountCents: amount,
      status: 'HELD',
      expiresAt: input.expiresAtMs,
    };
    this.creditReservations.set(reservation.id, reservation);

    return { id: reservation.id, amountCents: amount };
  }

  async releaseCreditReservation(input: { id: string; status?: 'RELEASED' | 'EXPIRED' }) {
    const reservation = this.creditReservations.get(input.id);

    if (!reservation || reservation.status !== 'HELD') {
      return false;
    }

    reservation.status = input.status ?? 'RELEASED';
    this.heldCents.set(
      reservation.organizationId,
      Math.max(0, (this.heldCents.get(reservation.organizationId) ?? 0) - reservation.amountCents),
    );

    return true;
  }

  async settleCreditReservation(input: { id: string; actualCents: number }) {
    const reservation = this.creditReservations.get(input.id);

    if (!reservation || reservation.status !== 'HELD') {
      return false;
    }

    reservation.status = 'SETTLED';
    reservation.settledCents = Math.max(0, Math.ceil(input.actualCents));
    this.heldCents.set(
      reservation.organizationId,
      Math.max(0, (this.heldCents.get(reservation.organizationId) ?? 0) - reservation.amountCents),
    );

    return true;
  }

  async releaseExpiredCreditReservations(nowMs: number, take = 200) {
    let released = 0;

    for (const reservation of [...this.creditReservations.values()].slice(0, take)) {
      if (reservation.status === 'HELD' && reservation.expiresAt < nowMs) {
        await this.releaseCreditReservation({ id: reservation.id, status: 'EXPIRED' });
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
    const wallet = await this.ensureCreditWallet(input.organizationId);

    if (input.budgetCapCents !== undefined) {
      wallet.budgetCapCents = input.budgetCapCents ?? undefined;
    }

    if (input.serviceShutdownCents !== undefined) {
      wallet.serviceShutdownCents = input.serviceShutdownCents ?? undefined;
    }

    if (input.autoTopupCents !== undefined) {
      wallet.autoTopupCents = input.autoTopupCents ?? undefined;
    }

    wallet.updatedAt = now();

    return wallet;
  }

  async grantStripeCreditPack(input: StripeCreditPackPurchase): Promise<{ packId: string; created: boolean; expiresAt: string }> {
    const keys = creditPackPurchaseKeys(input);
    const rows = keys.map((key) => this.systemSettings.get(key)).filter(Boolean);

    if (rows.length) {
      if (rows.length !== keys.length) {
        creditPackConflict();
      }

      const receipts = rows.map((row) => validateCreditPackReceipt(row!.value, input));

      if (receipts.some((receipt) => receipt.packId !== receipts[0].packId)) {
        creditPackConflict();
      }

      const granted = this.creditPacks.get(receipts[0].packId);
      const marker = this.systemSettings.get(`billing.credit-pack.v1:pack:${receipts[0].packId}`);

      if (
        !marker ||
        validateCreditPackReceipt(marker.value, input).packId !== receipts[0].packId ||
        !granted ||
        granted.organizationId !== input.organizationId ||
        granted.purchasedCents !== input.purchasedCents ||
        (granted.stripePaymentIntentId ?? null) !== input.paymentIntentId
      ) {
        creditPackConflict();
      }

      return { packId: receipts[0].packId, created: false, expiresAt: granted.expiresAt };
    }

    const legacy = [...this.creditPacks.values()].filter((pack) =>
      input.paymentIntentId
        ? pack.stripePaymentIntentId === input.paymentIntentId
        : pack.organizationId === input.organizationId && !pack.stripePaymentIntentId,
    );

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
          previous.expiresAt !== input.expiresAt.toISOString())
      ) {
        creditPackConflict();
      }
    } else {
      for (const pack of legacy) {
        const marker = this.systemSettings.get(`billing.credit-pack.v1:pack:${pack.id}`);

        const receipt = marker?.value as
          | {
              version?: number;
              sessionId?: string;
              paymentIntentId?: string | null;
              organizationId?: string;
              purchasedCents?: number;
              sku?: string;
              packId?: string;
            }
          | undefined;

        if (
          !receipt ||
          receipt.version !== 1 ||
          receipt.packId !== pack.id ||
          receipt.paymentIntentId !== null ||
          receipt.organizationId !== input.organizationId ||
          receipt.purchasedCents !== pack.purchasedCents ||
          typeof receipt.sessionId !== 'string' ||
          !/^cs_[A-Za-z0-9_]{1,250}$/.test(receipt.sessionId) ||
          typeof receipt.sku !== 'string'
        ) {
          creditPackConflict();
        }

        const session = this.systemSettings.get(`billing.credit-pack.v1:session:${receipt.sessionId}`);

        if (
          !session ||
          validateCreditPackReceipt(session.value, {
            ...input,
            sessionId: receipt.sessionId,
            sku: receipt.sku,
            purchasedCents: pack.purchasedCents,
          }).packId !== pack.id
        ) {
          creditPackConflict();
        }
      }
    }

    const pack: CreditPackRecord = previous ?? {
      id: id('pack'),
      organizationId: input.organizationId,
      purchasedCents: input.purchasedCents,
      remainingCents: input.purchasedCents,
      expiresAt: input.expiresAt.toISOString(),
      stripePaymentIntentId: input.paymentIntentId ?? undefined,
      createdAt: now(),
    };
    const receipt = {
      version: 1,
      organizationId: input.organizationId,
      sessionId: input.sessionId,
      paymentIntentId: input.paymentIntentId,
      sku: input.sku,
      purchasedCents: input.purchasedCents,
      packId: pack.id,
    };
    this.creditPacks.set(pack.id, pack);

    for (const key of [...keys, `billing.credit-pack.v1:pack:${pack.id}`]) {
      this.systemSettings.set(key, { key, value: receipt, updatedAt: now() });
    }

    return { packId: pack.id, created: !previous, expiresAt: pack.expiresAt };
  }

  async createCreditPack(input: {
    organizationId: string;
    purchasedCents: number;
    expiresAt: Date;
    stripePaymentIntentId?: string;
  }) {
    const pack: CreditPackRecord = {
      id: id('pack'),
      organizationId: input.organizationId,
      purchasedCents: input.purchasedCents,
      remainingCents: input.purchasedCents,
      expiresAt: input.expiresAt.toISOString(),
      stripePaymentIntentId: input.stripePaymentIntentId,
      createdAt: now(),
    };
    this.creditPacks.set(pack.id, pack);

    return pack;
  }

  async listCreditPacks(organizationId: string, options?: { activeOnly?: boolean }) {
    const nowMs = Date.now();
    return [...this.creditPacks.values()]
      .filter((p) => p.organizationId === organizationId)
      .filter((p) => !options?.activeOnly || (p.remainingCents > 0 && new Date(p.expiresAt).getTime() > nowMs))
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  }

  async decrementCreditPack(input: { id: string; cents: number }) {
    const pack = this.creditPacks.get(input.id);

    if (!pack) {
      throw new Error(`credit pack ${input.id} not found`);
    }

    // Mirror the store: clamp at 0 so remainingCents never goes negative.
    pack.remainingCents = Math.max(0, pack.remainingCents - Math.max(0, Math.ceil(input.cents)));

    return pack;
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
    const wallet = await this.ensureCreditWallet(input.organizationId);

    const held = this.heldCents.get(input.organizationId) ?? 0;
    const available = Math.max(0, wallet.balanceCents - held);
    let deltaCents = input.deltaCents;
    if (deltaCents < 0 && input.kind === 'CONSUMPTION' && input.allowPartialConsumption) {
      deltaCents = -Math.min(-deltaCents, available);
    } else if (held > 0 && -deltaCents > available) {
      throw Object.assign(new Error(), { code: 'CREDIT_FUNDS_RESERVED', statusCode: 409 });
    }
    const entry: CreditLedgerRecord = {
      id: id('credit'),
      walletId: wallet.id,
      organizationId: input.organizationId,
      deltaCents,
      kind: input.kind,
      reason: input.reason,
      checkpointId: input.checkpointId,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : undefined,
      metadata: input.metadata,
      createdAt: now(),
    };
    this.creditLedger.set(entry.id, entry);
    wallet.balanceCents += deltaCents;
    wallet.updatedAt = now();

    return { entry, balanceCents: wallet.balanceCents };
  }

  async listCreditLedger(organizationId: string, options?: { take?: number }) {
    return [...this.creditLedger.values()]
      .filter((e) => e.organizationId === organizationId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options?.take ?? 100);
  }

  async sumPaygSpendSince(organizationId: string, sinceMs: number): Promise<number> {
    let total = 0;

    for (const entry of this.creditLedger.values()) {
      if (
        entry.organizationId === organizationId &&
        entry.kind === 'PAYG_CHARGE' &&
        new Date(entry.createdAt).getTime() >= sinceMs
      ) {
        total += Math.abs(entry.deltaCents);
      }
    }

    return total;
  }

  async getUserSpendLimit(organizationId: string, userId: string) {
    return this.userSpendLimits.get(`${organizationId}:${userId}`);
  }

  async setUserSpendLimit(input: { organizationId: string; userId: string; limitCents: number }) {
    const key = `${input.organizationId}:${input.userId}`;
    const existing = this.userSpendLimits.get(key);

    const record: UserSpendLimitRecord = {
      id: existing?.id ?? id('usl'),
      organizationId: input.organizationId,
      userId: input.userId,
      limitCents: input.limitCents,
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.userSpendLimits.set(key, record);

    return record;
  }

  async clearUserSpendLimit(organizationId: string, userId: string) {
    this.userSpendLimits.delete(`${organizationId}:${userId}`);
  }

  async listUserSpendLimits(organizationId: string) {
    return [...this.userSpendLimits.values()].filter((r) => r.organizationId === organizationId);
  }

  async sumUserSpendSince(organizationId: string, userId: string, sinceMs: number): Promise<number> {
    let total = 0;

    for (const cp of this.agentCheckpoints.values()) {
      if (cp.organizationId === organizationId && cp.userId === userId && new Date(cp.startedAt).getTime() >= sinceMs) {
        total += Math.max(0, cp.creditCents ?? 0);
      }
    }

    return total;
  }

  async recordPaygCharge(input: { organizationId: string; checkpointId: string; cents: number }): Promise<void> {
    const cents = Math.max(0, Math.ceil(input.cents));

    if (cents <= 0) {
      return;
    }

    /*
     * Tracking-only: writes a PAYG_CHARGE ledger row WITHOUT touching balanceCents
     * (mirrors the store), deduped by checkpointId.
     */
    const wallet = await this.ensureCreditWallet(input.organizationId);

    const existing = [...this.creditLedger.values()].find(
      (e) =>
        e.organizationId === input.organizationId && e.kind === 'PAYG_CHARGE' && e.checkpointId === input.checkpointId,
    );

    if (existing) {
      return;
    }

    const entry: CreditLedgerRecord = {
      id: id('credit'),
      walletId: wallet.id,
      organizationId: input.organizationId,
      deltaCents: -cents,
      kind: 'PAYG_CHARGE',
      reason: 'PAYG overage (billed to Stripe metered usage)',
      checkpointId: input.checkpointId,
      expiresAt: undefined,
      metadata: undefined,
      createdAt: now(),
    };
    this.creditLedger.set(entry.id, entry);
  }

  async markSpendAlert(input: { organizationId: string; pct: number; periodStartMs: number }): Promise<void> {
    const wallet = await this.ensureCreditWallet(input.organizationId);
    wallet.lastSpendAlertPct = input.pct;
    wallet.lastSpendAlertPeriodStart = new Date(input.periodStartMs).toISOString();
    wallet.updatedAt = now();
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
    const checkpoint: AgentCheckpointRecord = {
      id: id('checkpoint'),
      organizationId: input.organizationId,
      userId: input.userId,
      projectId: input.projectId,
      conversationId: input.conversationId,
      runId: input.runId,
      status: 'PENDING',
      highPowerModel: input.highPowerModel ?? false,
      extendedThinking: input.extendedThinking ?? false,
      buildTier: input.buildTier ?? 'power',
      turboMode: input.turboMode ?? false,
      inputTokens: 0,
      outputTokens: 0,
      wallMs: 0,
      computeCents: 0,
      rawProviderCents: 0,
      creditCents: 0,
      startedAt: now(),
    };
    this.agentCheckpoints.set(checkpoint.id, checkpoint);

    return checkpoint;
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
    const checkpoint = this.agentCheckpoints.get(input.id);

    if (!checkpoint) {
      throw new Error(`checkpoint ${input.id} not found`);
    }

    checkpoint.status = input.status;

    if (input.inputTokens !== undefined) {
      checkpoint.inputTokens = input.inputTokens;
    }

    if (input.outputTokens !== undefined) {
      checkpoint.outputTokens = input.outputTokens;
    }

    if (input.wallMs !== undefined) {
      checkpoint.wallMs = input.wallMs;
    }

    if (input.computeCents !== undefined) {
      checkpoint.computeCents = input.computeCents;
    }

    if (input.rawProviderCents !== undefined) {
      checkpoint.rawProviderCents = input.rawProviderCents;
    }

    if (input.creditCents !== undefined) {
      checkpoint.creditCents = input.creditCents;
    }

    checkpoint.completedAt = now();

    return checkpoint;
  }

  async getAgentCheckpoint(checkpointId: string) {
    return this.agentCheckpoints.get(checkpointId);
  }

  async listAgentCheckpoints(organizationId: string, options?: { take?: number }) {
    return [...this.agentCheckpoints.values()]
      .filter((c) => c.organizationId === organizationId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, options?.take ?? 100);
  }

  // --- Replit-parity: admin-owned provider/model registry -------------------

  async listProviderConfigs() {
    return [...this.providerConfigs.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  }

  async insertDefaultProvider(input: Parameters<ApiStore['insertDefaultProvider']>[0]) {
    if (!this.providerConfigs.has(input.provider)) await this.upsertProviderConfig(input);
  }

  async insertDefaultModel(input: Parameters<ApiStore['insertDefaultModel']>[0]) {
    const provider = this.providerConfigs.get(input.provider);
    if (!provider) throw new Error('Missing seed provider: ' + input.provider);
    if (!this.modelConfigs.has(`${provider.id}:${input.modelId}`)) await this.upsertModelConfig(input);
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
    const existing = this.providerConfigs.get(input.provider);
    const ts = now();

    /*
     * Mirror the Prisma conditional-spread contract: `undefined` = leave the
     * stored value unchanged; explicit `null` = clear it. `?? existing` would
     * wrongly resurrect the old value on an intentional clear, so branch on
     * `undefined` and coerce `null` → undefined (the record's "absent" shape).
     */
    const config: ProviderConfigRecord = {
      id: existing?.id ?? id('provider'),
      provider: input.provider,
      displayName: input.displayName,
      enabled: input.enabled ?? existing?.enabled ?? false,
      apiKeySecret: input.apiKeySecret ?? existing?.apiKeySecret,
      apiKeyEnc: input.apiKeyEnc !== undefined ? (input.apiKeyEnc ?? undefined) : existing?.apiKeyEnc,
      baseUrl: input.baseUrl !== undefined ? (input.baseUrl ?? undefined) : existing?.baseUrl,
      byokAllowed: input.byokAllowed ?? existing?.byokAllowed ?? false,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
    };
    this.providerConfigs.set(input.provider, config);

    return config;
  }

  readonly connectorOAuthConfigs = new Map<
    string,
    {
      provider: string;
      displayName: string;
      authType: string;
      enabled: boolean;
      clientId: string | null;
      clientSecretEnc: string | null;
      scopes: string[];
      authorizeUrl: string | null;
    }
  >();

  async getConnectorOAuthCatalog(provider: string) {
    return (
      this.connectorOAuthConfigs.get(provider) ?? {
        provider,
        displayName: provider,
        authType: 'oauth',

        /*
         * Matches the prod seed (seed-connector-catalog.ts): every catalogued
         * connector ships enabled=true, so an un-configured connector still
         * resolves its INTEGRATION_* env creds (connectorCredentialsFor). Only an
         * admin explicitly toggling enabled=false blocks it.
         */
        enabled: true,
        clientId: null,
        clientSecretEnc: null,
        scopes: [],
        authorizeUrl: null,
      }
    );
  }

  async upsertConnectorOAuthConfig(input: {
    provider: string;
    clientId?: string | null;
    clientSecretEnc?: string | null;
    enabled?: boolean;
  }) {
    const existing = await this.getConnectorOAuthCatalog(input.provider);

    const next = {
      ...existing,
      ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
      ...(input.clientSecretEnc !== undefined ? { clientSecretEnc: input.clientSecretEnc } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    };
    this.connectorOAuthConfigs.set(input.provider, next);

    return {
      provider: next.provider,
      enabled: next.enabled,
      clientId: next.clientId,
      hasSecret: Boolean(next.clientSecretEnc),
    };
  }

  private loginProviderConfigs = new Map<
    string,
    { provider: string; enabled: boolean; clientId: string | null; clientSecretEnc: string | null; scopes: string[] }
  >();

  async getLoginProviderConfig(provider: string) {
    return this.loginProviderConfigs.get(provider) ?? null;
  }

  async upsertLoginProviderConfig(input: {
    provider: string;
    clientId?: string | null;
    clientSecretEnc?: string | null;
    scopes?: string[];
    enabled?: boolean;
    updatedByUserId?: string | null;
  }) {
    const existing = this.loginProviderConfigs.get(input.provider) ?? {
      provider: input.provider,
      enabled: true,
      clientId: null,
      clientSecretEnc: null,
      scopes: [],
    };

    const next = {
      ...existing,
      ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
      ...(input.clientSecretEnc !== undefined ? { clientSecretEnc: input.clientSecretEnc } : {}),
      ...(input.scopes !== undefined ? { scopes: input.scopes } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    };
    this.loginProviderConfigs.set(input.provider, next);

    return {
      provider: next.provider,
      enabled: next.enabled,
      clientId: next.clientId,
      hasSecret: Boolean(next.clientSecretEnc),
    };
  }

  private stripeConfig: { secretKeyEnc: string | null; webhookSecretEnc: string | null } | null = null;

  async getStripeConfig() {
    return this.stripeConfig;
  }

  async upsertStripeConfig(input: {
    secretKeyEnc?: string | null;
    webhookSecretEnc?: string | null;
    updatedByUserId?: string | null;
  }) {
    const current = this.stripeConfig ?? { secretKeyEnc: null, webhookSecretEnc: null };
    this.stripeConfig = {
      secretKeyEnc: input.secretKeyEnc !== undefined ? input.secretKeyEnc : current.secretKeyEnc,
      webhookSecretEnc: input.webhookSecretEnc !== undefined ? input.webhookSecretEnc : current.webhookSecretEnc,
    };

    return {
      hasSecretKey: Boolean(this.stripeConfig.secretKeyEnc),
      hasWebhookSecret: Boolean(this.stripeConfig.webhookSecretEnc),
    };
  }

  async setPlanStripePrices(input: {
    key: string;
    stripeProductId?: string | null;
    stripePriceId?: string | null;
    stripePriceMonthlyId?: string | null;
    stripePriceAnnualId?: string | null;
  }) {
    const plan = this.billingPlans.get(input.key as PlanKey);

    if (!plan) {
      return;
    }

    if (input.stripeProductId !== undefined) {
      plan.stripeProductId = input.stripeProductId ?? undefined;
    }

    if (input.stripePriceId !== undefined) {
      plan.stripePriceId = input.stripePriceId ?? undefined;
    }

    if (input.stripePriceMonthlyId !== undefined) {
      plan.stripePriceMonthlyId = input.stripePriceMonthlyId ?? undefined;
    }

    if (input.stripePriceAnnualId !== undefined) {
      plan.stripePriceAnnualId = input.stripePriceAnnualId ?? undefined;
    }
  }

  async listAdminCreditWallets() {
    return [...this.creditWallets.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAdminAgentCheckpoints(options?: { take?: number }) {
    return [...this.agentCheckpoints.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, options?.take ?? 200);
  }

  async summarizeAgentCheckpoints() {
    const byOrg = new Map<
      string,
      { organizationId: string; checkpoints: number; inputTokens: number; outputTokens: number; creditCents: number }
    >();

    for (const cp of this.agentCheckpoints.values()) {
      const entry = byOrg.get(cp.organizationId) ?? {
        organizationId: cp.organizationId,
        checkpoints: 0,
        inputTokens: 0,
        outputTokens: 0,
        creditCents: 0,
      };
      entry.checkpoints += 1;
      entry.inputTokens += cp.inputTokens;
      entry.outputTokens += cp.outputTokens;
      entry.creditCents += cp.creditCents;
      byOrg.set(cp.organizationId, entry);
    }

    return [...byOrg.values()].sort((a, b) => b.creditCents - a.creditCents);
  }

  async purgeAgentCheckpoints(input: { before: string; dryRun: boolean }) {
    const beforeMs = new Date(input.before).getTime();

    const matches = [...this.agentCheckpoints.values()].filter(
      (cp) => new Date(cp.startedAt).getTime() < beforeMs && (cp.status === 'COMPLETED' || cp.status === 'FAILED'),
    );

    if (!input.dryRun) {
      for (const cp of matches) {
        this.agentCheckpoints.delete(cp.id);
      }
    }

    return { count: matches.length };
  }

  async listModelConfigs(options?: { enabledOnly?: boolean }) {
    let configs = [...this.modelConfigs.values()];

    if (options?.enabledOnly) {
      const enabledProviders = new Set(
        [...this.providerConfigs.values()].filter((p) => p.enabled).map((p) => p.provider),
      );
      configs = configs.filter((m) => m.enabled && m.provider && enabledProviders.has(m.provider));
    }

    return configs.sort((a, b) => a.modelId.localeCompare(b.modelId));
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
    const provider =
      this.providerConfigs.get(input.provider) ??
      (await this.upsertProviderConfig({ provider: input.provider, displayName: input.provider }));

    const key = `${provider.id}:${input.modelId}`;
    const existing = this.modelConfigs.get(key);
    const ts = now();

    const config: ModelConfigRecord = {
      id: existing?.id ?? id('model'),
      providerConfigId: provider.id,
      provider: input.provider,
      modelId: input.modelId,
      displayName: input.displayName,
      enabled: input.enabled ?? existing?.enabled ?? false,
      enabledPlans: input.enabledPlans,
      isHighPower: input.isHighPower ?? existing?.isHighPower ?? false,
      supportsThinking: input.supportsThinking ?? existing?.supportsThinking ?? false,
      inputCentsPerM: input.inputCentsPerM,
      outputCentsPerM: input.outputCentsPerM,
      contextWindow: input.contextWindow,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
    };
    this.modelConfigs.set(key, config);

    return config;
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
    const plan: BillingPlanRecord = { id: this.billingPlans.get(input.key)?.id ?? id('plan'), ...input };
    this.billingPlans.set(input.key, plan);

    return plan;
  }

  async listBillingPlans() {
    return [...this.billingPlans.values()];
  }

  async getBillingPlan(key: PlanKey) {
    return this.billingPlans.get(key);
  }

  async upsertBillingCustomer(input: { organizationId: string; provider: string; externalId: string }) {
    const existing = this.billingCustomers.get(input.organizationId);

    const customer: BillingCustomerRecord = {
      id: existing?.id ?? id('customer'),
      ...input,
      createdAt: existing?.createdAt ?? now(),
    };
    this.billingCustomers.set(input.organizationId, customer);

    return customer;
  }

  async getBillingCustomer(organizationId: string) {
    return this.billingCustomers.get(organizationId);
  }

  async findOrganizationIdByBillingCustomer(provider: string, externalId: string) {
    for (const customer of this.billingCustomers.values()) {
      if (customer.provider === provider && customer.externalId === externalId) {
        return customer.organizationId;
      }
    }

    return undefined;
  }

  async findOrganizationIdBySubscriptionExternalId(externalId: string) {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.externalId === externalId) {
        return subscription.organizationId;
      }
    }

    return undefined;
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
  }) {
    const plan =
      this.billingPlans.get(input.planKey) ??
      (await this.upsertBillingPlan({ key: input.planKey, name: input.planKey, monthlyCents: 0, limits: {} }));
    const existing = [...this.subscriptions.values()].find(
      (subscription) =>
        (input.externalId && subscription.externalId === input.externalId) ||
        subscription.organizationId === input.organizationId,
    );
    const subscription: SubscriptionRecord = {
      id: existing?.id ?? id('sub'),
      organizationId: input.organizationId,
      planId: plan.id,
      planKey: input.planKey,
      externalId: input.externalId ?? existing?.externalId,
      status: input.status,
      cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? false,
      trialEndsAt: input.trialEndsAt?.toISOString(),
      currentPeriodStart: input.currentPeriodStart?.toISOString(),
      currentPeriodEnd: input.currentPeriodEnd?.toISOString(),
      createdAt: existing?.createdAt ?? now(),
      updatedAt: now(),
    };
    this.subscriptions.set(subscription.id, subscription);

    return subscription;
  }

  async getSubscription(organizationId: string) {
    return [...this.subscriptions.values()].find((subscription) => subscription.organizationId === organizationId);
  }

  async listAdminSubscriptions() {
    return [...this.subscriptions.values()];
  }

  async recordUsageEvent(input: {
    organizationId: string;
    userId?: string;
    type: string;
    quantity?: number;
    metadata?: unknown;
  }) {
    const event: UsageEventRecord = {
      id: id('usage'),
      organizationId: input.organizationId,
      userId: input.userId,
      type: input.type,
      quantity: input.quantity ?? 1,
      metadata: input.metadata,
      createdAt: now(),
    };
    this.usageEvents.set(event.id, event);

    return event;
  }

  async listUsageEvents(organizationId: string) {
    return [...this.usageEvents.values()].filter((event) => event.organizationId === organizationId);
  }

  async hasUsageEventSince(organizationId: string, type: string, sinceMs: number) {
    return [...this.usageEvents.values()].some(
      (event) =>
        event.organizationId === organizationId &&
        event.type === type &&
        new Date(event.createdAt).getTime() >= sinceMs,
    );
  }

  async sumUsage(organizationId: string, type: string, since?: Date) {
    return [...this.usageEvents.values()]
      .filter(
        (event) =>
          event.organizationId === organizationId &&
          event.type === type &&
          (!since || new Date(event.createdAt).getTime() >= since.getTime()),
      )
      .reduce((sum, event) => sum + event.quantity, 0);
  }

  async createQuotaOverride(input: {
    organizationId: string;
    key: QuotaKey;
    limit: number;
    reason: string;
    createdByUserId?: string;
    expiresAt?: Date;
  }) {
    const override: QuotaOverrideRecord = {
      id: id('quota_override'),
      ...input,
      expiresAt: input.expiresAt?.toISOString(),
      createdAt: now(),
    };
    this.quotaOverrides.set(override.id, override);

    return override;
  }

  async listQuotaOverrides(organizationId: string) {
    return [...this.quotaOverrides.values()].filter((override) => override.organizationId === organizationId);
  }

  async getQuotaOverride(organizationId: string, key: QuotaKey) {
    return [...this.quotaOverrides.values()]
      .filter(
        (override) =>
          override.organizationId === organizationId &&
          override.key === key &&
          (!override.expiresAt || new Date(override.expiresAt).getTime() > Date.now()),
      )
      .at(-1);
  }

  async recordStripeEvent(input: { id: string; organizationId?: string; type: string; payload: unknown }) {
    const existing = this.stripeEvents.get(input.id);

    if (existing) {
      return { event: existing, created: false };
    }

    const event: StripeEventRecord = { ...input, processedAt: now() };
    this.stripeEvents.set(event.id, event);

    return { event, created: true };
  }

  async deleteStripeEvent(id: string): Promise<void> {
    this.stripeEvents.delete(id);
  }

  readonly stripeWebhookFailures = new Map<string, StripeWebhookFailureRecord>();

  async recordStripeWebhookFailure(input: { eventId: string; type: string; payload: unknown; error: string }) {
    const existing = this.stripeWebhookFailures.get(input.eventId);

    const failure: StripeWebhookFailureRecord = existing
      ? {
          ...existing,
          attempts: existing.attempts + 1,
          lastError: input.error,
          payload: input.payload,
          failedAt: now(),
          resolvedAt: undefined,
        }
      : {
          id: `swf_${this.stripeWebhookFailures.size + 1}`,
          eventId: input.eventId,
          type: input.type,
          payload: input.payload,
          attempts: 1,
          lastError: input.error,
          failedAt: now(),
          resolvedAt: undefined,
        };

    this.stripeWebhookFailures.set(input.eventId, failure);

    return failure;
  }

  async listStripeWebhookFailures(options?: { includeResolved?: boolean; limit?: number }) {
    return [...this.stripeWebhookFailures.values()]
      .filter((failure) => options?.includeResolved || !failure.resolvedAt)
      .sort((a, b) => new Date(b.failedAt).getTime() - new Date(a.failedAt).getTime())
      .slice(0, options?.limit ?? 50);
  }

  async getStripeWebhookFailure(eventId: string) {
    return this.stripeWebhookFailures.get(eventId);
  }

  async resolveStripeWebhookFailure(eventId: string): Promise<void> {
    const failure = this.stripeWebhookFailures.get(eventId);

    if (failure && !failure.resolvedAt) {
      this.stripeWebhookFailures.set(eventId, { ...failure, resolvedAt: now() });
    }
  }

  readonly samlAssertions = new Set<string>();

  async recordSamlAssertionConsumption(input: { organizationId: string; assertionId: string; expiresAt: Date }) {
    const key = `${input.organizationId}:${input.assertionId}`;

    if (this.samlAssertions.has(key)) {
      return { created: false };
    }

    this.samlAssertions.add(key);

    return { created: true };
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
    const existing = this.emailDeliveryEvents.find(
      (event) => event.provider === input.provider && event.providerEventId === input.providerEventId,
    );

    if (existing) {
      return { event: existing, created: false };
    }

    const event: EmailDeliveryEventRecord = {
      id: id('email_event'),
      provider: input.provider,
      providerEventId: input.providerEventId,
      type: input.type,
      email: input.email,
      emailMessageId: input.emailMessageId,
      subject: input.subject,
      fromAddress: input.fromAddress,
      payload: input.payload,
      receivedAt: now(),
    };
    this.emailDeliveryEvents.push(event);

    return { event, created: true };
  }

  async listEmailDeliveryEvents(filter?: { email?: string; type?: string; emailMessageId?: string; limit?: number }) {
    const limit = Math.min(Math.max(filter?.limit ?? 100, 1), 500);

    return this.emailDeliveryEvents
      .filter((event) => {
        if (filter?.email && event.email !== filter.email) {
          return false;
        }

        if (filter?.type && event.type !== filter.type) {
          return false;
        }

        if (filter?.emailMessageId && event.emailMessageId !== filter.emailMessageId) {
          return false;
        }

        return true;
      })
      .slice()
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, limit);
  }

  async recordAudit(event: AuditEvent) {
    this.auditLogs.push({ ...event, id: id('audit'), metadata: redactAuditMetadata(event.metadata), createdAt: now() });
  }

  async listAuditLogs(organizationId?: string) {
    return this.auditLogs.filter((event) => !organizationId || event.organizationId === organizationId);
  }

  async listSecurityAuditEvents() {
    return this.auditLogs.filter(
      (event) => event.action.startsWith('auth.') || event.action.includes('security') || event.action.includes('mfa'),
    );
  }

  async listAdminUsers() {
    return [...this.users.values()];
  }

  async listAdminUsersPage(options: {
    page: number;
    pageSize: number;
    sort: 'name' | 'email' | 'createdAt';
    direction: 'asc' | 'desc';
    query?: string;
  }) {
    const query = options.query?.toLowerCase();

    const filtered = [...this.users.values()].filter(
      (user) => !query || user.name?.toLowerCase().includes(query) || user.email?.toLowerCase().includes(query),
    );

    const sortValue = (user: { name?: string | null; email?: string; createdAt?: string }) =>
      options.sort === 'name'
        ? (user.name ?? '')
        : options.sort === 'email'
          ? (user.email ?? '')
          : (user.createdAt ?? '');

    filtered.sort((a, b) =>
      options.direction === 'asc' ? sortValue(a).localeCompare(sortValue(b)) : sortValue(b).localeCompare(sortValue(a)),
    );

    const start = (options.page - 1) * options.pageSize;

    return { users: filtered.slice(start, start + options.pageSize), total: filtered.length };
  }

  async listAdminOrganizations() {
    return [...this.organizations.values()];
  }

  async listAdminProjects() {
    return [...this.projects.values()];
  }

  async listAdminWorkspaces() {
    return [...this.workspaces.values()];
  }

  async listAdminDeployments() {
    return [...this.deployments.values()];
  }

  async listAdminSupportTickets() {
    return [...this.supportTickets.values()];
  }

  async listAdminUsageEvents() {
    return [...this.usageEvents.values()];
  }

  async listAdminAiCosts() {
    return [...this.aiCostLedger.values()];
  }

  async compareWorkspaceWakeFence(id: string, expected: string | null, next: string | null): Promise<boolean> {
    const workspace = this.workspaces.get(id);
    if (
      !workspace ||
      (workspace.passiveWakeFence ?? null) !== expected ||
      (next?.startsWith('stopping:') && workspace.runtimeAdmissionRequests?.length)
    ) {
      return false;
    }
    workspace.passiveWakeFence = next ?? undefined;
    return true;
  }

  async beginWorkspaceAdmissionRequest(
    workspaceId: string,
    requestId: string,
    expectedOrganizationId: string,
    expectedFence?: string | null,
  ): Promise<void> {
    const workspace = this.workspaces.get(workspaceId);

    if (!workspace) {
      throw new Error('Workspace not found');
    }

    await this.withSerializedMutation(`project-owner:${workspace.projectId}`, async () => {
      const project = this.projects.get(workspace.projectId);

      if (project?.organizationId !== expectedOrganizationId) {
        throw Object.assign(new Error(appPublicEnglish('WORKSPACE_PROJECT_MISMATCH')), {
          statusCode: 409,
          code: 'WORKSPACE_PROJECT_MISMATCH',
        });
      }

      if (project.deletedAt || project.runtimeDeletionPending) {
        throw Object.assign(new Error(appPublicEnglish('PROJECT_DELETION_PENDING')), {
          statusCode: 409,
          code: 'PROJECT_DELETION_PENDING',
        });
      }

      if (expectedFence !== undefined && (workspace.passiveWakeFence ?? null) !== expectedFence) {
        throw Object.assign(new Error(appPublicEnglish('WORKSPACE_TRANSITION_IN_PROGRESS')), {
          statusCode: 409, code: 'WORKSPACE_TRANSITION_IN_PROGRESS',
        });
      }

      workspace.runtimeAdmissionRequests = [...(workspace.runtimeAdmissionRequests ?? []), requestId];
    });
  }

  async completeWorkspaceAdmissionRequest(workspaceId: string, requestId: string): Promise<void> {
    const workspace = this.workspaces.get(workspaceId);

    if (!workspace) {
      throw new Error('Workspace not found');
    }

    workspace.runtimeAdmissionRequests = workspace.runtimeAdmissionRequests?.filter((id) => id !== requestId);
  }

  async updateWorkspaceStatus(input: { workspaceId: string; status: WorkspaceRecord['status'] }) {
    const workspace = this.workspaces.get(input.workspaceId);

    if (!workspace) {
      throw Object.assign(new Error('Workspace not found'), { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' });
    }

    workspace.status = input.status;

    return workspace;
  }

  async updateSupportTicket(input: { ticketId: string; status: SupportTicketRecord['status']; response?: string }) {
    const ticket = this.supportTickets.get(input.ticketId);

    if (!ticket) {
      throw Object.assign(new Error('Support ticket not found'), { statusCode: 404, code: 'SUPPORT_TICKET_NOT_FOUND' });
    }

    ticket.status = input.status;

    // Stamp the FIRST admin response only — later responses keep the SLA mark.
    if (input.response && !ticket.firstResponseAt) {
      ticket.firstResponseAt = now();
    }

    return ticket;
  }

  async assignSupportTicket(input: { ticketId: string; assigneeUserId?: string }) {
    const ticket = this.supportTickets.get(input.ticketId);

    if (!ticket) {
      throw Object.assign(new Error('Support ticket not found'), { statusCode: 404, code: 'SUPPORT_TICKET_NOT_FOUND' });
    }

    ticket.assigneeUserId = input.assigneeUserId;

    return ticket;
  }

  async listSecurityEventResolutions() {
    return [...this.securityEventResolutions.values()];
  }

  async resolveSecurityEvent(input: { auditLogId: string; note?: string; resolvedByUserId?: string }) {
    const existing = this.securityEventResolutions.get(input.auditLogId);

    const record: SecurityEventResolutionRecord = {
      id: existing?.id ?? id('sec_res'),
      auditLogId: input.auditLogId,
      resolved: true,
      note: input.note,
      resolvedByUserId: input.resolvedByUserId,
      resolvedAt: now(),
      createdAt: existing?.createdAt ?? now(),
    };
    this.securityEventResolutions.set(input.auditLogId, record);

    return record;
  }

  async updateAbuseEvent(input: { abuseEventId: string; resolved?: boolean; disposition?: string }) {
    const event = this.abuseEvents.get(input.abuseEventId);

    if (!event) {
      throw Object.assign(new Error('Abuse event not found'), { statusCode: 404, code: 'ABUSE_EVENT_NOT_FOUND' });
    }

    const updated: AbuseEventRecord = {
      ...event,
      resolved: input.resolved ?? true,
      resolvedAt: now(),
      ...(input.disposition ? { disposition: input.disposition } : {}),
    };
    this.abuseEvents.set(input.abuseEventId, updated);

    return updated;
  }

  async recordAdminAudit(event: AdminAuditLogRecord) {
    this.adminAuditLogs.push({ ...event, metadata: redactAuditMetadata(event.metadata), createdAt: now() });
  }

  async listAdminAuditLogs() {
    return this.adminAuditLogs;
  }

  async redactAuditLogs(input: { organizationId?: string; actorUserId?: string; before?: string }) {
    if (!input.organizationId && !input.actorUserId) {
      return { redacted: 0 };
    }

    const before = input.before ? new Date(input.before) : undefined;
    const beforeMs = before && !Number.isNaN(before.getTime()) ? before.getTime() : undefined;

    let redacted = 0;

    for (const event of this.auditLogs) {
      if (input.organizationId && event.organizationId !== input.organizationId) {
        continue;
      }

      if (input.actorUserId && event.actorUserId !== input.actorUserId) {
        continue;
      }

      if (beforeMs !== undefined) {
        const createdAt = (event as AuditEvent & { createdAt?: string }).createdAt;
        const createdMs = createdAt ? new Date(createdAt).getTime() : undefined;

        if (createdMs === undefined || createdMs >= beforeMs) {
          continue;
        }
      }

      if (event.ipAddress == null) {
        continue; // already redacted — keep the count truthful
      }

      event.ipAddress = undefined;
      event.metadata = { redacted: true };
      redacted += 1;
    }

    return { redacted };
  }
}
