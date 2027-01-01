import { useStore } from '@nanostores/react';
import {
  BarChart3,
  Boxes,
  ChevronDown,
  Cog,
  Gamepad2,
  Github,
  Globe2,
  ImagePlus,
  Loader2,
  Palette,
  Paperclip,
  PenTool,
  Play,
  Presentation,
  RefreshCw,
  Rocket,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Table2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ClientActionFunctionArgs, MetaFunction } from 'react-router';
import {
  Form,
  isRouteErrorResponse,
  Link,
  useActionData,
  useLoaderData,
  useLocation,
  useNavigation,
  useRevalidator,
  useRouteError,
  useSubmit,
} from 'react-router';
import { IdeaGallery, useIdeaPicker } from '~/components/IdeaGallery';
import { AppShell, TemplateGallery } from '~/components/dashboard/SaaSLayout';
import { readPersistedModelId } from '~/components/marketing/ecode-exact/resolve-preferred-model';
import { ToggleGroup, ToggleGroupItem } from '~/components/ui';
import { firstIdeaDigest } from '~/lib/chat/first-idea-provenance';
import { consignePremierProjet } from '~/lib/common/prompts/premier-projet';
import {
  apiErrorMessage,
  apiRequest,
  firstOrganization,
  formObject,
  isApiResponse,
  json,
  loginRedirectFromRequest,
  redirect,
  type EnterpriseActionArgs,
  type EnterpriseLoaderArgs,
} from '~/lib/enterprise-api.server';
import { firstIdea, observeFirstIdeaLogout } from '~/lib/first-idea';
import { localizeModelInfo, localizeProviderInfo, resolveModelApiLanguage } from '~/lib/i18n/catalogs/model-api';
import {
  formatProjectCopyPlural,
  formatProjectPromptCost,
  formatProjectUserAreaList,
  formatProjectUserAreaNumber,
  getProjectCreationCopy,
  interpolateProjectCopy,
  projectUserAreaEn,
  resolveProjectUserAreaLanguage,
  type ProjectCreationCopy,
  type ProjectUserAreaLanguage,
} from '~/lib/i18n/catalogs/project-user-area';
import { resolveRequestLocale } from '~/lib/i18n/request-locale';
import { getEcodeTemplateById } from '~/lib/marketing/ecode-template-catalog.server';
import { LLMManager } from '~/lib/modules/llm/manager';
import { fetchAdminEnabledProviders } from '~/lib/modules/llm/provider-visibility.server';
import type { ModelInfo } from '~/lib/modules/llm/types';
import { detectApplePlatform, submitShortcutLabel as resolveSubmitShortcutLabel } from '~/lib/platform-shortcut';
import { effacerLeJetonDuRelais, lireLeJetonDuRelais } from '~/lib/relais-idee.server';
import { providersStore } from '~/lib/stores/settings';
import type { ProviderInfo } from '~/types/model';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, PROVIDER_LIST } from '~/utils/constants';
import { acknowledgeIdeaHandoff, prepareIdeaHandoff, REGISTRATION_DRAFT_KEY } from '~/utils/idee-relayee';
import { clearModelHandoff, readModelHandoff, resolveHandoffModelSelection } from '~/utils/model-handoff';
import { projectIdePath } from '~/utils/project-url';
import { categorizeProjectsNewError, type ProjectsNewErrorDescriptor } from '~/utils/projects-new-error';
import {
  findRecentlyCreatedAiProject,
  mayHaveCreatedProject,
  type RecoverableProject,
} from '~/utils/projects-new-recover';
import { estimatePromptCost } from '~/utils/prompt-cost';
import { detectPromptLanguage } from '~/utils/prompt-language';
import { moderateProjectPrompt, type ModerationCategory } from '~/utils/prompt-moderation.server';
import {
  PROMPT_MAX_CHARS,
  PROMPT_MAX_LINES,
  PROMPT_MIN_WORDS,
  validateProjectPrompt,
  type PromptValidationErrorCode,
  type PromptValidationWarningCode,
} from '~/utils/prompt-validation';

export const meta: MetaFunction = ({ matches }) => {
  const rootData = matches.find((match) => match.id === 'root')?.data as { language?: string } | undefined;

  return [{ title: getProjectCreationCopy(rootData?.language).metaTitle }];
};

type Project = { id: string; slug?: string };
type ProjectCreationResult = { project: Project };
type PendingProjectPrompt = {
  id: string;
  prompt: string;
  model: string;
  provider: string;
  createdAt: string;
  aiFallback?: boolean;
  aiFallbackReason?: string;
};
type ArtifactCategoryId = keyof ProjectCreationCopy['artifacts'];
type ArtifactCategory = {
  id: ArtifactCategoryId;
  label: string;
  icon: LucideIcon;
  prompts: readonly string[];
  framework: string;
  generationHint: string;
};

type ArtifactCategoryDefinition = Omit<ArtifactCategory, 'label' | 'prompts'>;

const artifactCategoryDefinitions: readonly ArtifactCategoryDefinition[] = [
  {
    id: 'web',
    icon: Globe2,
    framework: 'React + Vite + TypeScript',
    generationHint:
      'Build this as a React/Vite web application with TypeScript, sized to the idea, with a live preview that starts with npm run dev.',
  },
  {
    id: 'mobile',
    icon: Smartphone,
    framework: 'Expo + React Native',
    generationHint:
      'Build this as a mobile-first Expo/React Native compatible PWA experience with polished navigation, touch-first interactions, realistic lists, and web preview compatibility.',
  },
  {
    id: 'slides',
    icon: Presentation,
    framework: 'Reveal.js-style React deck',
    generationHint:
      'Build this as an executive-grade presentation app with responsive slides, speaker-ready narrative, charts, agenda controls, and polished boardroom visual hierarchy.',
  },
  {
    id: 'animation',
    icon: Play,
    framework: 'React + CSS motion',
    generationHint:
      'Build this as an interactive animation project with performant CSS/React motion, timeline controls, reduced-motion support, and smooth 60fps interactions.',
  },
  {
    id: 'design',
    icon: Palette,
    framework: 'React design canvas',
    generationHint:
      'Build this as a visual design tool or design system with real controls, token panels, accessible component states, export-oriented UI, and premium craft.',
  },
  {
    id: 'data',
    icon: BarChart3,
    framework: 'React + chart components',
    generationHint:
      'Build this as a data visualization app with executive dashboards, charts, filters, import/API-ready data adapters, and explicit loading/empty/error/success states.',
  },
  {
    id: 'automation',
    icon: Cog,
    framework: 'Node.js workflow UI',
    generationHint:
      'Build this as an automation workflow app with job states, logs, retries, configuration, auditability, queue health, and operational status views.',
  },
  {
    id: 'game',
    icon: Gamepad2,
    framework: 'Three.js + React',
    generationHint:
      'Build this as an interactive game or 3D scene with working controls, visible gameplay, optimized rendering, responsive canvas sizing, and a clear HUD.',
  },
  {
    id: 'document',
    icon: PenTool,
    framework: 'React document editor',
    generationHint:
      'Build this as a document editor or writing tool with editing, preview, version/status UI, export-oriented controls, and robust empty/error states.',
  },
  {
    id: 'spreadsheet',
    icon: Table2,
    framework: 'React data grid',
    generationHint:
      'Build this as a spreadsheet/data-grid app with editable cells, formulas or table operations, filters, validation, keyboard-friendly controls, and realistic datasets.',
  },
];

