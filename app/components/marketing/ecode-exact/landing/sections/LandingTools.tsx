import { FileCode2, FolderTree, GitBranch, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getMarketingLandingRemainingCopy } from '~/lib/i18n/catalogs/marketing-landing-remaining';

const tools = [
  { labelKey: 'marketingLanding.tools.files', Icon: FolderTree },
  { labelKey: 'marketingLanding.tools.editor', Icon: FileCode2 },
  { labelKey: 'marketingLanding.tools.search', Icon: Search },
  { labelKey: 'marketingLanding.tools.branch', Icon: GitBranch },
] as const;

export default function LandingTools() {
  const { i18n } = useTranslation();
  const copy = getMarketingLandingRemainingCopy(i18n.resolvedLanguage ?? i18n.language);

  return (
    <section
      className="bg-[var(--ecode-surface-tertiary)] py-10 sm:py-14"
      aria-labelledby="landing-tools-title"
      data-testid="section-tools"
    >
      <div className="container-responsive">
        <h2 id="landing-tools-title" className="mb-8 text-center text-2xl font-semibold text-[var(--ecode-text)]">
          {copy['marketingLanding.tools.title']}
        </h2>
        <ul className="grid list-none grid-cols-2 gap-x-4 gap-y-8 p-0 md:grid-cols-4">
          {tools.map((tool) => (
            <li
              key={tool.labelKey}
              className="flex min-w-0 flex-col items-center gap-3 text-center text-[var(--ecode-text)]"
            >
              <tool.Icon aria-hidden className="h-6 w-6 text-[var(--ecode-orange)]" />
              <span className="max-w-full break-words text-base font-medium">{copy[tool.labelKey]}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
