import {
  Coffee,
  Camera,
  MapPin,
  Users,
  Store,
  ShoppingCart,
  MessageSquare,
  Bot,
  LineChart,
  Briefcase,
  ListTodo,
  CalendarDays,
  HardHat,
  Sun,
} from 'lucide-react';
import { useState, type RefObject } from 'react';
import {
  getMarketingExactLandingForumCopy,
  PRIMARY_IDEA_COUNT,
  type LandingExampleId,
} from '~/lib/i18n/catalogs/marketing-exact-landing-forum';

const EXAMPLE_VISUALS: Record<LandingExampleId, { icon: typeof ShoppingCart; color: string }> = {
  workshop: { icon: CalendarDays, color: 'text-orange-600' },
  sites: { icon: HardHat, color: 'text-blue-600' },
  solar: { icon: Sun, color: 'text-amber-600' },
  website: { icon: Coffee, color: 'text-orange-600' },
  portfolio: { icon: Camera, color: 'text-violet-600' },
  tracker: { icon: MapPin, color: 'text-teal-600' },
  insights: { icon: LineChart, color: 'text-blue-600' },
  shop: { icon: Store, color: 'text-pink-600' },
  team: { icon: Users, color: 'text-indigo-600' },
  ecommerce: { icon: ShoppingCart, color: 'text-orange-600' },
  chat: { icon: MessageSquare, color: 'text-orange-600' },
  chatbot: { icon: Bot, color: 'text-orange-600' },
  dashboard: { icon: LineChart, color: 'text-orange-600' },
  saas: { icon: Briefcase, color: 'text-orange-600' },
  project: { icon: ListTodo, color: 'text-orange-600' },
};

// Only handles edits. The host owns the draft and all navigation and submission.
export function useIdeaPicker(
  value: string,
  edit: (text: string) => void,
  field: RefObject<HTMLTextAreaElement | null>,
) {
  const [undo, setUndo] = useState<{ original: string; last: string }>();

  function choose(next: string) {
    if (next !== value) {
      const original = undo?.last === value ? undo.original : value;
      setUndo({ original, last: next });
      edit(next);
    }

    field.current?.focus();
  }

  function restore() {
    if (undo) {
      edit(undo.original);
      setUndo(undefined);
      field.current?.focus();
    }
  }

  return { value, choose, restore: undo && undo.last === value && undo.original !== value ? restore : undefined };
}

export function IdeaGallery({
  language,
  picker,
  disabled,
}: {
  language: string;
  picker: ReturnType<typeof useIdeaPicker>;
  disabled: boolean;
}) {
  const copy = getMarketingExactLandingForumCopy(language).exactLanding;

  const examples = copy.hero.examples.map((example) => ({
    ...example,
    ...EXAMPLE_VISUALS[example.id],
  }));

  const renderExamples = (items: typeof examples) => (
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
      {items.map((example) => {
        const { id, icon: Icon, color, label, prompt } = example;

        return (
          <button
            key={id}
            type="button"
            onClick={() => picker.choose(prompt)}
            disabled={disabled}
            aria-pressed={picker.value === prompt}
            className="flex min-h-[48px] min-w-0 items-center gap-2 rounded-xl border border-[var(--ecode-border,var(--bolt-elements-borderColor))] bg-[var(--ecode-surface,var(--bolt-elements-background-depth-1))] px-2 py-2 text-left text-[13px] font-medium text-[var(--ecode-text,var(--bolt-elements-textPrimary))] hover:border-ecode-accent focus-visible:ring-2 focus-visible:ring-ecode-accent sm:px-4 sm:text-sm"
            data-testid={`button-example-${id}`}
          >
            <Icon className={`shrink-0 h-5 w-5 ${color}`} aria-hidden="true" />
            <span className="min-w-0 break-words">{label}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="mt-4 text-left" role="group" aria-labelledby="idea-gallery-label">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 text-[13px] font-semibold text-[var(--ecode-text,var(--bolt-elements-textPrimary))]">
        <p id="idea-gallery-label">{copy.hero.examplesTitle}</p>
        {picker.restore && (
          <button
            type="button"
            data-testid="restore-idea"
            onClick={picker.restore}
            disabled={disabled}
            className="min-h-[44px] underline"
          >
            {copy.hero.restoreIdea}
          </button>
        )}
      </div>
      {renderExamples(examples.slice(0, PRIMARY_IDEA_COUNT))}
      <details className="mt-1">
        <summary className="cursor-pointer py-3 text-center text-sm text-[var(--ecode-text-muted,var(--bolt-elements-textSecondary))]">
          {copy.hero.moreIdeas}
        </summary>
        {renderExamples(examples.slice(PRIMARY_IDEA_COUNT))}
      </details>
    </div>
  );
}
