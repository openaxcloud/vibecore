import { useTranslation } from 'react-i18next';
import { landingScreenshot } from './landing-screenshot';
import { getMarketingLandingVideoCopy } from '~/lib/i18n/catalogs/marketing-landing-templates-video';

export default function LandingPreview() {
  const { i18n } = useTranslation();
  const copy = getMarketingLandingVideoCopy(i18n.resolvedLanguage ?? i18n.language);

  return (
    <section
      id="video-demo"
      data-testid="section-video-demo"
      aria-labelledby="landing-preview-heading"
      className="scroll-mt-24 bg-[var(--ecode-background)] py-12 sm:py-16"
    >
      <div className="container-responsive max-w-5xl text-center">
        <h2 id="landing-preview-heading" className="mb-6 text-3xl font-bold text-[var(--ecode-text)]">
          {copy['marketingLandingVideo.title']}
        </h2>
        <figure className="m-0">
          <img
            src={landingScreenshot.src}
            width={landingScreenshot.width}
            height={landingScreenshot.height}
            loading="lazy"
            alt={copy['marketingLandingVideo.mediaLabel']}
            className="block h-auto w-full rounded-xl border border-[var(--ecode-border)]"
          />
          <figcaption className="mt-4 text-sm text-[var(--ecode-text-muted)]">
            {copy['marketingLandingVideo.caption']}
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
