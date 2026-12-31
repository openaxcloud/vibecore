// Offline geometry regression. Run with tsx scripts/check-composer-button.ts.
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { compile, Logger } from 'sass-embedded';

/*
 * Only Playwright callbacks see these browser objects. Keep their declarations
 * local to this module so Node scripts retain their own globals.
 */
interface MeasuredElement {
  getBoundingClientRect(): {
    x: number;
    y: number;
    width: number;
    height: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
  };
}

interface HTMLButtonElement extends MeasuredElement {
  readonly disabled: boolean;
  readonly ariaLabel: string | null;
  readonly title: string;
  readonly children: Iterable<MeasuredElement>;
  dispatchEvent(event: Event): boolean;
  querySelector(selector: 'span'): {
    offsetWidth: number;
    innerText: string;
    getAttribute(name: string): string | null;
  } | null;
}

declare const window: { draw(show: boolean, streaming: boolean, disabled: boolean): void };
declare const innerWidth: number;
declare const innerHeight: number;
declare class MouseEvent extends Event {
  constructor(type: string, init: { button: number; bubbles: boolean; cancelable: boolean });
}
declare function getComputedStyle(element: HTMLButtonElement): { borderRadius: string };
declare const document: {
  documentElement: { lang: string; dataset: Record<string, string | undefined> };
  activeElement: object | null;
  querySelector(selector: 'main'): { className: string } | null;
  querySelector(selector: 'textarea'): (MeasuredElement & { style: { height: string }; scrollHeight: number }) | null;
  querySelector<T extends HTMLButtonElement>(selector: '#send button'): T | null;
  querySelector(selector: '.bolt-project-chatbox'): { clientWidth: number } | null;
  querySelectorAll(selector: '.bolt-chatbox-toolbar-button'): ArrayLike<MeasuredElement>;
  elementFromPoint(x: number, y: number): { closest(selector: 'button'): HTMLButtonElement | null } | null;
};