const artifactCategories: readonly ArtifactCategory[] = artifactCategoryDefinitions.map((category) => ({
  ...category,
  ...projectUserAreaEn.projectUserArea.creation.artifacts[category.id],
}));

const preferredProviderOrder = [
  'Anthropic',
  'OpenAI',
  'Google',
  'Github',
  'OpenRouter',
  'Mistral',
  'Deepseek',
  'Groq',
  'Together',
  'Cerebras',
  'Fireworks',
  'xAI',
  'XAI',
  'Moonshot',
  'Z.ai',
  'ZAI',
  'Cohere',
  'HuggingFace',
  'Hyperbolic',
  'Perplexity',
  'AmazonBedrock',
  'Ollama',
  'LMStudio',
  'OpenAILike',
];

const providerOptions = PROVIDER_LIST.filter((provider) => provider.staticModels?.length > 0).sort((left, right) => {
  const leftIndex = preferredProviderOrder.indexOf(left.name);
  const rightIndex = preferredProviderOrder.indexOf(right.name);

  return (leftIndex === -1 ? 999 : leftIndex) - (rightIndex === -1 ? 999 : rightIndex);
});

const fallbackProvider =
  providerOptions.find((provider) => provider.staticModels.some((model) => model.name === DEFAULT_MODEL)) ??
  providerOptions.find((provider) => provider.name === DEFAULT_PROVIDER.name) ??
  providerOptions[0];
const fallbackModel =
  fallbackProvider?.staticModels.find((model) => model.name === DEFAULT_MODEL) ?? fallbackProvider?.staticModels[0];

function knownProviderForName(providerName?: string) {
  return PROVIDER_LIST.find((provider) => provider.name === providerName) ?? fallbackProvider ?? DEFAULT_PROVIDER;
}

type ModelsPayload = {
  modelList: ModelInfo[];
  providers: ProviderInfo[];
  defaultProvider: ProviderInfo;
};

const heroAttachShortcuts: ReadonlyArray<{
  to: string;
  icon: LucideIcon;
  copyKey: keyof ProjectCreationCopy['attachments'];
}> = [
  {
    to: '/import-zip',
    icon: Paperclip,
    copyKey: 'archive',
  },
  {
    to: '/import-github',
    icon: Github,
    copyKey: 'github',
  },
  {
    to: '/import-zip',
    icon: ImagePlus,
    copyKey: 'design',
  },
  {
    to: '/import',
    icon: Boxes,
    copyKey: 'import',
  },
];

function projectNameFromPrompt(prompt: string, fallbackName: string) {
  const normalized = prompt
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 5)
    .join(' ');

  return normalized || fallbackName;
}

function localizedPromptIssue(
  code: PromptValidationErrorCode | PromptValidationWarningCode,
  copy: ProjectCreationCopy,
  language: ProjectUserAreaLanguage,
  counts: { characters: number; lines: number },
): string {
  const number = (value: number) => formatProjectUserAreaNumber(value, language);

  switch (code) {
    case 'empty':
      return copy.validation.empty;
    case 'too_short':
      return interpolateProjectCopy(copy.validation.tooShort, { minimum: number(PROMPT_MIN_WORDS) });
    case 'too_long':
      return interpolateProjectCopy(copy.validation.tooLong, {
        maximum: number(PROMPT_MAX_CHARS),
        characters: number(counts.characters),
      });
    case 'too_many_lines':
      return interpolateProjectCopy(copy.validation.tooManyLines, {
        lines: number(counts.lines),
        maximum: number(PROMPT_MAX_LINES),
      });
    case 'non_printable_stripped':
      return copy.validation.nonPrintable;
    case 'injection_pattern':
      return copy.validation.injection;
    default:
      return copy.validation.empty;
  }
}

function localizedModerationCategories(
  categories: readonly ModerationCategory[],
  copy: ProjectCreationCopy,
  language: ProjectUserAreaLanguage,
): string {
  return formatProjectUserAreaList(
    categories.map((category) => copy.moderation.categories[category]),
    language,
  );
}

function createPendingPromptId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function queueProjectPrompt(
  request: Request,
  projectId: string,
  pendingPrompt: PendingProjectPrompt,
  offset: number,
) {
  await apiRequest(request, `/projects/${projectId}/ide-state`, {
    method: 'PUT',
    body: JSON.stringify({
      state: {
        chat: {
          pendingPrompt,
          firstProjectIdea: {
            messageId: pendingPrompt.id,
            offset,
            contentSha256: firstIdeaDigest(pendingPrompt.prompt, offset),
          },
        },
      },
    }),
  });
}

async function projectQuotaActionMessage(error: unknown, copy: ProjectCreationCopy) {
  if (!isApiResponse(error, 402) && !isApiResponse(error, 429)) {
    return undefined;
  }

  const message = await apiErrorMessage(error, '');

  return /quota exceeded for projects\.count/i.test(message) ? copy.errors.projectQuota : undefined;
}

/*
 * Re-fetch the org's projects so a lost from-ai response can be reconciled
 * against what the server actually persisted. Best-effort: if this listing
 * itself fails we return an empty array and the caller falls back to its
 * normal empty-project path.
 */
async function listOrgProjects(request: Request, orgId: string): Promise<RecoverableProject[]> {
  try {
    const { projects } = await apiRequest<{ projects: RecoverableProject[] }>(request, `/orgs/${orgId}/projects`);

    return Array.isArray(projects) ? projects : [];
  } catch {
    return [];
  }
}

