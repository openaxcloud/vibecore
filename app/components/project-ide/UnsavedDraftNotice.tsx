import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';

/** Mounted only while this pane's document is dirty. A clipboard copy never acknowledges a save. */
export function UnsavedDraftNotice({ value }: { value: string }) {
  const { i18n } = useTranslation();
  const copy = getProjectIdeCopy(i18n.resolvedLanguage ?? i18n.language);
  const [visible, setVisible] = useState(false);
  const [result, setResult] = useState<{ value: string; copied: boolean }>();

  useEffect(() => {
    if (visible) {
      return undefined;
    }

    const timer = window.setTimeout(() => setVisible(true), 3000);

    return () => window.clearTimeout(timer);
  }, [value, visible]);

  if (!visible) {
    return null;
  }

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult({ value, copied: true });
    } catch {
      setResult({ value, copied: false });
    }
  };

  const key =
    result?.value !== value
      ? 'projectIde.draft.pending'
      : result.copied
        ? 'projectIde.draft.copied'
        : 'projectIde.draft.manual';

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 px-3 py-1">
      <span role="status" className="min-w-0 flex-1 text-sm text-bolt-elements-textPrimary">
        {copy[key]}
      </span>
      <button
        type="button"
        className="min-h-11 rounded px-2 text-sm underline focus-visible:outline"
        onClick={copyDraft}
      >
        {copy['projectIde.draft.copy']}
      </button>
    </div>
  );
}
