// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectResourcesPanel } from './ProjectResourcesPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string, args?: { time?: string }) => args?.time ?? key }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const replies: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => replies.push(resolve)));

  const view = render(<ProjectResourcesPanel projectId="fixture" workspaceId="a" />);
  const trigger = () => fireEvent.click(screen.getByTestId('project-resources-trigger'));
  const refresh = () => fireEvent.click(screen.getByLabelText('workspaceResources.refresh'));

  const reply = async (index: number, percent: number, day = 2) => {
    const resources = {
      memory: { usedBytes: percent, limitBytes: 100, source: 'fixture' },
      cpu: null,
      storage: null,
      capturedAt: new Date(2026, 0, day, 12).toISOString(),
    };
    await act(async () => {
      replies[index](new Response(JSON.stringify({ ok: true, resources }), { status: percent < 0 ? 503 : 200 }));
    });
  };

  trigger();

  return { ...view, trigger, refresh, reply, replies };
}

describe('ProjectResourcesPanel', () => {
  it('lets a slow reading finish before polling again and stops when closed', async () => {
    vi.useFakeTimers();

    const { reply, replies, trigger } = setup();

    act(() => vi.advanceTimersByTime(6_000));
    await reply(0, 48);
    expect(screen.getByTestId('project-resources-summary').textContent).toBe('48 %');
    expect(replies).toHaveLength(1);

    act(() => vi.advanceTimersByTime(4_000));
    expect(replies).toHaveLength(2);
    trigger();
    await reply(1, 99);
    act(() => vi.advanceTimersByTime(10_000));
    expect(replies).toHaveLength(2);
    expect(screen.getByTestId('project-resources-summary').textContent).toBe('48 %');
  });

  it('disables refresh without a workspace', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<ProjectResourcesPanel projectId="fixture" />);
    fireEvent.click(screen.getByRole('button', { name: 'workspaceResources.title' }));

    const refresh = screen.getByRole('button', { name: 'workspaceResources.refresh' });
    expect(refresh).toHaveProperty('disabled', true);
    fireEvent.click(refresh);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByTestId('project-resources-unavailable')).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it.each([null, 'b'])('clears readings when the workspace becomes %s', async (workspaceId) => {
    const { rerender, reply, refresh } = setup();
    await reply(0, 70);
    refresh();
    rerender(<ProjectResourcesPanel projectId="fixture" workspaceId={workspaceId} />);
    await reply(1, 80);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByTestId('project-resources-summary')).toBeNull();
    expect(
      screen.getByTestId(workspaceId ? 'project-resources-loading' : 'project-resources-unavailable'),
    ).toBeTruthy();
  });

  it.each([70, -1])('ignores late result %i after a newer success', async (value) => {
    const { refresh, reply } = setup();
    refresh();
    await reply(1, 35);
    await reply(0, value, 1);
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('35');
  });

  it('distinguishes identical times on different days and marks pending refresh', async () => {
    const { refresh, reply } = setup();
    await reply(0, 0, 1);

    const previous = screen.getByRole('dialog').textContent;
    refresh();
    expect(screen.getByTestId('project-resources-loading')).toBeTruthy();
    await reply(1, 0);
    expect(screen.getByRole('dialog').textContent).not.toBe(previous);
  });
});
