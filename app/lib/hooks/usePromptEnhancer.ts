import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '~/components/ui/use-toast';
import { getClientRuntimeResidualCopy } from '~/lib/i18n/catalogs/client-runtime-residual';
import type { ProviderInfo } from '~/types/model';

export function usePromptEnhancer() {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const copy = getClientRuntimeResidualCopy(language);
  const [enhancingPrompt, setEnhancingPrompt] = useState(false);
  const [promptEnhanced, setPromptEnhanced] = useState(false);

  const pending = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => pending.current?.abort(), []);

  const resetEnhancer = useCallback(() => {
    pending.current?.abort();
    pending.current = undefined;
    setEnhancingPrompt(false);
    setPromptEnhanced(false);
  }, []);

  const enhancePrompt = async (
    input: string,
    setInput: (value: string) => void,
    model: string,
    provider: ProviderInfo,
    apiKeys?: Record<string, string>,
  ) => {
    pending.current?.abort();

    const operation = new AbortController();
    pending.current = operation;
    setEnhancingPrompt(true);
    setPromptEnhanced(false);

    try {
      const response = await fetch('/api/enhancer', {
        method: 'POST',
        signal: operation.signal,
        body: JSON.stringify({ message: input, model, provider, apiKeys }),
      });

      // Until the whole stream succeeds, the original editable draft is authoritative.
      const enhanced = response.ok ? await response.text() : '';

      if (operation.signal.aborted) {
        return;
      }

      if (!enhanced.trim()) {
        toast.error(copy['clientRuntime.promptEnhancer.failed']);

        return;
      }

      setInput(enhanced);
      setPromptEnhanced(true);
      toast.success(copy['clientRuntime.promptEnhancer.success']);
    } catch {
      if (!operation.signal.aborted) {
        toast.error(copy['clientRuntime.promptEnhancer.failed']);
      }
    } finally {
      if (pending.current === operation) {
        pending.current = undefined;
        setEnhancingPrompt(false);
      }
    }
  };

  return { enhancingPrompt, promptEnhanced, enhancePrompt, resetEnhancer };
}
