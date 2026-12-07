import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SiPython,
  SiJavascript,
  SiTypescript,
  SiGo,
  SiReact,
  SiNextdotjs,
  SiVuedotjs,
  SiSvelte,
  SiTailwindcss,
  SiNodedotjs,
  SiRust,
  SiPhp,
  SiDocker,
  SiKubernetes,
} from 'react-icons/si';
import { getMarketingExactAccountLanguagesCopy } from '~/lib/i18n/catalogs/marketing-exact-account-languages';
import { getMarketingLandingRemainingCopy } from '~/lib/i18n/catalogs/marketing-landing-remaining';

const languages = [
  { name: 'Python', icon: SiPython, color: '#3776AB' },
  { name: 'JavaScript', icon: SiJavascript, color: '#F7DF1E' },
  { name: 'TypeScript', icon: SiTypescript, color: '#3178C6' },
  { name: 'Go', icon: SiGo, color: '#00ADD8' },
  { name: 'React', icon: SiReact, color: '#61DAFB' },

  /*
   * Next.js's brand mark is pure-black, which disappears on the dark
   * --ecode-surface tile; use a near-white tone so it stays legible.
   */
  { name: 'Next.js', icon: SiNextdotjs, color: '#F5F5F5' },
  { name: 'Vue', icon: SiVuedotjs, color: '#4FC08D' },
  { name: 'Svelte', icon: SiSvelte, color: '#FF3E00' },
  { name: 'Tailwind', icon: SiTailwindcss, color: '#06B6D4' },
  { name: 'Node.js', icon: SiNodedotjs, color: '#339933' },

  /*
   * Rust's monochrome logo is pure-black, which disappears on the dark
   * --ecode-surface tile; use Rust's documented dark-mode tone so it stays visible.
   */
  { name: 'Rust', icon: SiRust, color: '#DEA584' },
  { name: 'PHP', icon: SiPhp, color: '#777BB4' },
  { name: 'Docker', icon: SiDocker, color: '#2496ED' },
  { name: 'Kubernetes', icon: SiKubernetes, color: '#326CE5' },
];

export default function LandingLanguages() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getMarketingLandingRemainingCopy(language);
  const rustNoteId = useId();

  const rustNote = getMarketingExactAccountLanguagesCopy(language).exactLanguages.languages.items.find(
    (item) => item.id === 'rust',
  )?.note;

  return (
    <section className="py-20 bg-[var(--ecode-background)]" data-testid="section-languages">
      <div className="container-responsive max-w-7xl">
        <div className="text-center mb-12 animate-fade-in">
          <h2 className="mb-4 break-words text-4xl font-bold text-[var(--ecode-text)] sm:text-5xl">
            {copy['marketingLanding.languages.title']}
          </h2>
          <p className="mx-auto max-w-3xl break-words text-xl leading-relaxed text-[var(--ecode-text-muted)]">
            {copy['marketingLanding.languages.description']}
          </p>
        </div>

        <div className="flex flex-wrap justify-center gap-8">
          {languages.map((lang, index) => {
            const Icon = lang.icon;
            return (
              <div
                key={index}
                {...(lang.name === 'Rust' && rustNote
                  ? { role: 'group', 'aria-label': lang.name, 'aria-describedby': rustNoteId }
                  : {})}
                className="group flex flex-col items-center gap-2 animate-fade-in"
                style={{ animationDelay: `${index * 50}ms` }}
              >
                <div className="w-16 h-16 rounded-xl bg-[var(--ecode-surface)] border border-[var(--ecode-border)] flex items-center justify-center transition-all duration-300 group-hover:border-ecode-accent/50 group-hover:scale-110">
                  <Icon className="h-8 w-8" style={{ color: lang.color }} aria-hidden />
                </div>
                <span className="text-[13px] text-[var(--ecode-text-muted)]">{lang.name}</span>
              </div>
            );
          })}
        </div>
        {rustNote && (
          <p id={rustNoteId} className="mt-6 text-center text-sm text-[var(--ecode-text-muted)]">
            {rustNote}
          </p>
        )}
      </div>
    </section>
  );
}
