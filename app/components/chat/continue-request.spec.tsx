/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { projectAiTranscriptMessages } from './project-ai-transcript-messages';
import { projectAiMessagesToChatMessages } from './projectAiTranscript';
import { displayedUserText, editableUserText, UserMessage } from './UserMessage';
import { firstIdeaDigest } from '~/lib/chat/first-idea-provenance';
import { consignePremierProjet } from '~/lib/common/prompts/premier-projet';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'fr' } }) }));
vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <p>{children}</p> }));
afterEach(cleanup);

// Exercise the IDE's actual builders without mounting the workspace or starting a runtime.
const source = readFileSync(join(__dirname, 'BaseChat.tsx'), 'utf8');
const tree = ts.createSourceFile('BaseChat.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const names = [
  'stripPromptScaffold',
  'shortContent',
  'hasProjectFile',
  'projectFileNames',
  'buildProjectAgentSuggestions',
  'buildProjectAgentPrompt',
];
const code = tree.statements
  .filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ''))
  .map((node) => node.getText(tree))
  .join('\n');
const { buildProjectAgentSuggestions, buildProjectAgentPrompt } = new Function(
  'displayedUserText',
  'isWorkspaceReallyRunning',
  'PROJECT_AGENT_EXECUTION_MODES',
  ts.transpile(code, { target: ts.ScriptTarget.ES2022 }) +
    '\nreturn {buildProjectAgentSuggestions, buildProjectAgentPrompt};',
)(displayedUserText, () => true, [{ id: 'agent', label: 'Agent', description: 'Test' }]);

const t = (key: string, values?: { request?: string }) => (values?.request ? 'Continue: ' + values.request : key);

function compose(message: string) {
  return buildProjectAgentPrompt({
    t,
    message,
    mode: 'agent',
    planFirst: false,
    mentionedFiles: [],
    mentionedSymbols: [],
  }) as string;
}

function row(id: string, content: string, text: string) {
  const offset = content.length - text.length;
  return {
    id,
    role: 'user',
    content,
    firstIdeaProvenance: { messageId: id, offset, contentSha256: firstIdeaDigest(content, offset) },
  };
}

function resume(messages: unknown[]) {
  const suggestions = buildProjectAgentSuggestions({
    t,
    files: {},
    messages,
    backendState: {},
    runtimeState: {},
    workspaceLogs: [],
    chatStarted: true,
  });
  return suggestions.find((item: { id: string }) => item.id === 'continue-last-request')?.prompt;
}

it.each(['project', 'agent'])('keeps instructions out of the bubble and continuation (%s)', (kind) => {
  const text = 'Crée une page avec un compteur.';

  const content =
    kind === 'project'
      ? '[Language: French]\n\n' +
        consignePremierProjet(text, { label: 'Web app', framework: 'React', generationHint: 'Use React.' })
      : compose(text);

  const message = row('a', content, text);
  const view = render(<UserMessage {...message} messageId="a" parts={undefined} canEdit />);
  expect(view.container.querySelector('p')?.textContent).toBe(text);

  const prompt = resume([message, { role: 'assistant', content: 'Stop' }]);
  expect(prompt).toBe('Continue: ' + text);

  const request = compose(prompt);
  expect(request).toContain('- Plan first is disabled');
  expect(request).toContain('- Diff review is enforced');
  expect(request.match(/<vibecore_agent_request>/g)).toHaveLength(1);
  expect(request.endsWith(prompt)).toBe(true);
  expect(message.content).toBe(content);

  const next = row('b', request, prompt);
  view.rerender(<UserMessage {...next} messageId="b" parts={undefined} canEdit />);
  expect(view.container.querySelector('p')?.textContent).toBe(prompt);
});

it('preserves literal tags and multiline edits even without metadata', () => {
  const text =
    '[Language: French]\n<vibecore_agent_request>exemple</vibecore_agent_request>\n[Model: test] ' + 'a'.repeat(130);
  expect(resume([{ role: 'user', content: text }])).toBe('Continue: ' + text);
  expect(resume([row('a', compose(text), text)])).toBe('Continue: ' + text);
});

it('skips hidden template instructions and keeps an edited message when its digest is stale', () => {
  const previous = row('a', compose('Avant'), 'Avant');
  const content = 'Ma modification <vibecore_project_brief>exemple</vibecore_project_brief>';
  expect(
    resume([
      { ...previous, content },
      { role: 'user', annotations: ['hidden'], content: 'Template' },
    ]),
  ).toBe('Continue: ' + content);
});

it('resumes an older server transcript without quoting the IDE header or rewriting stored text', () => {
  const text = 'Corrige la barre de navigation.\nGarde le menu.';
  const content = compose(text);
  const [stored] = projectAiTranscriptMessages([{ id: 'a', role: 'user', content }]);
  const messages = projectAiMessagesToChatMessages([{ id: 'server-a', role: stored.role, content: stored.content }]);
  const view = render(<UserMessage content={messages[0].content} messageId="server-a" parts={undefined} canEdit />);
  expect(view.container.querySelector('p')?.textContent).toBe(text);
  expect(resume(messages)).toBe('Continue: ' + text);
  expect(compose(resume(messages)).match(/<vibecore_agent_request>/g)).toHaveLength(1);
  expect(editableUserText(content, 'server-a')).toBe(content);
  expect(projectAiTranscriptMessages(messages)[0].content).toBe(content);
});

it('preserves partial, quoted, stale and explicitly bound literal headers', () => {
  const literal = compose('Exemple');

  for (const raw of [literal.replace('Diff review', 'Other'), 'Exemple: ' + literal, compose('')]) {
    expect(displayedUserText(raw)).toBe(raw);
  }

  const bound = row('a', compose(literal), literal);
  expect(displayedUserText(bound.content, 'a', bound.firstIdeaProvenance)).toBe(literal);
  expect(displayedUserText(literal, 'a', bound.firstIdeaProvenance)).toBe(literal);
});
