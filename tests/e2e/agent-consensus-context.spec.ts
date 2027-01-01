import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { compile } from 'sass-embedded';

let script: string;
let styles: string;
test.use({ offline: true, serviceWorkers: 'block' });

test.beforeAll(async () => {
  styles = compile('app/styles/index.scss', { logger: { warn: () => undefined } }).css.replace(/@import[^\n]+/g, '');

  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client';
        import {createInstance} from 'i18next';
        import {I18nextProvider} from 'react-i18next';
        import {MemoryRouter} from 'react-router';
        import {AssistantMessage} from './app/components/chat/AssistantMessage';
        const i18n=createInstance();
        await i18n.init({lng:document.documentElement.lang,resources:{}});
        const outcome=document.body.dataset.outcome;
        const status=outcome==='PARTIAL'?'partial':'failed';
        const annotations=[
          {type:'agentOrchestration',mode:'parallel-subagents',roles:[{id:'qa',title:'QA',responsibility:'Tests'}]},
          {type:'agentExecution',runId:'fixture',status,results:[{roleId:'qa',status,summary:'Aster'}],
            consensus:{algorithm:'QUORUM',outcome,agreementScore:outcome==='PARTIAL'?0.25:0,threshold:0.75,rounds:1,
              durationMs:1,conflicts:[],claimVotes:[{type:'verification',claim:'Aster QA',supporters:['qa'],
                dissenters:[],agreementRatio:0.25,decision:'inconclusive'}]}}
        ];
        createRoot(document.querySelector('main')).render(<MemoryRouter><I18nextProvider i18n={i18n}>
          <AssistantMessage content="Aster" messageId="fixture" projectIdeMode chatMode="build"
            annotations={annotations} addToolResult={()=>{}}/>
        </I18nextProvider></MemoryRouter>);
      `,
    },

    // Keep the real context trigger, Radix portal, lanes and verification controls.
    plugins: [
      {
        name: 'isolated-chat',
        setup(builder) {
          builder.onResolve(
            {
              filter:
                /^(\.\/(Markdown|MessagePatchReview|PlanChecklist|ToolInvocations|connector-cards\/\w+)|~\/(lib\/(persistence\/useChatHistory|stores\/(workbench|streaming))|utils\/(logger|constants)))$/,
            },
            ({ path }) => ({ path, namespace: 'fixture' }),
          );
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `
          import {atom} from 'nanostores';
          export const chatId=atom('fixture'), streamingState=atom(false), workbenchStore={}, WORK_DIR='/workspace';
          export const createScopedLogger=()=>({warn(){}});
          export const Markdown=({children})=>children, MessagePatchReview=()=>null, PlanChecklistView=()=>null,
            ToolInvocations=()=>null, ConnectionFailedNote=()=>null, ConnectionRequestCard=()=>null,
            ConnectionResolvedNote=()=>null, ReconnectionRequiredBanner=()=>null, SecretRequestCard=()=>null;
        `,
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
    loader: { '.scss': 'empty' },
    format: 'esm',
    jsx: 'automatic',
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  script = result.outputFiles[0].text;
});

for (const lang of ['fr', 'en']) {
  for (const width of [320, 375, 390, 768, 1440]) {
    test(`Agent context keyboard access ${lang} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
      await page.route('**/*', (route) => route.abort());

      for (const outcome of ['PARTIAL', 'REJECTED']) {
        await page.goto('about:blank');
        await page.setContent(
          `<!doctype html><html lang="${lang}" data-theme="dark"><body data-outcome="${outcome}"><main style="padding:16px;max-width:420px"></main></body></html>`,
        );
        await page.addStyleTag({ content: styles });
        await page.addScriptTag({ type: 'module', content: script });

        const verdict =
          outcome === 'PARTIAL' ? (lang === 'fr' ? 'Partiel' : 'Partial') : lang === 'fr' ? 'Rejeté' : 'Rejected';

        const summary = page.getByTestId('agent-technical-details').locator('summary').first();
        await expect(summary).toContainText(verdict);
        await summary.press('Enter');

        const trigger = page.locator('.bolt-message-context-trigger');
        await page.keyboard.press('Tab');
        await expect(trigger).toBeFocused();
        await page.keyboard.press('Enter');

        const dialog = page.getByTestId('agent-message-context-popover');
        const report = dialog.locator('.agent-consensus');
        await expect(report).toContainText(verdict);

        const score = report.getByText(outcome === 'PARTIAL' ? /25\s*%/ : /\b0\s*%/);
        await expect(score).toBeVisible();

        const toggle = report.locator('button[aria-expanded]').first();
        await expect(toggle).toBeFocused();
        await expect(toggle).toBeInViewport();
        await score.scrollIntoViewIfNeeded();
        await expect(score).toBeInViewport({ ratio: 0.95 });
        await expect(report.getByText(verdict, { exact: true })).toBeInViewport();
        await toggle.scrollIntoViewIfNeeded();
        await expect
          .poll(() =>
            report.evaluate((el) => {
              const box = el.getBoundingClientRect();
              return (
                box.width > 150 && box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
              );
            }),
          )
          .toBe(true);
        await page.keyboard.press('Enter');

        const detail = report.getByRole('listitem').filter({ hasText: 'Aster QA' });
        await expect(detail).toBeVisible();
        await detail.scrollIntoViewIfNeeded();
        await expect(detail).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
      }
    });
  }
}
