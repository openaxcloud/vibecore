// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectRunOrPublish, ProjectViewerShell, isRunOrPublish } from './ProjectViewerShell';
import { PreviewLanding } from '~/components/workbench/PreviewRecovery';
import { getProjectIdeCopy } from '~/lib/i18n/catalogs/project-ide';

afterEach(cleanup);

const collaborators = [
  { userId: 'other', roleKey: 'owner' },
  { userId: 'reader', roleKey: 'viewer' },
  { roleKey: 'viewer' },
];

function shell(viewerId?: string, language = 'en', available = false) {
  const copy = getProjectIdeCopy(language);

  return (
    <ProjectViewerShell viewerId={viewerId} collaborators={collaborators} label={copy['projectIde.readOnly']}>
      <ProjectRunOrPublish showLabel>
        <button>{copy['projectIde.run']}</button>
      </ProjectRunOrPublish>
      <ProjectRunOrPublish>
        <button>{copy['projectIde.publish']}</button>
      </ProjectRunOrPublish>
      <PreviewLanding language={language} status="idle" available={available} onCode={vi.fn()} onPreview={vi.fn()} />
    </ProjectViewerShell>
  );
}

it.each([
  ['fr', 'Lecture seule', 'Voir le code'],
  ['en', 'Read only', 'View code'],
])('keeps code available to the viewer, without run or publish (%s)', (language, label, code) => {
  const view = render(shell('reader', language));

  expect(screen.getByTestId('project-read-only').textContent).toBe(label);
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([code]);
  view.rerender(shell('reader', language, true));
  expect(screen.getAllByRole('button')).toHaveLength(2);
  expect(screen.getByRole('button', { name: code })).toBeTruthy();
});

it.each(['other', 'unknown', undefined])('does not infer a viewer role for %s', (id) => {
  const view = render(shell('reader'));

  view.rerender(shell(id));
  expect(screen.queryByTestId('project-read-only')).toBeNull();
  expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy();
});

it('keeps file and preview navigation in the viewer menus', () => {
  const actions = [
    'files',
    'run',
    'stop',
    'preview',
    'deploy',
    'deployments',
    'group-publish',
    'start-preview',
    'prepare-deploy',
    'editor',
  ];

  expect(actions.filter((action) => !isRunOrPublish(action))).toEqual(['files', 'preview', 'editor']);
});
