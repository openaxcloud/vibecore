import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';

type Props = { projectId: string; children: ReactNode; className?: string; testId?: string };

export function ProjectExportButton({ projectId, children, className, testId }: Props) {
  const { i18n } = useTranslation();
  const copy = getProjectIdeCopy(i18n.resolvedLanguage ?? i18n.language);
  const active = useRef<AbortController | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'loading' | 'expired' | 'failed'>('idle');
  const path = encodeURIComponent(projectId);

  useEffect(() => {
    setState('idle');

    return () => {
      active.current?.abort();
      active.current = undefined;
    };
  }, [projectId]);

  async function download() {
    if (active.current) {
      return;
    }

    const controller = new AbortController();
    active.current = controller;
    setState('loading');

    try {
      const response = await fetch('/api/projects/' + path + '/project-action?intent=export', {
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { accept: 'application/zip' },
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        return;
      }

      if (response.status === 401) {
        setState('expired');
        return;
      }

      if (
        response.status !== 200 ||
        response.redirected ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/zip' ||
        !/^attachment(?:;|$)/i.test(response.headers.get('content-disposition') ?? '')
      ) {
        throw new Error();
      }

      const bytes = await response.arrayBuffer();

      // Parse the central directory without inflating the user's files.
      const { default: Zip } = await import('jszip');
      await Zip.loadAsync(bytes);

      if (controller.signal.aborted) {
        return;
      }

      const objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));

      try {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = path + '.zip';
        link.click();
        setState('idle');
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      }
    } catch {
      if (!controller.signal.aborted) {
        setState('failed');
      }
    } finally {
      if (active.current === controller) {
        active.current = undefined;
      }
    }
  }

  return (
    <>
      <button
        type="button"
        className={className}
        data-testid={testId}
        onClick={download}
        disabled={state === 'loading'}
        aria-busy={state === 'loading'}
      >
        {state === 'loading' ? copy['projectIde.export.loading'] : children}
      </button>
      {state === 'expired' || state === 'failed' ? (
        <p role="alert" className="whitespace-normal px-2 py-1 text-sm">
          {state === 'expired' ? (
            <>
              {copy['projectIde.export.expired']}{' '}
              <a
                className="underline"
                href={'/login?returnTo=' + encodeURIComponent('/projects/' + path + '/ide?panel=settings')}
              >
                {copy['projectIde.export.signIn']}
              </a>
            </>
          ) : (
            copy['projectIde.export.failed']
          )}
        </p>
      ) : null}
    </>
  );
}
