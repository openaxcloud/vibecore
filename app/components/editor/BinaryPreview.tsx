import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { preparePng } from './png-preview';

interface BinaryPreviewProps {
  filePath: string;
  value: string;
  restoreFocus?: boolean;
}

type Preview = {
  filePath: string;
  value: string;
  state: 'unsupported' | 'invalid' | 'limit' | 'loading' | 'ready';
  url?: string;
};

export function BinaryPreview({ filePath, value, restoreFocus }: BinaryPreviewProps) {
  const { t } = useTranslation();
  const region = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const current = preview?.filePath === filePath && preview.value === value ? preview : undefined;
  const state = current?.state ?? 'loading';
  const name = filePath.split('/').pop() || filePath;

  useEffect(() => {
    if (restoreFocus && document.activeElement === document.body) {
      region.current?.focus({ preventScroll: true });
    }
  }, [filePath, restoreFocus]);

  useEffect(() => {
    let url: string | undefined;

    try {
      const result = preparePng(filePath, value);

      if (typeof result === 'string') {
        setPreview({ filePath, value, state: result });
        return undefined;
      }

      url = URL.createObjectURL(result);
      setPreview({ filePath, value, state: 'loading', url });
    } catch {
      setPreview({ filePath, value, state: 'invalid' });
    }

    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [filePath, value]);

  const message = {
    loading: t('editorPreview.loading'),
    unsupported: t('editorPreview.unsupported'),
    invalid: t('editorPreview.invalid'),
    limit: t('editorPreview.limit'),
    ready: t('editorPreview.ready'),
  }[state];

  return (
    <section
      ref={region}
      tabIndex={0}
      aria-label={name}
      className="flex h-full min-h-0 w-full flex-1 flex-col items-center justify-center gap-3 overflow-auto p-4 text-center text-sm text-bolt-elements-textPrimary focus-visible:outline focus-visible:outline-2"
    >
      <div role="status" aria-atomic="true" className={state === 'ready' ? 'sr-only' : undefined}>
        {message}
      </div>
      {current?.url && (
        <img
          key={current.url}
          src={current.url}
          alt={name}
          decoding="async"
          hidden={state !== 'ready'}
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
          onLoad={async (event) => {
            try {
              await event.currentTarget.decode();
              setPreview((previous) => (previous === current ? { ...current, state: 'ready' } : previous));
            } catch {
              setPreview((previous) => (previous === current ? { filePath, value, state: 'invalid' } : previous));
            }
          }}
          onError={() =>
            setPreview((previous) => (previous === current ? { filePath, value, state: 'invalid' } : previous))
          }
        />
      )}
    </section>
  );
}
