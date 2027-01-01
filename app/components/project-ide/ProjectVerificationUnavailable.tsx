import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';

export function ProjectVerificationUnavailable({ language }: { language: string }) {
  const copy = getProjectIdeCopy(language);

  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-6 overflow-auto bg-bolt-elements-background-depth-1 p-6 text-center text-bolt-elements-textPrimary">
      <h1 role="alert" className="max-w-md text-xl font-semibold">
        {copy['projectIde.verification.title']}
      </h1>
      {/* Same-URL router navigation skips revalidation. Reload the document to repeat the full check. */}
      <button
        type="button"
        className="min-h-11 rounded-lg bg-bolt-elements-textPrimary px-5 py-3 font-medium text-bolt-elements-background-depth-1 focus-visible:outline-offset-4"
        onClick={() => window.location.reload()}
      >
        {copy['projectIde.verification.retry']}
      </button>
    </main>
  );
}
