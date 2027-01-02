import { test, expect } from '@playwright/test';
import { build } from 'esbuild';

const text = 'Synthetic follow-up';

let bundle: string;
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
import { createRoot } from 'react-dom/client';
import { useState, useRef } from 'react';
import { ChatBox } from '~/components/chat/ChatBox';
import Alert from '~/components/chat/LLMApiAlert';
import { acceptPromptReceipt } from '~/components/chat/prompt-receipt';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
i18n.use(initReactI18next).init({ lng: 'en', resources: {} });
function Fixture() {
  const [input, setInput] = useState('');
  const [failed, setFailed] = useState(null);
  const [count, setCount] = useState(0);
  const field = useRef(null);
  const revision = useRef(0);
  const pending = useRef();
  const context = { projectId: 'p', viewerId: 'v', conversationId: 'c' };
  const send = () => {
    setCount((n) => n + 1);
    const submitted = {
      ...context,
      messageId: 'u',
      text: input,
      content: input,
      saved: false,
      draftRevision: ++revision.current,
    };
    pending.current = submitted;
    setFailed(submitted);
  };
  const receive = (current) => {
    const submitted = pending.current;
    const rows = [{ clientId: 'old', role: 'user', content: 'previous' }];
    if (current) rows.push({ clientId: 'u', role: 'user', content: submitted.content });
    const reply = {
      viewerId: 'v',
      conversation: { projectId: 'p', id: 'c' },
      messages: rows.map((row) => ({ ...row, id: 'r-' + row.clientId, conversationId: 'c' })),
      syncResults: rows.map((row) => ({ id: 'r-' + row.clientId, stale: false })),
    };
    const receipt = acceptPromptReceipt(pending, submitted, rows, reply, context);
    if (receipt) {
      setFailed(receipt.acknowledged);
      if (submitted.draftRevision === revision.current && input === submitted.text) setInput('');
    }
  };
  return (
    <>
      <output>{count}</output>
      <ChatBox
        projectIdeMode
        chatStarted
        isModelSettingsCollapsed
        provider={{ name: 'demo' }}
        providerList={[{ name: 'demo' }]}
        modelList={[]}
        apiKeys={{}}
        uploadedFiles={[]}
        imageDataList={[]}
        textareaRef={field}
        input={input}
        handleInputChange={(e) => {
          revision.current++;
          setInput(e.target.value);
        }}
        handleSendMessage={send}
        TEXTAREA_MIN_HEIGHT={44}
        TEXTAREA_MAX_HEIGHT={140}
      />
      {failed && (
        <Alert alert={{ provider: 'demo', errorType: 'authentication', failedPrompt: failed }} clearAlert={() => {}} />
      )}
      <button onClick={() => receive(false)}>Old receipt</button>
      <button onClick={() => receive(true)}>Current receipt</button>
    </>
  );
}
createRoot(document.querySelector('main')).render(<Fixture />);
`,
    },
    bundle: true,
    tsconfig: 'tsconfig.json',
    write: false,
    jsx: 'automatic',
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'unrelated-tools',
        setup(builder) {
          builder.onResolve(
            {
              filter:
                /\/(AgentPowerControls|APIKeyManager|ComposerAgentMenus|ChatBoxModeDropdown|ComposerMentionsOverlay|ComposerSlashOverlay|SpeechRecognition|FilePreview|MCPTools|ScreenshotStateManager|SendButton.client|SupabaseConnection|WebSearch.client|ColorSchemeDialog|IconButton|ComposerToolsPortal|ExpoQrModal|settings|constants|BaseChat.module.scss|useAgentModeSettings)$/,
            },
            (args) => (args.importer.endsWith('ChatBox.tsx') ? { path: args.path, namespace: 'fixture' } : undefined),
          );
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents:
              'const empty=()=>null; export default empty; export const AgentPowerControls=empty, APIKeyManager=empty,ComposerAgentMenus=empty,ChatBoxModeDropdown=empty,ComposerMentionsOverlay=empty,ComposerSlashOverlay=empty,SpeechRecognitionButton=empty,McpTools=empty,ScreenshotStateManager=empty,SendButton=empty,SupabaseConnection=empty,WebSearch=empty,ColorSchemeDialog=empty,IconButton=empty,ComposerToolsPortal=empty,ExpoQrModal=empty,LOCAL_PROVIDERS=[],PROVIDER_LIST=[],coerceAgentModeSettings=x=>x,readAgentModeSettingsFromStorage=()=>({}),setAgentModeSettings=empty;',
          }));
        },
      },
    ],
  });
  bundle = result.outputFiles[0].text;
});

for (const early of [true, false]) {
  test('paste ' + (early ? 'before' : 'after') + ' current receipt', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (r) =>
      r.request().resourceType() === 'document'
        ? r.fulfill({ contentType: 'text/html', body: '<main></main>' })
        : r.abort(),
    );
    await page.goto('https://demo.invalid/');
    await page.addScriptTag({ content: bundle });

    const field = page.getByRole('textbox', { name: 'Agent prompt' });
    await field.fill(text, { timeout: 3000 });
    await field.press('Enter');

    const press = async (name: string) => page.getByRole('button', { name, exact: true }).click();
    await press('Old receipt');
    await expect(field).toHaveValue(text);
    await press('Copy prompt');
    await expect(page.getByText('Prompt copied.', { exact: true })).toBeVisible();

    if (!early) {
      await press('Current receipt');
      await expect(field).toHaveValue('');
    }

    await field.focus();
    await field.press('ControlOrMeta+v');
    await expect(field).toHaveValue(early ? text + text : text);

    if (early) {
      await press('Current receipt');
    }

    await expect(page.getByText('Your prompt was saved to this project.', { exact: true })).toBeVisible();
    await expect(field).toHaveValue(early ? text + text : text);
    await expect(page.locator('output')).toHaveText('1');
    expect(errors).toEqual([]);
  });
}
