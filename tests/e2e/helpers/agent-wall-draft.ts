import { expect, type Page } from '@playwright/test';
import { chatDraftKey } from '~/lib/persistence/chat-conflict-draft';

export async function prepareWallDraft(page: Page, project: string, viewer: string, draft: string) {
  expect(viewer).toBeTruthy();
  expect(project).toBeTruthy();

  const legacy = chatDraftKey(project, viewer)!;
  const initial = 'Unsent before creating a conversation';
  const otherViewer = 'Unsent for another viewer';
  const otherThread = 'Unsent in another conversation';
  const copies: Record<string, string> = { [legacy]: initial };
  const leaks: string[] = [];
  const texts = [initial, draft, otherViewer, otherThread];

  /*
   * The synthetic chat stream never reaches Playwright's network interception.
   * The stream fixture records its payload separately, without retaining prompt text.
   */
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;

    if (path.startsWith('/api/') && texts.some((text) => request.postData()?.includes(text))) {
      leaks.push(request.method());
    }
  });

  let conversation: string | undefined;

  await page.exposeFunction('wallDraftEntries', (id: string) => {
    expect(conversation).toBeUndefined();
    expect(id).toBeTruthy();
    conversation = id;

    const scoped = {
      [chatDraftKey(project, viewer, id)!]: draft,
      [chatDraftKey(project, viewer + '-other', id)!]: otherViewer,
      [chatDraftKey(project, viewer, id + '-other')!]: otherThread,
    };
    Object.assign(copies, scoped);

    return scoped;
  });

  await page.addInitScript(
    ({ legacy, initial, endpoint }) => {
      if (window !== window.top || sessionStorage.getItem('wall-initialized')) {
        return;
      }

      sessionStorage.setItem(legacy, initial);
      sessionStorage.setItem('wall-initialized', '1');

      /*
       * Preserve the first-send transition. Install a separate unsent copy before
       * React receives the creation response and mounts the scoped recovery UI.
       */
      const original = window.fetch.bind(window);

      window.fetch = async (input, init) => {
        const response = await original(input, init);
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);

        if (response.ok && url.origin === location.origin && url.pathname === endpoint && init?.method === 'POST') {
          const { conversation } = await response.clone().json();
          const bridge = window as Window & { wallDraftEntries?: (id: string) => Promise<Record<string, string>> };
          const entries = await bridge.wallDraftEntries!(conversation.id);

          for (const [key, value] of Object.entries(entries)) {
            sessionStorage.setItem(key, value);
          }
        }

        return response;
      };
    },
    { legacy, initial, endpoint: '/api/projects/' + encodeURIComponent(project) + '/ai/conversations' },
  );

  return {
    texts,
    async verify(sends: number) {
      expect(conversation).toBeTruthy();
      expect(leaks).toEqual([]);

      const actual = await page.evaluate(
        (keys) => ({
          copies: Object.fromEntries(keys.map((key) => [key, sessionStorage.getItem(key)])),
          sends: JSON.parse(sessionStorage.getItem('wall-sends') ?? '[]'),
        }),
        Object.keys(copies),
      );

      expect(actual.copies).toEqual(copies);
      expect(actual.sends).toEqual(Array.from({ length: sends }, () => ({ conversation, leaked: false })));
    },
  };
}
