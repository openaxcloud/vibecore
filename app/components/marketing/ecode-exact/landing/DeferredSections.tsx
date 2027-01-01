import { Suspense, type ReactNode } from 'react';
import { SectionSkeleton } from './LandingSkeleton';
import { SectionLoadBoundary } from './SectionLoadBoundary';
import LandingTools from './sections/LandingTools';
import LandingPreview from './sections/LandingVideo';
import { instrumentedLazy, useDeferredRender } from '~/components/marketing/ecode-exact/EcodeExactUi';

const LandingTemplates = instrumentedLazy(() => import('./sections/LandingTemplates'), 'LandingTemplates');
const LandingLanguages = instrumentedLazy(() => import('./sections/LandingLanguages'), 'LandingLanguages');
const LandingCta = instrumentedLazy(() => import('./sections/LandingCTA'), 'LandingCTA');

interface DeferredSectionsProps {
  templates: any[];
  templatesLoading: boolean;
}

interface DeferredSectionProps {
  innerRef: React.Ref<HTMLDivElement>;
  shouldRender: boolean;
  name: string;
  fallback: ReactNode;
  children: ReactNode;
}

/**
 * Renders one intersection-deferred section. While off-screen (or before the
 * chunk loads) it shows `fallback`. Once on-screen it lazily mounts `children`,
 * with a {@link SectionLoadBoundary} so a failed chunk import degrades to the
 * same `fallback` instead of tearing down the whole landing page.
 */
function DeferredSection({ innerRef, shouldRender, name, fallback, children }: DeferredSectionProps) {
  return (
    <div ref={innerRef}>
      {shouldRender ? (
        <SectionLoadBoundary name={name} fallback={fallback}>
          <Suspense fallback={fallback}>{children}</Suspense>
        </SectionLoadBoundary>
      ) : (
        fallback
      )}
    </div>
  );
}

export function DeferredSections({ templates, templatesLoading }: DeferredSectionsProps) {
  const templatesSection = useDeferredRender({ rootMargin: '200px' });
  const languagesSection = useDeferredRender({ rootMargin: '200px' });
  const ctaSection = useDeferredRender({ rootMargin: '200px' });

  return (
    <>
      {/* Mount the tools above the anchor too, so a placeholder swap cannot move the screenshot mid-scroll. */}
      <LandingTools />
      <LandingPreview />

      <DeferredSection
        innerRef={templatesSection.ref}
        shouldRender={templatesSection.shouldRender}
        name="LandingTemplates"
        fallback={<SectionSkeleton />}
      >
        <LandingTemplates templates={templates} isLoading={templatesLoading} />
      </DeferredSection>

      <DeferredSection
        innerRef={languagesSection.ref}
        shouldRender={languagesSection.shouldRender}
        name="LandingLanguages"
        fallback={<SectionSkeleton />}
      >
        <LandingLanguages />
      </DeferredSection>

      <DeferredSection
        innerRef={ctaSection.ref}
        shouldRender={ctaSection.shouldRender}
        name="LandingCTA"
        fallback={<SectionSkeleton height="h-64" />}
      >
        <LandingCta />
      </DeferredSection>
    </>
  );
}
