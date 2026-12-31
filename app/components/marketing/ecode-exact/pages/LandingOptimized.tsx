/**
 * LandingOptimized - Fortune 500 Performance Optimized Landing Page
 *
 * Architecture:
 * - Hero section loads immediately (critical path)
 * - All other sections are lazy-loaded via IntersectionObserver
 * - Minimal imports in initial bundle
 * - CSS animations instead of JS for below-fold content
 */

import { Sparkles, CheckCircle, PlayCircle, ArrowRight, ChevronRight } from 'lucide-react';
import { useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { buildPromptForMode, resolveDemoScrollTarget } from './landing-build-intent';
import { IdeaGallery, useIdeaPicker } from '~/components/IdeaGallery';
import {
  BuildModeSelector,
  type BuildMode,
  useEcodeToast,
  useStaticTemplatesQuery,
} from '~/components/marketing/ecode-exact/EcodeExactLandingControls';
import { EcodeExactPublicShell as MarketingLayout } from '~/components/marketing/ecode-exact/EcodeExactShell';
import { Badge, Button, useWouterLocation } from '~/components/marketing/ecode-exact/EcodeExactUi';
import { DeferredSections } from '~/components/marketing/ecode-exact/landing/DeferredSections';
import {
  readPersistedModelId,
  readPersistedProvider,
} from '~/components/marketing/ecode-exact/resolve-preferred-model';
import {
  formatLandingDemoLabel,
  getMarketingExactLandingForumCopy,
} from '~/lib/i18n/catalogs/marketing-exact-landing-forum';
import { scrollToElement, scrollWindowBy } from '~/lib/scroll-to';
import { daterLeRelais, oublierLeRelais } from '~/utils/idee-relayee';
import { stashModelHandoff } from '~/utils/model-handoff';
import { origineDeLApplication } from '~/utils/origine-application';
import { PROMPT_MAX_CHARS } from '~/utils/prompt-validation';

/*
 * Number of reveal-and-retry attempts the "Watch Demo" CTA makes while the lazy
 * video section mounts, and the delay between them. ~10 * 120ms ≈ 1.2s covers the
 * smooth-scroll + IntersectionObserver + Suspense mount of LandingVideo.
 */
const DEMO_SCROLL_MAX_ATTEMPTS = 10;
const DEMO_SCROLL_RETRY_MS = 120;
const DEMO_DURATION_MINUTES = 2;
const LANDING_DRAFT_KEY = 'ecode.landing.idea-draft';

export default function LandingOptimized() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getMarketingExactLandingForumCopy(language).exactLanding;
  const demoLabel = formatLandingDemoLabel(copy.hero.watchDemo, DEMO_DURATION_MINUTES, language);
  const [, navigate] = useWouterLocation();
  const { toast } = useEcodeToast();
  const [appDescription, setAppDescription] = useState('');
  const ideaField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    try {
      const draft = sessionStorage.getItem(LANDING_DRAFT_KEY);

      if (draft) {
        setAppDescription(draft);
      }
    } catch {
      // Browser storage may be unavailable on the anonymous homepage.
    }
  }, []);

  function editDraft(value: string) {
    setRelayFailed(false);
    setAppDescription(value);

    try {
      if (value) {
        sessionStorage.setItem(LANDING_DRAFT_KEY, value);
      } else {
        sessionStorage.removeItem(LANDING_DRAFT_KEY);
      }
    } catch {
      // Keep editing in React state when this tab cannot store a draft.
    }
  }

  const picker = useIdeaPicker(appDescription, editDraft, ideaField);

  const [buildModeDialogOpen, setBuildModeDialogOpen] = useState(false);
  const [pendingBuildPrompt, setPendingBuildPrompt] = useState('');
  const buildInFlight = useRef(false);
  const [relayFailed, setRelayFailed] = useState(false);
  const [isBuilding, setIsBuilding] = useState(false);

  const { data: templates = [], isLoading: templatesLoading } = useStaticTemplatesQuery<any[]>();

  // Keep the full draft editable while guarding both ways to open the picker.
  const trimmed = appDescription.trim();
  const tooLong = trimmed.length > PROMPT_MAX_CHARS;
  const canStart = Boolean(trimmed) && !tooLong && !isBuilding;

  const handleStartBuilding = () => {
    if (!canStart) {
      return;
    }

    /*
     * `usePublicAuth()` on the public marketing shell is a stub that always
     * returns `{ user: null }`, so the old `if (!user)` branch fired for
     * EVERYONE — logged-in users included — bouncing them to /login with no
     * returnTo, which defaults to /dashboard and silently dropped the prompt.
     * Don't gate on a client-side auth signal we can't observe here: open the
     * build-mode picker for everyone and let /projects/new own auth. Its loader
     * redirects logged-out visitors to /login?returnTo=/projects/new and resumes
     * there after sign-in, so the prompt survives login without ever being
     * detoured through /dashboard.
     */
    setPendingBuildPrompt(trimmed);
    setBuildModeDialogOpen(true);
  };

  const handleBuildModeSelect = async (mode: BuildMode) => {
    setBuildModeDialogOpen(false);

    if (mode === 'continue-planning') {
      toast({
        title: copy.toast.continueTitle,
        description: copy.toast.continueDescription,
      });
      return;
    }

    // React state alone cannot guard two selections in the same event.
    if (buildInFlight.current) {
      return;
    }

    buildInFlight.current = true;
    setRelayFailed(false);
    setIsBuilding(true);

    /*
     * Route into the canonical project-creation flow at /projects/new instead of
     * the legacy POST /api/workspace/bootstrap, which never existed (404) and
     * navigated to the /ide/:id marketing shim rather than the real IDE. The
     * /projects/new loader seeds its composer from ?prompt= and runs the real
     * /orgs/:id/projects/from-ai generation + workspace provisioning, then
     * redirects to the authenticated project IDE — the same path the dashboard
     * "Create project" button uses. This gives the homepage and dashboard a
     * single, working create flow.
     */
    /*
     * Fold the chosen mode INTO the prompt. /projects/new only reads ?prompt=
     * (it ignores ?buildMode= and sessionStorage), so a design-first selection
     * would otherwise be dropped and generate the same full app as full-app.
     * buildPromptForMode prepends an explicit design-first directive so the
     * choice has a real, observable effect through the only channel the create
     * flow consumes.
     */
    const prompt = buildPromptForMode(mode, pendingBuildPrompt);

    /*
     * BUG-QA0928-IDEE-PERDUE-INSCRIPTION, seconde moitié — sur la vitrine
     * (`e-code.ai`), la connexion et l'inscription vivent sur une AUTRE origine
     * (`app.e-code.ai`) où ce `sessionStorage` ne suit pas : mesuré en
     * production le 2026-09-30, l'idée y arrivait vide. Elle part donc au
     * serveur, qui ne rend au navigateur qu'un jeton opaque (cookie de domaine),
     * puis le visiteur va directement sur l'application. Jamais l'idée dans une
     * adresse. Sur l'application elle-même, rien ne change.
     */
    const origineApplication = origineDeLApplication(window.location.host, window.location.protocol);

    if (origineApplication) {
      // Preserve both the editable draft and any previous handoff until acknowledged.
      let accepted = false;

      try {
        const response = await fetch('/api/relais-idee', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ idea: prompt, mode }),
        });

        if (response.ok) {
          const payload: unknown = await response.json();

          accepted =
            typeof payload === 'object' &&
            payload !== null &&
            !Array.isArray(payload) &&
            'ok' in payload &&
            payload.ok === true;
        }
      } catch {
        // Network errors and unreadable responses leave the handoff unconfirmed.
      }

      if (!accepted) {
        buildInFlight.current = false;
        setIsBuilding(false);
        setRelayFailed(true);

        return;
      }
    }

    /*
     * Hand the prompt off via sessionStorage (NOT the URL) so the user's app
     * idea never lands in a query string, browser history or Referer header,
     * and so it survives the /projects/new -> /login?returnTo -> /projects/new
     * round-trip for logged-out visitors (same-origin sessionStorage persists
     * across the login redirect). `composerBuildIntent` tells /projects/new to
     * auto-submit the create form on arrival instead of waiting for a click.
     */
    let handoffStored = true;

    try {
      sessionStorage.setItem('pendingAppDescription', prompt);
      sessionStorage.setItem('pendingBuildMode', mode);
      sessionStorage.setItem('composerBuildIntent', '1');
      sessionStorage.removeItem('triggerBuildOnLanding');

      // BUG-QA0928-IDEE-PERDUE-INSCRIPTION — daté : une idée périmée ne se relance plus toute seule.
      daterLeRelais(sessionStorage);

      /*
       * Forward the visitor's chosen AI model into the same hand-off so
       * /projects/new generates with it instead of the platform default. The
       * model selector persists the chosen id + provider to localStorage; a
       * non-empty id means the visitor actually made a selection (the default
       * placeholder never writes storage), so we only stash a real choice.
       */
      const chosenModelId = readPersistedModelId();

      if (chosenModelId) {
        stashModelHandoff(chosenModelId, readPersistedProvider());
      }
    } catch {
      handoffStored = false;

      /*
       * sessionStorage blocked (private mode) — /projects/new still renders; the
       * visitor just retypes the idea once. Better than throwing here.
       */
    }

    editDraft('');
    setPendingBuildPrompt('');

    const setupDescription =
      mode === 'design-first' ? copy.toast.setupDesignDescription : copy.toast.setupFullDescription;

    toast({
      title: handoffStored ? copy.toast.setupTitle : copy.toast.storageWarningTitle,
      description: handoffStored ? setupDescription : copy.toast.storageWarningDescription,
    });

    if (origineApplication) {
      try {
        oublierLeRelais(sessionStorage);
      } catch {
        // sessionStorage indisponible : rien à nettoyer.
      }

      window.location.assign(`${origineApplication}/projects/new`);

      return;
    }

    navigate('/projects/new');
  };

  /*
   * The #video-demo anchor only exists once the lazy LandingVideo section mounts
   * via IntersectionObserver, so on first paint a plain getElementById(...) is
   * null and the demo CTA did nothing. Nudge the page toward the video region to
   * trip the observer, then retry until the anchor appears (bounded), and scroll
   * to it. window.scrollBy is a no-op in jsdom, which is fine — the retry logic
   * itself is unit-tested via resolveDemoScrollTarget.
   */
  const scrollToVideoDemo = () => {
    const attempt = (attemptsRemaining: number) => {
      const anchor = document.getElementById('video-demo');
      const action = resolveDemoScrollTarget(Boolean(anchor), attemptsRemaining);

      if (action.kind === 'scroll-to-anchor') {
        if (anchor) {
          scrollToElement(anchor);
        }

        return;
      }

      if (action.kind === 'give-up') {
        return;
      }

      scrollWindowBy(window.innerHeight);
      window.setTimeout(() => attempt(attemptsRemaining - 1), DEMO_SCROLL_RETRY_MS);
    };

    attempt(DEMO_SCROLL_MAX_ATTEMPTS);
  };

  return (
    <MarketingLayout>
      {/* Hero Section - Critical Path (loads immediately) */}
      <section
        className="relative min-h-[90vh] flex items-center justify-center overflow-hidden bg-[var(--ecode-background)] animate-fade-in"
        data-testid="section-hero"
      >
        <div className="absolute inset-0 bg-grid-pattern opacity-5 dark:opacity-10" />

        <div className="container-responsive relative z-10 max-w-7xl text-center px-4 pb-16 pt-4 sm:py-10">
          <div className="space-y-3 sm:space-y-5">
            {/*
             * `flex-wrap` broke the pill below ~430px: the label alone is wider
             * than the row, so the two decorative sparkles wrapped onto lines of
             * their own and the `rounded-full` badge became a 106px-tall slab.
             * `flex-nowrap` + `min-w-0` on the label keeps the sparkles flanking
             * the text and lets the text itself wrap inside the pill.
             */}
            <Badge
              variant="outline"
              className="mx-auto inline-flex max-w-full flex-nowrap items-center justify-center gap-2 border-ecode-accent/25 bg-ecode-accent/10 px-4 py-2 text-center text-[13px] font-semibold leading-snug text-[var(--ecode-text)] shadow-sm animate-fade-in sm:px-6"
              style={{
                background: 'linear-gradient(90deg, rgba(242, 98, 7, 0.06), rgba(247, 127, 0, 0.06))',
              }}
              data-testid="badge-hero"
            >
              <Sparkles className="h-4 w-4 shrink-0 text-ecode-accent" aria-hidden="true" />
              <span className="min-w-0 break-words">{copy.hero.badge}</span>
              <Sparkles className="h-4 w-4 shrink-0 text-ecode-accent" aria-hidden="true" />
            </Badge>

            <h1
              className="break-words mx-auto max-w-5xl text-[44px] sm:text-6xl lg:text-7xl xl:text-8xl font-bold leading-[1.05] tracking-tight animate-fade-in"
              style={{ animationDelay: '100ms' }}
              data-testid="heading-hero"
            >
              {copy.hero.titleLineOne}
            </h1>
            <p className="vc-idea-subtitle">
              {copy.hero.titleLineTwo} {copy.hero.titleLineThree}
            </p>

            <p
              className="mx-auto max-w-3xl break-words text-base font-medium leading-snug text-[var(--ecode-text-muted)] animate-fade-in sm:text-lg"
              style={{ animationDelay: '200ms' }}
              data-testid="text-hero-description"
            >
              {copy.hero.description}
            </p>

            <div className="max-w-4xl mx-auto mt-5 sm:mt-8 animate-fade-in" style={{ animationDelay: '400ms' }}>
              <div className="relative group">
                <div className="absolute -inset-1 rounded-2xl blur-lg opacity-20 group-hover:opacity-30 transition-all duration-300 bg-gradient-to-br from-ecode-orange via-ecode-orange-light to-ecode-yellow" />

                <div className="relative bg-[var(--ecode-surface)] border border-[var(--ecode-border)] rounded-2xl p-2 shadow-[0_8px_32px_-8px_rgba(242,98,7,0.15)] transition-all duration-300 hover:border-ecode-accent/30">
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3">
                    <div className="flex-1">
                      <textarea
                        ref={ideaField}
                        rows={3}
                        aria-invalid={tooLong || undefined}
                        aria-describedby={tooLong ? 'idea-length-error' : undefined}
                        placeholder={copy.hero.placeholder}
                        aria-label={copy.hero.placeholder}
                        className="block w-full resize-y rounded-xl bg-transparent border-none outline-none focus-visible:ring-2 focus-visible:ring-ecode-accent text-base sm:text-[15px] placeholder:text-[var(--ecode-text-muted)] text-[var(--ecode-text)] px-4 sm:px-6 py-3 sm:py-4"
                        readOnly={isBuilding}
                        value={appDescription}
                        onChange={(e) => editDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && trimmed) {
                            e.preventDefault();
                            handleStartBuilding();
                          }
                        }}
                        data-testid="input-app-description"
                      />
                    </div>
                    <Button
                      size="lg"
                      className="min-w-0 whitespace-normal bg-[var(--vc-action-primary-strong)] px-6 py-3 text-base font-semibold leading-snug text-white shadow-lg transition-all duration-300 hover:brightness-90 sm:px-8 sm:py-4 sm:text-[15px] sm:hover:scale-105"
                      onClick={handleStartBuilding}
                      disabled={!canStart}
                      aria-busy={isBuilding}
                      data-testid="button-build-now"
                    >
                      <Sparkles className="mr-2 h-4 w-4 shrink-0 sm:h-5 sm:w-5" aria-hidden="true" />
                      {isBuilding ? copy.hero.building : copy.hero.buildNow}
                    </Button>
                  </div>
                  {relayFailed && (
                    <p role="alert" className="px-4 py-2 text-sm">
                      {copy.toast.relayFailed}
                    </p>
                  )}
                  {tooLong && (
                    <p id="idea-length-error" role="alert" className="px-4 py-2 text-sm">
                      <strong>{copy.toast.tooLongTitle}</strong>{' '}
                      {copy.toast.tooLongDescription
                        .replace('{characters}', trimmed.length.toLocaleString(language))
                        .replace('{maximum}', PROMPT_MAX_CHARS.toLocaleString(language))}
                    </p>
                  )}
                </div>
              </div>

              <IdeaGallery language={language} picker={picker} disabled={isBuilding} />
              {/* Mobile-only: surface the secondary CTAs after the examples (hidden at sm+, where the original row below renders). */}
              <div className="sm:hidden mt-4 flex flex-col gap-3">
                <Button
                  size="lg"
                  variant="outline"
                  className="gap-2 px-6 py-4 text-base border-2 border-[var(--ecode-border)] hover:border-ecode-accent/50 w-full min-h-[48px]"
                  onClick={scrollToVideoDemo}
                  data-testid="button-watch-demo-mobile"
                >
                  <PlayCircle className="h-4 w-4 shrink-0 text-ecode-accent" aria-hidden="true" />
                  <span className="min-w-0 break-words">{demoLabel}</span>
                </Button>
                <Button
                  size="lg"
                  variant="ghost"
                  className="gap-2 px-6 py-4 text-base w-full min-h-[48px] text-[var(--ecode-text)] hover:text-ecode-accent"
                  onClick={() => navigate('/pricing')}
                  data-testid="button-view-pricing-mobile"
                >
                  <span className="min-w-0 break-words">{copy.hero.viewPricing}</span>
                  <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                </Button>
              </div>

              <div
                className="flex flex-wrap justify-center gap-4 mt-6 animate-fade-in"
                style={{ animationDelay: '600ms' }}
              >
                {copy.hero.assurances.map((assurance) => (
                  <div
                    key={assurance.id}
                    className="flex min-w-0 max-w-full items-center gap-2 text-[13px] text-[var(--ecode-text-muted)]"
                  >
                    <CheckCircle className="h-4 w-4 shrink-0 text-ecode-accent" aria-hidden="true" />
                    <span className="break-words">{assurance.text}</span>
                  </div>
                ))}
              </div>
            </div>

            <div
              className="hidden sm:flex sm:flex-row gap-3 sm:gap-4 justify-center items-center mt-8 animate-fade-in"
              style={{ animationDelay: '700ms' }}
            >
              <Button
                size="lg"
                variant="outline"
                className="gap-2 px-6 sm:px-8 py-4 sm:py-6 text-base sm:text-[15px] border-2 border-[var(--ecode-border)] hover:border-ecode-accent/50 w-full sm:w-auto min-h-[48px]"
                onClick={scrollToVideoDemo}
                data-testid="button-watch-demo"
              >
                <PlayCircle className="h-4 w-4 shrink-0 text-ecode-accent sm:h-5 sm:w-5" aria-hidden="true" />
                <span className="min-w-0 break-words">{demoLabel}</span>
              </Button>
              <Button
                size="lg"
                variant="ghost"
                className="gap-2 px-6 sm:px-8 py-4 sm:py-6 text-base sm:text-[15px] w-full sm:w-auto min-h-[48px] text-[var(--ecode-text)] hover:text-ecode-accent"
                onClick={() => navigate('/pricing')}
                data-testid="button-view-pricing"
              >
                <span className="min-w-0 break-words">{copy.hero.viewPricing}</span>
                <ArrowRight className="h-4 w-4 shrink-0 sm:h-5 sm:w-5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>

        <div className="absolute bottom-8 left-1/2 transform -translate-x-1/2 animate-bounce">
          <ChevronRight className="h-8 w-8 rotate-90 text-[var(--ecode-text-muted)]" aria-hidden="true" />
        </div>
      </section>

      {/* Deferred Sections - Lazy loaded via IntersectionObserver */}
      <DeferredSections templates={templates} templatesLoading={templatesLoading} />

      {/* BuildModeSelector Dialog */}
      <BuildModeSelector
        open={buildModeDialogOpen}
        onOpenChange={setBuildModeDialogOpen}
        onSelectMode={handleBuildModeSelect}
      />
    </MarketingLayout>
  );
}
