// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { atom } from 'nanostores';
import { afterEach, expect, it, vi } from 'vitest';
import { PreviewRecoveryProvider, useReportPreviewPort } from './PreviewRecovery';
import { PreviewRuntimeBadge } from './PreviewRuntimeBadge';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

function Frame({ port }: { port: number }) {
  useReportPreviewPort('alpha', port);
  return null;
}

it('only names a live port shared by the mounted views of this project', () => {
  const state = atom({ status: 'running' });
  const open = vi.fn();

  const views = (ports: number[], stopped = false) => (
    <PreviewRecoveryProvider scope="alpha" state={state}>
      {ports.map((port) => (
        <Frame key={port} port={port} />
      ))}
      <PreviewRuntimeBadge
        projectId="alpha"
        language="en"
        previews={[
          { port: 3000, projectId: 'beta', baseUrl: 'https://other.example.test', ready: true },
          { port: 4166, projectId: 'alpha', baseUrl: 'https://one.example.test', ready: true },
          { port: 5173, projectId: 'alpha', baseUrl: 'https://two.example.test', ready: true },
          { port: 8080, projectId: 'alpha', baseUrl: 'https://down.example.test', ready: true, serving: false },
        ]}
        stopped={stopped}
        workspaceLoading={false}
        previewServerState={state.get()}
        isRuntimeReallyRunning={!stopped}
        runtimeStatusSummary="Runtime"
        runtimeDevServerSummary="Dev"
        onClick={open}
      />
    </PreviewRecoveryProvider>
  );

  const { rerender } = render(views([4166, 5173]));
  const button = screen.getByRole('button');
  expect(button.textContent).toContain('baseChatAst.port.choose');
  expect(button.textContent).not.toMatch(/4166|5173/);
  rerender(views([5173]));
  expect(button.textContent).toContain('5173');
  fireEvent.click(button);
  expect(open).toHaveBeenCalledOnce();
  rerender(views([5173], true));
  expect(button.textContent).not.toContain('5173');
  rerender(views([3000]));
  expect(button.textContent).not.toContain('3000');
  rerender(views([8080]));
  expect(button.textContent).toContain('baseChatAst.port.compactDetecting');
  expect(button.textContent).not.toContain('8080');
});
