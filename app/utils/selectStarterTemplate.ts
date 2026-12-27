import ignore from 'ignore';
import { STARTER_TEMPLATES } from './constants';
import { escapeBoltActionAttribute } from './projectCommands';
import { clientStoresServicesText } from '~/lib/i18n/catalogs/client-stores-services';
import type { ProviderInfo } from '~/types/model';
import type { Template } from '~/types/template';

const starterTemplateSelectionPrompt = (templates: Template[]) => `
You are an experienced developer who helps people choose the best starter template for their projects.
IMPORTANT: Vite is preferred
IMPORTANT: Only choose shadcn templates if the user explicitly asks for shadcn.

Available templates:
<template>
  <name>blank</name>
  <description>Empty starter for simple scripts and trivial tasks that don't require a full template setup</description>
  <tags>basic, script</tags>
</template>
${templates
  .map(
    (template) => `
<template>
  <name>${template.name}</name>
  <description>${template.description}</description>
  ${template.tags ? `<tags>${template.tags.join(', ')}</tags>` : ''}
</template>
`,
  )
  .join('\n')}

Response Format:
<selection>
  <templateName>{selected template name}</templateName>
  <title>{a proper title for the project}</title>
</selection>

Examples:

<example>
User: I need to build a todo app
Response:
<selection>
  <templateName>react-basic-starter</templateName>
  <title>Simple React todo application</title>
</selection>
</example>

<example>
User: Write a script to generate numbers from 1 to 100
Response:
<selection>
  <templateName>blank</templateName>
  <title>script to generate numbers from 1 to 100</title>
</selection>
</example>

Instructions:
1. For trivial tasks and simple scripts, always recommend the blank template
2. For more complex projects, recommend templates from the provided list
3. Follow the exact XML format
4. Consider both technical requirements and tags
5. If no perfect match exists, recommend the closest option
6. Write the project title in the same language as the user's request

Important: Provide only the selection tags in your response, no additional text.
MOST IMPORTANT: YOU DONT HAVE TIME TO THINK JUST START RESPONDING BASED ON HUNCH 
`;

const templates: Template[] = STARTER_TEMPLATES.filter((t) => !t.name.includes('shadcn'));

const parseSelectedTemplate = (llmOutput: string): { template: string; title: string } | null => {
  try {
    // Extract content between <templateName> tags
    const templateNameMatch = llmOutput.match(/<templateName>(.*?)<\/templateName>/);
    const titleMatch = llmOutput.match(/<title>(.*?)<\/title>/);

    if (!templateNameMatch) {
      return null;
    }

    return {
      template: templateNameMatch[1].trim(),
      title: titleMatch?.[1].trim() || clientStoresServicesText('clientRuntime.starter.untitled'),
    };
  } catch (error) {
    console.error('Error parsing template selection:', error);
    return null;
  }
};

export const selectStarterTemplate = async (options: {
  message: string;
  model: string;
  provider: ProviderInfo;
  explicitModelSelected?: boolean;
  signal?: AbortSignal;
}) => {
  // Template selection is an auxiliary LLM call outside the explicit run permit.
  if (options.explicitModelSelected) {
    return { template: 'blank', title: '' };
  }

  const { message, model, provider } = options;

  const requestBody = {
    message,
    model,
    provider,
    system: starterTemplateSelectionPrompt(templates),
  };
  const response = await fetch('/api/llmcall', {
    method: 'POST',
    signal: options.signal,
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    console.log('Template selection request failed, using blank template');

    return {
      template: 'blank',
      title: '',
    };
  }

  const respJson = (await response.json().catch(() => ({ text: '' }))) as { text: string };
  console.log(respJson);

  const { text } = respJson;
  const selectedTemplate = parseSelectedTemplate(text);

  if (selectedTemplate) {
    return selectedTemplate;
  } else {
    console.log('No template selected, using blank template');

    return {
      template: 'blank',
      title: '',
    };
  }
};

const getGitHubRepoContent = async (
  repoName: string,
  signal?: AbortSignal,
): Promise<{ name: string; path: string; content: string }[]> => {
  try {
    // Instead of directly fetching from GitHub, use our own API endpoint as a proxy
    const response = await fetch(`/api/github-template?repo=${encodeURIComponent(repoName)}`, { signal });

    if (!response.ok) {
      throw new Error(
        clientStoresServicesText('clientRuntime.starter.templateFetchFailed', { status: response.status }),
      );
    }

    // Our API will return the files in the format we need
    const files = (await response.json()) as any;

    return files;
  } catch (error) {
    if (!signal?.aborted) {
      console.error('Error fetching release contents:', error);
    }

    throw error;
  }
};

export async function getTemplates(templateName: string, title?: string, signal?: AbortSignal) {
  const template = STARTER_TEMPLATES.find((t) => t.name == templateName);

  if (!template) {
    return null;
  }

  const githubRepo = template.githubRepo;
  const files = await getGitHubRepoContent(githubRepo, signal);

  let filteredFiles = files;

  /*
   * ignoring common unwanted files
   * exclude    .git
   */
  filteredFiles = filteredFiles.filter((x) => x.path.startsWith('.git') == false);

  /*
   * exclude    lock files
   * WE NOW INCLUDE LOCK FILES FOR IMPROVED INSTALL TIMES
   */
  {
    /*
     *const comminLockFiles = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];
     *filteredFiles = filteredFiles.filter((x) => comminLockFiles.includes(x.name) == false);
     */
  }

  // exclude    .bolt
  filteredFiles = filteredFiles.filter((x) => x.path.startsWith('.bolt') == false);

  // check for ignore file in .bolt folder
  const templateIgnoreFile = files.find((x) => x.path.startsWith('.bolt') && x.name == 'ignore');

  const filesToImport = {
    files: filteredFiles,
    ignoreFile: [] as typeof filteredFiles,
  };

  if (templateIgnoreFile) {
    // redacting files specified in ignore file
    const ignorepatterns = templateIgnoreFile.content.split('\n').map((x) => x.trim());
    const ig = ignore().add(ignorepatterns);

    // filteredFiles = filteredFiles.filter(x => !ig.ignores(x.path))
    const ignoredFiles = filteredFiles.filter((x) => ig.ignores(x.path));

    filesToImport.files = filteredFiles;
    filesToImport.ignoreFile = ignoredFiles;
  }

  const assistantMessage = `
${clientStoresServicesText('clientRuntime.starter.initializing', { template: template.name })}
<boltArtifact id="imported-files" title="${escapeBoltActionAttribute(
    title || clientStoresServicesText('clientRuntime.starter.initialFilesTitle'),
  )}" type="bundled">
${filesToImport.files
  .map(
    (file) =>
      `<boltAction type="file" filePath="${escapeBoltActionAttribute(file.path)}">
${file.content}
</boltAction>`,
  )
  .join('\n')}
</boltArtifact>
`;

  let userMessage = ``;

  const templatePromptFile = files.filter((x) => x.path.startsWith('.bolt')).find((x) => x.name == 'prompt');

  if (templatePromptFile) {
    userMessage = `
${clientStoresServicesText('clientRuntime.starter.templateInstructions', {
  instructions: templatePromptFile.content,
})}
`;
  }

  if (filesToImport.ignoreFile.length > 0) {
    userMessage =
      userMessage +
      `
${clientStoresServicesText('clientRuntime.starter.protectedFilesRules', {
  files: filesToImport.ignoreFile.map((file) => `- ${file.path}`).join('\n'),
})}
`;
  }

  userMessage += `
${clientStoresServicesText('clientRuntime.starter.continueInstructions')}
`;

  return {
    assistantMessage,
    userMessage,
  };
}
