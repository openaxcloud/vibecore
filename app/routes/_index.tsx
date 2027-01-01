import type { LoaderFunctionArgs, MetaFunction } from 'react-router';

import { landingScreenshot } from '~/components/marketing/ecode-exact/landing/sections/landing-screenshot';
import LandingOptimized from '~/components/marketing/ecode-exact/pages/LandingOptimized';
import { getMarketingExactLandingForumCopy } from '~/lib/i18n/catalogs/marketing-exact-landing-forum';
import { resolveRequestLocale } from '~/lib/i18n/request-locale';
import { MARKETING_SITE_URL, socialMetaTags } from '~/utils/social-meta';

// In-repo SSR (main Remix app) rather than the prebuilt external marketing bundle.
export function loader({ request }: LoaderFunctionArgs) {
  return { language: resolveRequestLocale(request).language };
}

export const meta: MetaFunction<typeof loader> = ({ data }) => {
  const seo = getMarketingExactLandingForumCopy(data?.language).exactLanding.seo;

  const social = socialMetaTags({
    ...seo,
    image: { ...landingScreenshot, src: MARKETING_SITE_URL + landingScreenshot.src },
  });

  return [{ title: seo.title }, { name: 'description', content: seo.description }, ...social];
};

export default function IndexRoute() {
  return <LandingOptimized />;
}
