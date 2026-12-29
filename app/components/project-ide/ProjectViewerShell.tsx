import { createContext, useContext, type ReactNode } from 'react';

// Presentation only. An absent identity or collaborator list does not imply a role.
const ViewerLabel = createContext<string | undefined>(undefined);

export function ProjectViewerShell({
  viewerId,
  collaborators,
  label,
  children,
}: {
  viewerId?: string;
  collaborators: readonly { userId?: string; roleKey?: string }[];
  label: string;
  children: ReactNode;
}) {
  const viewer = Boolean(
    viewerId && collaborators.some((user) => user.userId === viewerId && user.roleKey === 'viewer'),
  );

  return (
    <ViewerLabel.Provider value={viewer ? label : undefined}>
      <div className="bolt-project-ide-shell h-dvh w-screen overflow-hidden" data-project-viewer={viewer || undefined}>
        {children}
      </div>
    </ViewerLabel.Provider>
  );
}

export function useProjectViewerLabel() {
  return useContext(ViewerLabel);
}

export function ProjectRunOrPublish({ children, showLabel }: { children: ReactNode; showLabel?: boolean }) {
  const label = useProjectViewerLabel();

  if (!label) {
    return <>{children}</>;
  }

  return showLabel ? (
    <span
      data-testid="project-read-only"
      className="self-center justify-self-center whitespace-nowrap px-2 text-xs font-medium text-bolt-elements-textSecondary"
    >
      {label}
    </span>
  ) : null;
}

export function isRunOrPublish(id: string) {
  return [
    'run',
    'stop',
    'deploy',
    'deployment',
    'deployments',
    'publishing',
    'group-publish',
    'start-preview',
    'prepare-deploy',
  ].includes(id);
}
