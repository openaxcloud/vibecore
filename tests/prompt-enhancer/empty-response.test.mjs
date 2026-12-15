import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const states = [];
const notices = [];
globalThis.promptEnhancerFixture = { states, notices };

const dependencies = {
  react:
    'export const useRef = current => ({current}); export function useState(value) { const i = promptEnhancerFixture.states.push(value) - 1; return [value, v => promptEnhancerFixture.states[i] = v] }',
  'react-i18next': 'export const useTranslation = () => ({i18n: {language: "fr"}})',
  '~/components/ui/use-toast':
    'export const toast = {error: () => promptEnhancerFixture.notices.push("error"), success: () => promptEnhancerFixture.notices.push("success")}',
  '~/lib/i18n/catalogs/client-runtime-residual': 'export const getClientRuntimeResidualCopy = () => ({})',
  '~/utils/logger': 'export const createScopedLogger = () => ({trace() {}, error() {}})',
};
registerHooks({
  resolve(name, context, next) {
    if (Object.hasOwn(dependencies, name)) {
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(dependencies[name]) };
    }

    return next(name, context);
  },
});

const { usePromptEnhancer } = await import('../../app/lib/hooks/usePromptEnhancer.ts');

for (const [idea, enhanced] of [
  ['Créer un café ☕', ''],
  ['編集する 🌱', '  \n'],
  ['Dessine un vélo 🚲', 'Créer 東京 🚲'],
]) {
  test(idea, async (t) => {
    states.length = notices.length = 0;

    let input = idea;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, '/api/enhancer');
      assert.equal(JSON.parse(options.body).message, idea);

      return new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of new TextEncoder().encode(enhanced)) {
              controller.enqueue(Uint8Array.of(byte));
            }
            controller.close();
          },
        }),
      );
    });

    const { enhancePrompt } = usePromptEnhancer();
    await enhancePrompt(
      idea,
      (value) => {
        input = value;
      },
      'fixture',
      {},
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(input, enhanced.trim() ? enhanced : idea);
    assert.deepEqual(states, [false, Boolean(enhanced.trim())]);
    assert.deepEqual(notices, [enhanced.trim() ? 'success' : 'error']);
  });
}