async function createProjectOrReturnFormError(
  request: Request,
  path: string,
  body: Record<string, unknown>,
  copy: ProjectCreationCopy,
): Promise<{ ok: true; result: ProjectCreationResult } | { ok: false; error: string; quota?: true }> {
  try {
    return {
      ok: true,
      result: await apiRequest<ProjectCreationResult>(request, path, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    };
  } catch (error) {
    if (isApiResponse(error, 403)) {
      const payload: unknown = await error
        .clone()
        .json()
        .catch(() => null);

      if (typeof payload === 'object' && payload !== null && 'code' in payload && payload.code === 'RBAC_FORBIDDEN') {
        return { ok: false, error: copy.errors.projectCreationForbidden };
      }
    }

    const quotaMessage = await projectQuotaActionMessage(error, copy);

    if (quotaMessage) {
      return { ok: false, error: quotaMessage, quota: true };
    }

    throw error;
  }
}

type ProjectsNewActionError = { error: string; kind?: 'quota' };

/*
 * Builds the inline action-error payload from a failed creation attempt.
 * A quota failure carries a `kind:'quota'` flag so the form can render the
 * same actionable upgrade buttons the ErrorBoundary shows, instead of an
 * inert wall of text.
 */
function projectCreateActionError(failed: { error: string; quota?: true }): ProjectsNewActionError {
  return failed.quota ? { error: failed.error, kind: 'quota' } : { error: failed.error };
}

async function requireFirstOrganization(request: Request) {
  try {
    return await firstOrganization(request);
  } catch (error) {
    if (isApiResponse(error, 401) || isApiResponse(error, 403)) {
      throw loginRedirectFromRequest(request);
    }

    throw error;
  }
}

type IdeeRelayeeParLeServeur = { idea: string; mode?: string; model?: string; provider?: string };

/*
 * Resolve the session before touching either one-shot handoff. An organization
 * alone does not identify the owner of a draft.
 */
async function projectIdentity(request: Request) {
  try {
    const identity = await apiRequest<{ user?: { id?: string } }>(request, '/auth/me');
    const id = identity?.user?.id;

    if (typeof id === 'string' && id.trim()) {
      return id;
    }
  } catch (error) {
    // Preserve login and MFA redirects and definitive permission failures.
    if (error instanceof Response && error.status < 500 && error.status !== 429 && error.status !== 408) {
      throw error;
    }

    if (request.signal.aborted) {
      throw error;
    }
  }

  return null;
}

export async function loader({ request, context }: EnterpriseLoaderArgs) {
  await requireFirstOrganization(request);

  const userId = await projectIdentity(request);

  if (!userId) {
    throw Response.json(
      { code: 'PROJECT_IDENTITY_UNAVAILABLE' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const language = resolveModelApiLanguage(resolveRequestLocale(request).language);

  /*
   * The homepage "Describe the app you want to build" form forwards its text as ?prompt=, and the
   * signup flow carries it through to here after registration. Seed the composer with it so a visitor
   * who typed an idea on the landing page doesn't have to retype it.
   */
  const params = new URL(request.url).searchParams;
  const requestedPrompt = params.get('prompt')?.trim() ?? '';
  const registrationDraft = params.get('draft') === 'registration';

  const serverEnv = context.cloudflare?.env as unknown as Record<string, string> | undefined;
  const llmManager = LLMManager.getInstance(serverEnv);
  const allProviders = llmManager.getAllProviders();
  const defaultProvider = llmManager.getDefaultProvider();

  const providers = allProviders.map((provider) =>
    localizeProviderInfo(
      {
        name: provider.name,
        staticModels: provider.staticModels,
        getApiKeyLink: provider.getApiKeyLink,
        labelForGetApiKey: provider.labelForGetApiKey,
        icon: provider.icon,
      },
      language,
    ),
  );

  /*
   * Hide providers an admin disabled (admin visibility toggle). Fail-open: a null
   * set (table broken/empty) or an empty filtered result leaves the full list so
   * the composer never ends up with zero selectable providers.
   */
  const adminEnabled = await fetchAdminEnabledProviders(request);
  const filteredProviders = adminEnabled ? providers.filter((provider) => adminEnabled.has(provider.name)) : providers;
  const visibleProviders = filteredProviders.length > 0 ? filteredProviders : providers;
  const fullModelList = llmManager.getStaticModelList().map((model) => localizeModelInfo(model, language));

  const visibleModelList =
    adminEnabled && filteredProviders.length > 0
      ? fullModelList.filter((model) => !model.provider || adminEnabled.has(model.provider))
      : fullModelList;

  /*
   * BUG-QA0928-IDEE-PERDUE-INSCRIPTION, seconde moitié — l'idée tapée sur
   * l'accueil de `e-code.ai` arrive ici par un JETON (cookie de domaine), l'idée
   * elle-même étant gardée par l'API. Rendue une seule fois ; le cookie est
   * effacé dans la même réponse. Jamais soumise toute seule : ce cookie se pose
   * sur tout `.e-code.ai`, un tiers pourrait donc en glisser un — le composeur
   * est pré-rempli, l'utilisateur décide.
   */
  const jetonDuRelais = lireLeJetonDuRelais(request);
  const entetes = new Headers();

  let ideeRelayee: IdeeRelayeeParLeServeur | null = null;

  if (jetonDuRelais) {
    entetes.append('set-cookie', effacerLeJetonDuRelais(request));

    try {
      ideeRelayee = await apiRequest<IdeeRelayeeParLeServeur>(request, '/idea-relays/consume', {
        method: 'POST',
        redirectOn401: false,
        body: JSON.stringify({ id: jetonDuRelais }),
      });
    } catch {
      // Expirée ou déjà rendue : rien à pré-remplir, le visiteur n'est pas bloqué pour autant.
      ideeRelayee = null;
    }
  }

  // A public template link seeds an editable brief. Never treat its slug as user text or a build request.
  const templateId = params.get('template');

  const template =
    templateId && !requestedPrompt && !registrationDraft && !ideeRelayee
      ? getEcodeTemplateById(templateId, language)
      : undefined;

  const initialPrompt = requestedPrompt || (template ? `${template.name} — ${template.description}` : '');

  return json<
    ModelsPayload & {
      userId: string | null;
      initialPrompt: string;
      registrationDraft: boolean;
      ideeRelayee: IdeeRelayeeParLeServeur | null;
    }
  >(
    {
      userId,
      modelList: visibleModelList,
      providers: visibleProviders,
      defaultProvider: localizeProviderInfo(
        {
          name: defaultProvider.name,
          staticModels: defaultProvider.staticModels,
          getApiKeyLink: defaultProvider.getApiKeyLink,
          labelForGetApiKey: defaultProvider.labelForGetApiKey,
          icon: defaultProvider.icon,
        },
        language,
      ),
      initialPrompt,
      registrationDraft,
      ideeRelayee,
    },
    { headers: entetes },
  );
}

export async function action({ request, context }: EnterpriseActionArgs) {
  const organization = await requireFirstOrganization(request);
  const language = resolveProjectUserAreaLanguage(resolveRequestLocale(request).language);
  const copy = getProjectCreationCopy(language);

  if (!(await projectIdentity(request))) {
    return json({ error: copy.errors.identityUnavailable.subtitle }, { status: 503 });
  }

  const body = formObject(await request.formData()) as {
    name?: string;
    prompt?: string;
    artifactType?: string;
    model?: string;
    provider?: string;
  };

  /*
   * Defense in depth: even though the client form enforces maxLength and
   * surfaces validation warnings, the action re-runs the validator against
   * the submitted body. This protects against direct API hits and against
   * stale client bundles that pre-date a stricter limit.
   */
  const promptValidation = validateProjectPrompt(body.prompt, { allowEmpty: true });

  if (promptValidation.errors.length > 0) {
    return {
      error: localizedPromptIssue(promptValidation.errors[0].code, copy, language, {
        characters: promptValidation.characterCount,
        lines: promptValidation.lineCount,
      }),
    };
  }

  const prompt = promptValidation.value || undefined;

  /*
   * Server-side content moderation via OpenAI's free `/v1/moderations`. The
   * helper fail-opens when no key is configured / OpenAI is unreachable so a
   * provider outage never blocks every project creation, but it returns
   * `checked: false` with a reason code we can log to telemetry. On a real
   * policy hit we surface the flagged category in the user-facing message.
   */
  const serverEnv = (context?.cloudflare?.env ?? {}) as unknown as Record<string, string | undefined>;

  const moderation = prompt
    ? await moderateProjectPrompt(prompt, { serverEnv, signal: AbortSignal.timeout(8_000) })
    : undefined;

  if (moderation && !moderation.allowed) {
    return {
      error: interpolateProjectCopy(copy.moderation.rejected, {
        categories: localizedModerationCategories(moderation.flaggedCategories, copy, language),
      }),
      moderation: {
        flaggedCategories: moderation.flaggedCategories,
        checked: moderation.checked,
      },
    };
  }

  const artifactCategory =
    artifactCategories.find((category) => category.id === body.artifactType) ?? artifactCategories[0];

  const selectedProvider = knownProviderForName(body.provider).name;
  const selectedModel = body.model?.trim() || fallbackModel?.name || DEFAULT_MODEL;

  /*
   * Detect the user's language so the agent answers in it. Only the
   * "reliable" branch — known language + enough characters — feeds the
   * hint, so we don't push the agent toward Esperanto on borderline
   * inputs.
   */
  const detectedLanguage = prompt ? detectPromptLanguage(prompt) : undefined;

  const languagePrefix =
    detectedLanguage && detectedLanguage.reliable && detectedLanguage.name
      ? `[Language: ${detectedLanguage.name}]\n\n`
      : '';

  const generationPrompt = prompt ? `${languagePrefix}${consignePremierProjet(prompt, artifactCategory)}` : '';
  const name = body.name?.trim() || (prompt ? projectNameFromPrompt(prompt, copy.defaultProjectName) : '');

  if (!name) {
    return { error: copy.errors.projectNameRequired };
  }

  let result: ProjectCreationResult;
  let aiGenerationFailed = false;
  let aiGenerationError: string | undefined;

  /*
   * True only when AI generation failed AND we could not recover the
   * server-committed project, so we created an EMPTY project as a fallback. This
   * (not aiGenerationFailed alone) is what the IDE surfaces as a visible warning
   * toast — a recovered project still has its generated content and shouldn't be
   * labelled "created empty".
   */
  let createdEmptyAiFallback = false;

  if (prompt) {
    const attemptStartedAt = Date.now();

    try {
      const created = await createProjectOrReturnFormError(
        request,
        `/orgs/${organization.id}/projects/from-ai`,
        {
          name,
          prompt: generationPrompt,
          artifactType: artifactCategory.id,
          framework: artifactCategory.framework,
          provider: selectedProvider,
          model: selectedModel,
        },
        copy,
      );

      if (!created.ok) {
        return projectCreateActionError(created);
      }

      result = created.result;
    } catch (error) {
      aiGenerationFailed = true;
      console.error('AI project generation failed:', error);
      aiGenerationError = copy.errors.aiGenerationFailed;

      /*
       * `from-ai` creates the project + consumes projects.count + returns 201
       * BEFORE the client reads the body. If the failure could have left a
       * project committed server-side (a lost response rather than an HTTP
       * error reply), re-fetch the org's projects and reuse the one this
       * request just created instead of creating a duplicate and
       * double-charging the quota.
       */
      const recovered = mayHaveCreatedProject(error)
        ? findRecentlyCreatedAiProject(await listOrgProjects(request, organization.id), { name, attemptStartedAt })
        : undefined;

      if (recovered) {
        result = { project: recovered };
      } else {
        // Fall back to creating an empty project so the user keeps their prompt and can retry inside the IDE.
        const created = await createProjectOrReturnFormError(
          request,
          `/orgs/${organization.id}/projects`,
          { name },
          copy,
        );

        if (!created.ok) {
          return projectCreateActionError(created);
        }

        result = created.result;
        createdEmptyAiFallback = true;
      }
    }
  } else {
    const created = await createProjectOrReturnFormError(request, `/orgs/${organization.id}/projects`, { name }, copy);

    if (!created.ok) {
      return projectCreateActionError(created);
    }

    result = created.result;
  }

  let promptQueueError: string | undefined;

  if (prompt) {
    const pendingPrompt: PendingProjectPrompt = {
      id: createPendingPromptId(),
      prompt: generationPrompt,
      model: selectedModel,
      provider: selectedProvider,
      createdAt: new Date().toISOString(),
      ...(aiGenerationFailed ? { aiFallback: true } : {}),
      ...(aiGenerationError ? { aiFallbackReason: aiGenerationError.slice(0, 240) } : {}),
    };

    try {
      await queueProjectPrompt(request, result.project.id, pendingPrompt, generationPrompt.length - prompt.length);
    } catch (error) {
      console.error('Initial project prompt queueing failed:', error);
      promptQueueError = copy.errors.promptQueueFailed;
    }
  }

  const ideParams = new URLSearchParams();

  if (promptQueueError) {
    ideParams.set('promptQueueError', promptQueueError.slice(0, 240));
  }

  /*
   * Surface AI-generation failure to the user: without these params the empty
   * fallback project loads silently and the user never learns generation failed
   * (they just see an empty IDE). Chat.client.tsx reads aiFallback/aiFallbackReason
   * and shows a warning toast on IDE mount.
   */
  if (createdEmptyAiFallback) {
    ideParams.set('aiFallback', 'true');

    if (aiGenerationError) {
      ideParams.set('aiFallbackReason', aiGenerationError.slice(0, 240));
    }
  }

  const ideUrl = projectIdePath(
    { id: result.project.id, slug: result.project.slug, organizationSlug: organization.slug },
    { searchParams: ideParams },
  );

  return redirect(ideUrl);
}

export async function clientAction({ request, serverAction }: ClientActionFunctionArgs) {
  const submittedDraft = firstIdea.current;
  const submission = request.method === 'POST' ? request.clone() : null;
  const registration = new URL(request.url).searchParams.get('draft') === 'registration';

  try {
    return await serverAction<typeof action>();
  } catch (result) {
    // React Router throws the server redirect. A login redirect or a failed create keeps the draft.
    const location = result instanceof Response ? result.headers.get('Location') : null;

    if (location && /^\/(?:@[^/?#]+\/[^/?#]+|projects\/[^/?#]+\/ide)(?:[?#]|$)/.test(location)) {
      if (!registration) {
        /*
         * Only the matching IDE redirect acknowledges this attempt. A failed
         * prompt queue or a newer landing handoff must keep its original text.
         */
        if (
          submission &&
          result instanceof Response &&
          (result.status === 302 || result.status === 303) &&
          !new URL(location, request.url).searchParams.has('promptQueueError')
        ) {
          try {
            const id = (await submission.formData()).get('ideaHandoffId');

            if (typeof id === 'string') {
              acknowledgeIdeaHandoff(sessionStorage, id);
            }
          } catch {
            // Storage failure must not interrupt the server redirect.
          }
        }

        if (firstIdea.current === submittedDraft) {
          firstIdea.current = null;
        }

        throw result;
      }

      try {
        sessionStorage.removeItem(REGISTRATION_DRAFT_KEY);
      } catch {
        // Storage failure must not interrupt the successful navigation.
      }
    }

    throw result;
  }
}

export default function NewProjectPage() {
  const { key } = useLocation();
  const { userId } = useLoaderData<typeof loader>();

  const { revalidate } = useRevalidator();
  const [discarding, setDiscarding] = useState(false);

  useEffect(
    () =>
      observeFirstIdeaLogout(() => {
        setDiscarding(true);
        void revalidate().finally(() => setDiscarding(false));
      }),
    [revalidate],
  );

  if (discarding) {
    return null;
  }

  return <NewProjectForm key={JSON.stringify([userId, key])} entry={key} />;
}

function NewProjectForm({ entry }: { entry: string }) {
  const { i18n } = useTranslation();
  const language = resolveProjectUserAreaLanguage(i18n.resolvedLanguage ?? i18n.language);
  const copy = getProjectCreationCopy(language);
  const initialModelsPayload = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>() as ProjectsNewActionError | undefined;
  const navigation = useNavigation();
  const providersSettings = useStore(providersStore);
  const isSubmitting = navigation.state === 'submitting';

  // L'idée arrivée d'un autre domaine est posée dans le composeur dès le rendu serveur, sans envoi automatique.
  const owner = initialModelsPayload.registrationDraft ? null : initialModelsPayload.userId;
  const draft = firstIdea.current;
  const restored = owner && draft?.userId === owner && draft.entry === entry ? draft.text : undefined;

  useEffect(() => {
    const current = firstIdea.current;

    if (current && (current.userId !== owner || current.entry !== entry)) {
      firstIdea.current = null;
    }
  }, [owner, entry]);

  const [prompt, setPrompt] = useState(
    restored ?? (initialModelsPayload.initialPrompt || initialModelsPayload.ideeRelayee?.idea || ''),
  );

  const promptInput = useRef<HTMLTextAreaElement>(null);
  const picker = useIdeaPicker(prompt, editPrompt, promptInput);

  function editPrompt(value: string) {
    if (owner) {
      firstIdea.current = value ? { userId: owner, entry, text: value } : null;
    }

    setPrompt(value);

    if (initialModelsPayload.registrationDraft) {
      try {
        sessionStorage.setItem(REGISTRATION_DRAFT_KEY, value);
      } catch {
        // Keep the visible text editable when tab storage is unavailable.
      }
    }
  }

  const [selectedCategory, setSelectedCategory] = useState<ArtifactCategoryId>(artifactCategoryDefinitions[0].id);
  const [promptSeed, setPromptSeed] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [modelsPayload, setModelsPayload] = useState<ModelsPayload>(initialModelsPayload);
  const [, setModelsLoading] = useState(false);
  const [, setModelsError] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const submit = useSubmit();
  const [ideaHandoffId, setIdeaHandoffId] = useState('');
  const composerAutoSubmittedRef = useRef(false);

  /*
   * Homepage "Build Now" hand-off. The landing composer stashes the prompt in
   * sessionStorage (keeping it out of the URL) and navigates here with a
   * `composerBuildIntent` flag. On arrival — including the post-login return for
   * a logged-out visitor, since the loader bounces them through
   * /login?returnTo=/projects/new and same-origin sessionStorage survives the
   * redirect — seed the prompt and submit the create form once, so "Build Now"
   * creates the project and opens the IDE without a second click.
   *
   * A URL `?prompt=` (signup carry-through / shared link) is intentionally left
   * for manual review and never auto-submits. Only a fresh intent can auto-submit.
   * Subsequent visits by the same owner restore the text for manual review.
   */
  useEffect(() => {
    if (initialModelsPayload.registrationDraft) {
      if (!composerAutoSubmittedRef.current) {
        composerAutoSubmittedRef.current = true;

        try {
          const draft = sessionStorage.getItem(REGISTRATION_DRAFT_KEY);

          if (draft !== null) {
            setPrompt(draft);
          }
        } catch {
          // Storage may be unavailable after returning to the application.
        }
      }

      return;
    }

    if (composerAutoSubmittedRef.current || initialModelsPayload.initialPrompt || initialModelsPayload.ideeRelayee) {
      return;
    }

    if (!owner) {
      return;
    }

    let relay;

    try {
      relay = prepareIdeaHandoff(sessionStorage, owner, createPendingPromptId);
    } catch {
      return;
    }

    if (!relay) {
      return;
    }

    composerAutoSubmittedRef.current = true;
    setIdeaHandoffId(relay.id);
    setPrompt(relay.text);

    if (!relay.autoSubmit || relay.text.length > PROMPT_MAX_CHARS) {
      return;
    }

    /*
     * Resolve the visitor's chosen model from the same hand-off BEFORE clearing
     * it. The landing composer stashes `pendingModelId`/`pendingProvider`; if the
     * id maps to a model the loaded catalog actually offers we forward it in the
     * submit so generation uses the chosen model instead of DEFAULT_MODEL. This
     * MUST ride on the submit payload directly — the auto-submit posts a synthetic
     * body ({ prompt }) and never sees the form's hidden model/provider inputs, so
     * seeding React state alone would be dropped. A stale/unknown id resolves to
     * null and we simply omit it, preserving the old default behaviour.
     */
    const handoff = readModelHandoff();
    const candidateModelId = handoff.modelId || readPersistedModelId();

    const resolvedModel = candidateModelId
      ? resolveHandoffModelSelection(
          { modelId: candidateModelId, provider: handoff.provider },
          initialModelsPayload.modelList,
        )
      : null;

    clearModelHandoff();

    const submitBody: Record<string, string> = { prompt: relay.text, ideaHandoffId: relay.id };

    if (resolvedModel) {
      submitBody.model = resolvedModel.model;
      submitBody.provider = resolvedModel.provider;

      // Keep the visible dropdowns in sync in case navigation is slow.
      setSelectedProvider(resolvedModel.provider);
      setSelectedModel(resolvedModel.model);
    }

    submit(submitBody, { method: 'post' });
  }, [
    initialModelsPayload.registrationDraft,
    initialModelsPayload.initialPrompt,
    initialModelsPayload.modelList,
    initialModelsPayload.ideeRelayee,
    owner,
    submit,
  ]);

  /*
   * Seed the provider/model dropdowns from the landing hand-off (or a returning
   * visitor's saved preference) so the form's hidden model/provider inputs carry
   * the chosen model when the visitor reviews before submitting — the path the
   * auto-submit effect above does NOT cover. Runs once. Skipped when a `?model=`
   * override is present in the URL, and a no-op when the id isn't offered by the
   * loaded catalog (falls back to the default selection, never crashes).
   */
  const modelHandoffSeededRef = useRef(false);

  useEffect(() => {
    if (modelHandoffSeededRef.current || typeof window === 'undefined') {
      return;
    }

    modelHandoffSeededRef.current = true;

    try {
      if (new URLSearchParams(window.location.search).get('model')) {
        return;
      }
    } catch {
      // Malformed URL — fall through to the storage-based seed.
    }

    const handoff = readModelHandoff();
    const candidateModelId = handoff.modelId || readPersistedModelId();

    clearModelHandoff();

    if (!candidateModelId) {
      return;
    }

    const resolved = resolveHandoffModelSelection(
      { modelId: candidateModelId, provider: handoff.provider },
      initialModelsPayload.modelList,
    );

    if (resolved) {
      setSelectedProvider(resolved.provider);
      setSelectedModel(resolved.model);
    }
  }, [initialModelsPayload.modelList]);

  const localizedArtifactCategories = useMemo<readonly ArtifactCategory[]>(
    () =>
      artifactCategoryDefinitions.map((category) => ({
        ...category,
        ...copy.artifacts[category.id],
      })),
    [copy],
  );
  const activeCategory =
    localizedArtifactCategories.find((category) => category.id === selectedCategory) ?? localizedArtifactCategories[0];

  useEffect(() => {
    let cancelled = false;

    const refreshModels = async () => {
      setModelsLoading(true);
      setModelsError(null);

      try {
        const response = await fetch('/api/models');

        if (!response.ok) {
          throw new Error();
        }

        const payload = (await response.json()) as ModelsPayload;

        if (!cancelled) {
          setModelsPayload(payload);
        }
      } catch (error) {
        if (cancelled) {
          return;
        }

        /*
         * This request is opportunistic: the SSR payload remains usable and the
         * localized recovery state is rendered below. Navigation can cancel the
         * browser fetch before React runs its cleanup, so do not report a handled
         * refresh failure as an uncaught console error.
         */
        console.warn('[projects-new] model catalog refresh unavailable', {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });

        setModelsError(copy.errors.modelsLoadFailed);
      } finally {
        if (!cancelled) {
          setModelsLoading(false);
        }
      }
    };

    refreshModels();

    return () => {
      cancelled = true;
    };
  }, [copy.errors.modelsLoadFailed, providersSettings]);

  const enabledProviderNames = useMemo(() => {
    return new Set(
      Object.entries(providersSettings)
        .filter(([_name, provider]) => provider.settings.enabled)
        .map(([name]) => name),
    );
  }, [providersSettings]);

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();

    for (const model of modelsPayload.modelList) {
      if (!model.provider || !model.name) {
        continue;
      }

      const current = map.get(model.provider) ?? [];
      current.push(model);
      map.set(model.provider, current);
    }

    for (const provider of modelsPayload.providers) {
      if (map.has(provider.name)) {
        continue;
      }

      const staticModels = provider.staticModels?.filter((model) => model.name) ?? [];

      if (staticModels.length > 0) {
        map.set(provider.name, staticModels);
      }
    }

    return map;
  }, [modelsPayload]);

  const availableProviders = useMemo(() => {
    const providersWithModels = modelsPayload.providers
      .filter((provider) => (modelsByProvider.get(provider.name)?.length ?? 0) > 0)
      .sort((left, right) => {
        const leftIndex = preferredProviderOrder.indexOf(left.name);
        const rightIndex = preferredProviderOrder.indexOf(right.name);

        return (leftIndex === -1 ? 999 : leftIndex) - (rightIndex === -1 ? 999 : rightIndex);
      });

    const enabledProviders = providersWithModels.filter((provider) => enabledProviderNames.has(provider.name));

    return enabledProviders.length > 0 ? enabledProviders : providersWithModels;
  }, [enabledProviderNames, modelsByProvider, modelsPayload.providers]);

  const activeProvider =
    availableProviders.find((provider) => provider.name === selectedProvider) ??
    availableProviders.find((provider) => provider.name === modelsPayload.defaultProvider.name) ??
    availableProviders[0] ??
    fallbackProvider ??
    DEFAULT_PROVIDER;

  const activeModels = activeProvider
    ? (modelsByProvider.get(activeProvider.name) ?? activeProvider.staticModels ?? [])
    : [];

  const activeModel =
    activeModels.find((model) => model.name === selectedModel) ??
    activeModels.find((model) => model.name === DEFAULT_MODEL) ??
    activeModels[0] ??
    fallbackModel;

  const promptValidation = useMemo(() => validateProjectPrompt(prompt, { allowEmpty: true }), [prompt]);
  const promptWordCount = promptValidation.wordCount;
  const promptCharacterCount = promptValidation.characterCount;
  const promptHasBlockingError = promptValidation.errors.length > 0;

  const promptCostEstimate = useMemo(
    () => estimatePromptCost(promptValidation.value, selectedModel),
    [promptValidation.value, selectedModel],
  );

  const canSubmit = !isSubmitting && promptWordCount >= 3 && !promptHasBlockingError;

  /**
   * Start as `false` so the first client render matches the server-rendered
   * output (where `navigator` is undefined). Resolving the real platform during
   * render would cause a hydration mismatch and flip the visible shortcut label
   * on first paint for Mac/iOS visitors, so detect it after mount instead.
   */
  const [isAppleHost, setIsAppleHost] = useState(false);

  useEffect(() => {
    setIsAppleHost(detectApplePlatform());
  }, []);

  const submitShortcutLabel = resolveSubmitShortcutLabel(isAppleHost);

  useEffect(() => {
    if (prompt.trim()) {
      return undefined;
    }

    const id = window.setInterval(() => {
      setPlaceholderIndex((index) => (index + 1) % copy.placeholders.length);
    }, 3500);

    return () => window.clearInterval(id);
  }, [copy.placeholders.length, prompt]);

  useEffect(() => {
    if (!activeProvider?.name || selectedProvider === activeProvider.name) {
      return;
    }

    setSelectedProvider(activeProvider.name);
  }, [activeProvider?.name, selectedProvider]);

  useEffect(() => {
    if (!activeModel?.name || selectedModel === activeModel.name) {
      return;
    }

    setSelectedModel(activeModel.name);
  }, [activeModel?.name, selectedModel]);

  const examplePrompts = useMemo(() => {
    const prompts = activeCategory.prompts;
    const windowSize = Math.min(3, prompts.length);

    if (prompts.length <= windowSize) {
      return prompts;
    }

    /*
     * Show a rotating WINDOW of prompts. Each refresh (promptSeed++) advances the
     * window by its size so the visible set genuinely changes and cycles through
     * the whole pool before repeating — the old code rotated a 3-item array by an
     * offset, which just reordered the same three prompts.
     */
    const start = (promptSeed * windowSize) % prompts.length;

    return Array.from({ length: windowSize }, (_, index) => prompts[(start + index) % prompts.length]);
  }, [activeCategory, promptSeed]);

  return (
    <AppShell
      title={copy.shell.title}
      description={copy.shell.description}
      hideHeader
      mainClassName="vc-new-project-page"
      contentClassName="vc-new-project-content"
    >
      <div className="vc-new-project-hero">
        <header className="vc-new-project-header">
          <h1 className="vc-new-project-title">{copy.heroTitle}</h1>
          <p className="vc-new-project-subtitle">{copy.shell.description}</p>
        </header>

        <Form method="post" className="vc-new-project-form" aria-label={copy.formAria}>
          {/* AGM: no model/provider in the create form — the server resolves the default. */}
          {ideaHandoffId && <input type="hidden" name="ideaHandoffId" value={ideaHandoffId} />}
          <input type="hidden" name="artifactType" value={selectedCategory} />
          <input type="hidden" name="framework" value={activeCategory.framework} />

          {actionData?.error ? (
            <div className="vc-new-project-error-block">
              <p className="vc-new-project-error" role="alert">
                {actionData.error}
              </p>
              {actionData.kind === 'quota' ? (
                <div className="vc-new-project-error-actions">
                  <Link to="/billing" className="vc-new-project-submit">
                    <Rocket className="h-4 w-4" aria-hidden />
                    <span>{copy.actions.viewBilling}</span>
                  </Link>
                  <Link to="/dashboard" className="vc-new-project-example">
                    {copy.actions.backDashboard}
                  </Link>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="vc-new-project-composer">
            <textarea
              ref={promptInput}
              name="prompt"
              value={prompt}
              onChange={(event) => editPrompt(event.currentTarget.value)}
              onKeyDown={(event) => {
                /*
                 * Power-user shortcut: Cmd-Enter on macOS / Ctrl-Enter elsewhere
                 * submits without reaching for the mouse. Plain Enter still
                 * inserts a newline because the textarea is for long briefs.
                 * IME composition (Japanese / Chinese / Korean) must be allowed
                 * to commit its first Enter without firing submit.
                 */
                if (event.key !== 'Enter') {
                  return;
                }

                if (!(event.metaKey || event.ctrlKey)) {
                  return;
                }

                if (event.nativeEvent.isComposing) {
                  return;
                }

                if (!canSubmit) {
                  return;
                }

                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              placeholder={copy.placeholders[placeholderIndex] ?? copy.placeholders[0]}
              rows={6}
              maxLength={PROMPT_MAX_CHARS}
              className="vc-new-project-textarea"
              disabled={isSubmitting}
              aria-label={copy.prompt.inputAria}
              aria-invalid={promptHasBlockingError || undefined}
              aria-describedby="vc-new-project-prompt-status"
            />
            <div className="vc-new-project-composer-footer">
              <div className="vc-new-project-attach-row" role="group" aria-label={copy.prompt.attachAria}>
                {heroAttachShortcuts.map((shortcut) => {
                  const Icon = shortcut.icon;
                  const shortcutCopy = copy.attachments[shortcut.copyKey];

                  return (
                    <Link
                      key={`${shortcut.copyKey}-${shortcut.to}`}
                      to={shortcut.to}
                      className="vc-new-project-attach"
                      aria-label={shortcutCopy.hint}
                      title={shortcutCopy.hint}
                    >
                      <Icon className="h-4 w-4" aria-hidden />
                      <span className="sr-only">{shortcutCopy.label}</span>
                    </Link>
                  );
                })}
              </div>
              <button
                type="submit"
                disabled={!canSubmit}
                className="vc-new-project-submit"
                aria-label={copy.prompt.createAria}
                aria-keyshortcuts={isAppleHost ? 'Meta+Enter' : 'Control+Enter'}
                title={copy.prompt.createAria}
              >
                {isSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden />
                )}
                <span>{copy.prompt.create}</span>
                <kbd className="vc-new-project-submit-shortcut" aria-hidden>
                  {submitShortcutLabel}
                </kbd>
              </button>
            </div>
          </div>
          <p
            id="vc-new-project-prompt-status"
            className="vc-new-project-word-count"
            aria-live="polite"
            data-state={promptHasBlockingError ? 'error' : promptValidation.warnings.length ? 'warn' : 'ok'}
          >
            {isSubmitting ? (
              copy.prompt.preparing
            ) : promptWordCount === 0 ? (
              <>
                {copy.prompt.unlock}
                <span className="vc-new-project-keyboard-hint">
                  {' '}
                  {interpolateProjectCopy(copy.prompt.shortcutHint, { shortcut: submitShortcutLabel })}
                </span>
              </>
            ) : promptWordCount < 3 ? (
              formatProjectCopyPlural(language, promptWordCount, {
                one: copy.prompt.keepGoing_one,
                other: copy.prompt.keepGoing_other,
              })
            ) : (
              formatProjectCopyPlural(
                language,
                promptWordCount,
                { one: copy.prompt.summary_one, other: copy.prompt.summary_other },
                {
                  characters: formatProjectUserAreaNumber(promptCharacterCount, language),
                  maximum: formatProjectUserAreaNumber(PROMPT_MAX_CHARS, language),
                },
              )
            )}
            {!isSubmitting && promptWordCount >= 3 && promptCostEstimate.tokens > 0 ? (
              <span
                className="vc-new-project-prompt-estimate"
                title={
                  promptCostEstimate.hasPricing
                    ? interpolateProjectCopy(copy.prompt.estimateTitle, {
                        tokens: formatProjectUserAreaNumber(promptCostEstimate.tokens, language),
                      })
                    : copy.prompt.estimateOnlyTitle
                }
              >
                {' · '}
                {interpolateProjectCopy(copy.prompt.tokens, {
                  tokens: formatProjectUserAreaNumber(promptCostEstimate.tokens, language),
                })}
                {promptCostEstimate.hasPricing && promptCostEstimate.inputUsd !== null
                  ? ` · ${interpolateProjectCopy(copy.prompt.inputCost, {
                      cost: formatProjectPromptCost(promptCostEstimate.inputUsd, language),
                    })}`
                  : ` · ${copy.prompt.pricingUnknown}`}
              </span>
            ) : null}
            {promptValidation.errors.map((issue) => (
              <span key={issue.code} className="vc-new-project-prompt-issue" role="alert">
                {' · '}
                {localizedPromptIssue(issue.code, copy, language, {
                  characters: promptValidation.characterCount,
                  lines: promptValidation.lineCount,
                })}
              </span>
            ))}
            {promptValidation.warnings.map((issue) => (
              <span key={issue.code} className="vc-new-project-prompt-issue" data-kind="warn">
                {' · '}
                {localizedPromptIssue(issue.code, copy, language, {
                  characters: promptValidation.characterCount,
                  lines: promptValidation.lineCount,
                })}
              </span>
            ))}
          </p>

          <IdeaGallery language={language} picker={picker} disabled={isSubmitting} />
          {!prompt && !advancedOpen && (
            <button
              type="button"
              className="vc-new-project-example vc-new-project-first-example"
              onClick={() => {
                picker.choose(copy.prompt.firstExample);
              }}
            >
              {copy.advanced.tryExample} · {copy.prompt.firstExample}
            </button>
          )}

          <button
            type="button"
            className="vc-new-project-advanced-toggle"
            aria-expanded={advancedOpen}
            aria-controls="vc-new-project-advanced-content"
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <span className="vc-new-project-advanced-label">
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              {copy.advanced.title}
            </span>
            {/* AGM: no model name anywhere — the summary shows the artifact type only. */}
            <span className="vc-new-project-advanced-summary">{activeCategory.label}</span>
            <ChevronDown className="vc-new-project-advanced-chevron h-4 w-4" aria-hidden />
          </button>

          <div
            id="vc-new-project-advanced-content"
            className="vc-new-project-advanced-content"
            data-open={advancedOpen ? 'true' : 'false'}
          >
            <section className="vc-new-project-meta" aria-label={copy.advanced.contextAria}>
              <div className="vc-new-project-meta-row">
                <span className="vc-new-project-meta-label">{copy.advanced.artifact}</span>
                <ToggleGroup
                  type="single"
                  value={selectedCategory}
                  onValueChange={(value) => {
                    if (value) {
                      setSelectedCategory(value as ArtifactCategoryId);
                    }
                  }}
                  className="vc-new-project-chip-group"
                  aria-label={copy.advanced.artifactAria}
                >
                  {localizedArtifactCategories.map((category) => {
                    const Icon = category.icon;

                    return (
                      <ToggleGroupItem
                        key={category.id}
                        value={category.id}
                        type="button"
                        className="vc-new-project-chip"
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden />
                        {category.label}
                      </ToggleGroupItem>
                    );
                  })}
                </ToggleGroup>
              </div>

              {/*
               * AGM: no provider/model choice at project creation — the only
               * question is what to build. The agent MODE lives in the IDE.
               */}
            </section>

            <section className="vc-new-project-examples" aria-label={copy.advanced.examplesAria}>
              <header className="vc-new-project-examples-header">
                <span className="vc-new-project-meta-label">{copy.advanced.tryExample}</span>
                <button
                  type="button"
                  onClick={() => setPromptSeed((value) => value + 1)}
                  className="vc-new-project-refresh"
                  aria-label={copy.advanced.refreshAria}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                </button>
              </header>
              <div className="vc-new-project-example-list">
                {examplePrompts.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => picker.choose(example)}
                    className="vc-new-project-example"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </section>
          </div>
        </Form>
      </div>

      <section id="vc-new-project-templates" className="vc-new-project-templates" aria-label={copy.templates.aria}>
        <header className="vc-new-project-templates-header">
          <div>
            <p className="vc-new-project-meta-label">{copy.templates.eyebrow}</p>
            <h2 className="vc-new-project-templates-title">{copy.templates.title}</h2>
          </div>
          <p className="vc-new-project-templates-subtitle">{copy.templates.description}</p>
        </header>
        <TemplateGallery compact mode="authenticated" />
      </section>
    </AppShell>
  );
}

function ProjectsNewErrorActions({
  descriptor,
  copy,
}: {
  descriptor: ProjectsNewErrorDescriptor;
  copy: ProjectCreationCopy;
}) {
  switch (descriptor.kind) {
    case 'auth':
      return (
        <div className="vc-new-project-error-actions">
          <Link to="/login" className="vc-new-project-submit">
            <Sparkles className="h-4 w-4" aria-hidden />
            <span>{copy.actions.logIn}</span>
          </Link>
          <Link to="/" className="vc-new-project-example">
            {copy.actions.backHomepage}
          </Link>
        </div>
      );

    case 'network':
      return (
        <div className="vc-new-project-error-actions">
          <button
            type="button"
            className="vc-new-project-submit"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.location.reload();
              }
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
            <span>{copy.actions.retry}</span>
          </button>
          <Link to="/" className="vc-new-project-example">
            {copy.actions.backHomepage}
          </Link>
        </div>
      );

    case 'quota':
      return (
        <div className="vc-new-project-error-actions">
          <Link to="/billing" className="vc-new-project-submit">
            <Rocket className="h-4 w-4" aria-hidden />
            <span>{copy.actions.viewBilling}</span>
          </Link>
          <Link to="/dashboard" className="vc-new-project-example">
            {copy.actions.backDashboard}
          </Link>
        </div>
      );

    case 'server':
      return (
        <div className="vc-new-project-error-actions">
          <button
            type="button"
            className="vc-new-project-submit"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.location.reload();
              }
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
            <span>{copy.actions.tryAgain}</span>
          </button>
          <Link to="/" className="vc-new-project-example">
            {copy.actions.backHomepage}
          </Link>
        </div>
      );

    case 'unknown':
    default:
      return (
        <div className="vc-new-project-error-actions">
          <button
            type="button"
            className="vc-new-project-submit"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.location.reload();
              }
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
            <span>{copy.actions.retry}</span>
          </button>
          <Link to="/" className="vc-new-project-example">
            {copy.actions.backHomepage}
          </Link>
        </div>
      );
  }
}

export function ErrorBoundary() {
  const { i18n } = useTranslation();
  const copy = getProjectCreationCopy(i18n.resolvedLanguage ?? i18n.language);
  const error = useRouteError();
  const descriptor = categorizeProjectsNewError(error);

  const localizedDescriptor =
    isRouteErrorResponse(error) && error.status === 503 && error.data?.code === 'PROJECT_IDENTITY_UNAVAILABLE'
      ? copy.errors.identityUnavailable
      : copy.errors.descriptors[descriptor.kind];

  const shellDescription =
    descriptor.kind === 'auth'
      ? copy.errors.shellAuth
      : descriptor.kind === 'quota'
        ? copy.errors.shellQuota
        : copy.errors.shellUnavailable;

  return (
    <AppShell
      title={copy.shell.title}
      description={shellDescription}
      hideHeader
      hideTopBar
      mainClassName="vc-new-project-page"
      contentClassName="vc-new-project-content"
    >
      <div className="vc-new-project-hero">
        <header className="vc-new-project-header">
          <h1 className="vc-new-project-title">{localizedDescriptor.title}</h1>
          <p className="vc-new-project-subtitle">{localizedDescriptor.subtitle}</p>
        </header>
        <ProjectsNewErrorActions descriptor={descriptor} copy={copy} />
      </div>
    </AppShell>
  );
}