const css = compile('app/styles/index.scss', { logger: Logger.silent }).css.replace(/@import[^;]+;/g, '');

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { SendButton } from './app/components/chat/SendButton.client';
      const root = createRoot(document.querySelector('#send'));
      window.draw = (show, isStreaming, disabled) => flushSync(() =>
        root.render(<SendButton variant="toolbar" {...{show, isStreaming, disabled}} />));
    `,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  plugins: [
    {
      name: 'fixture-language',
      setup(builder) {
        builder.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'language', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: 'export const useTranslation = () => ({ i18n: { language: document.documentElement.lang } })',
        }));
      },
    },
  ],
});

/*
 * Only the toolbar button is mounted. Stand-ins for utilities, icons and siblings
 * keep this check independent of the IDE, account, project and network.
 */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });

try {
  const page = await browser.newPage({ offline: true });
  await page.route('**/*', (route) => route.abort());
  await page.setContent(`<!doctype html><style>
 *{box-sizing:border-box}body{margin:0}textarea{width:100%}.bolt-project-chatbox,.bolt-chatbox-input-shell{border:1px solid}#send{display:contents}
 button{display:flex;justify-content:center;align-items:center;border:none;padding:4px}
 .text-lg{font-size:18px}.text-lg>div{width:1em;height:1em}
 </style><main data-mobile-panel="chat"><div class="bolt-project-agent-composer">
 <div class="bolt-project-chatbox"><div class="bolt-chatbox-input-shell">
 <div class="bolt-chatbox-input-frame"><textarea rows="1"></textarea></div>
 <div class="bolt-chatbox-toolbar" data-vc-composer-toolbar>
 <div class="bolt-chatbox-toolbar-primary">Mode</div><div class="bolt-chatbox-toolbar-secondary">
 ${'<button class="bolt-chatbox-toolbar-button"></button>'.repeat(3)}
 <span id="send"></span></div></div></div></div></div></main>`);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  let failures = 0;
  let total = 0;

  for (const [width, height] of [
    [320, 700],
    [390, 844],
    [768, 1024],
    [820, 1024],
    [1280, 860],
    [1440, 860],
  ]) {
    const counts: Record<string, number> = {};

    for (const lang of ['fr', 'en']) {
      for (const keyboard of [0, 240, 380]) {
        await page.setViewportSize({ width, height: height - keyboard });
        await page.evaluate(
          ({ lang, width, keyboard }) => {
            document.documentElement.lang = lang;
            document.documentElement.dataset.vcClavier = keyboard ? 'ouvert' : 'ferme';
            document.querySelector('main')!.className = width < 1200 ? 'bolt-responsive-ide-mobile' : '';
            Reflect.get(window, 'draw')(false, false, false);
          },
          { lang, width, keyboard },
        );
        await page.locator('#send button').waitFor({ state: 'detached', timeout: 2000 });

        const toolbar = page.locator('.bolt-chatbox-toolbar');
        const emptyHeight = await toolbar.evaluate((el) => el.clientHeight);
        const baseline = await page.locator('.bolt-project-chatbox').evaluate((el) => el.clientWidth);

        for (const long of [false, true]) {
          await page.locator('textarea').fill(long ? 'Ligne\n'.repeat(10) : 'Test');

          for (const stop of [false, true]) {
            const label =
              lang === 'fr'
                ? stop
                  ? 'Arrêter la génération'
                  : 'Envoyer le message'
                : stop
                  ? 'Stop generation'
                  : 'Send message';
            const result = await page.evaluate(
              ({ stop, label, baseline }) => {
                const field = document.querySelector('textarea')!;
                field.style.height = 'auto';
                field.style.height = field.scrollHeight + 'px';

                const draw = Reflect.get(window, 'draw');
                draw(true, stop, true);

                const button = document.querySelector<HTMLButtonElement>('#send button')!;
                const disabled = button.disabled;
                draw(true, stop, false);

                const press = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
                button.dispatchEvent(press);

                const r = button.getBoundingClientRect();
                const radius = getComputedStyle(button).borderRadius;
                const text = button.querySelector('span');
                const mobile = innerWidth < 1200;
                const size = mobile ? 44 : 38;

                const check = {
                  shape: radius === '10px',
                  size: r.width === size && r.height === size,
                  state: disabled && !button.disabled && button.ariaLabel === label && button.title === label,
                  focus:
                    document.activeElement === field &&
                    (document.documentElement.dataset.vcClavier !== 'ouvert' || press.defaultPrevented),
                  width: document.querySelector('.bolt-project-chatbox')!.clientWidth === baseline,
                  label:
                    !!text?.offsetWidth === (stop && innerWidth <= 480) &&
                    (!text || (text.innerText === 'Agent' && text.getAttribute('aria-hidden') === 'true')),
                  layout:
                    r.left >=
                      document.querySelectorAll('.bolt-chatbox-toolbar-button')[2].getBoundingClientRect().right &&
                    r.right <= innerWidth &&
                    r.top >= field.getBoundingClientRect().bottom &&
                    r.bottom <= innerHeight,
                  content: [...button.children].every((el) => {
                    const box = el.getBoundingClientRect();
                    return (
                      !box.width ||
                      (Math.abs(box.left + box.width / 2 - r.left - r.width / 2) < 1 &&
                        box.left >= r.left &&
                        box.right <= r.right &&
                        box.top >= r.top &&
                        box.bottom <= r.bottom)
                    );
                  }),
                  vertical: [-1, 1].every(
                    (sign) =>
                      document
                        .elementFromPoint(r.x + r.width / 2, r.y + r.height / 2 + sign * (size / 2 - 1))
                        ?.closest('button') === button,
                  ),
                  hit: [-1, 1].every(
                    (sign) =>
                      document
                        .elementFromPoint(r.x + r.width / 2 + sign * (size / 2 - 1), r.y + r.height / 2)
                        ?.closest('button') === button,
                  ),
                };

                return {
                  width: baseline,
                  size: r.width,
                  radius,
                  errors: Object.keys(check).filter((key) => !check[key as keyof typeof check]),
                };
              },
              { stop, label, baseline },
            );
            if ((await toolbar.evaluate((el) => el.clientHeight)) !== emptyHeight) {
              result.errors.push('toolbar-height');
            }

            total++;

            if (result.errors.length) {
              failures++;
              console.log({ width, lang, keyboard, long, stop, errors: result.errors });
            }

            const key = JSON.stringify(result);
            counts[key] = (counts[key] ?? 0) + 1;
          }
        }
      }
    }
    console.log(width, counts);
  }
  console.log({ failures, total });

  if (failures || total !== 144) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
