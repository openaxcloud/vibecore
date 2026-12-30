import type { settingsFr } from '~/lib/i18n/catalogs/settings';

const domainKeys = new Map<string, keyof typeof settingsFr>([
  ['AI_AGENTS', 'settings.mcp.domain.aiAgents'],
  ['CODE_EXECUTION', 'settings.mcp.domain.codeExecution'],
  ['DATABASES', 'settings.mcp.domain.databases'],
  ['DEVOPS', 'settings.mcp.domain.devOps'],
  ['DEVELOPER_TOOLS', 'settings.mcp.domain.developerTools'],
  ['COMMUNICATION', 'settings.mcp.domain.communication'],
  ['PRODUCTIVITY', 'settings.mcp.domain.productivity'],
  ['KNOWLEDGE', 'settings.mcp.domain.knowledge'],
  ['WEB_BROWSING', 'settings.mcp.domain.webBrowsing'],
  ['SEARCH', 'settings.mcp.domain.search'],
  ['CLOUD', 'settings.mcp.domain.cloud'],
  ['SECURITY', 'settings.mcp.domain.security'],
  ['FILESYSTEM', 'settings.mcp.domain.filesystem'],
  ['VERSION_CONTROL', 'settings.mcp.domain.versionControl'],
  ['MONITORING', 'settings.mcp.domain.monitoring'],
  ['OTHER', 'settings.mcp.domain.other'],
]);

// Keep the original domain for filtering and search. Only the label is localized.
export function extensionDomainLabel(domain: string, language: string, translate: (key: string) => string): string {
  const key = domainKeys.get(domain);

  return key && language.startsWith('fr') ? translate(key) : domain.replace(/_/g, ' ').toLowerCase();
}
