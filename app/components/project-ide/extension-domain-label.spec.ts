import { describe, expect, it } from 'vitest';
import { extensionDomainLabel } from './extension-domain-label';
import { settingsFr } from '~/lib/i18n/catalogs/settings';

const translate = (key: string) => settingsFr[key as keyof typeof settingsFr];

describe('extensionDomainLabel', () => {
  it.each([
    ['AI_AGENTS', 'Agents d’IA'],
    ['CODE_EXECUTION', 'Exécution de code'],
    ['DATABASES', 'Bases de données'],
    ['DEVOPS', 'DevOps'],
    ['DEVELOPER_TOOLS', 'Outils de développement'],
    ['COMMUNICATION', 'Communication'],
    ['PRODUCTIVITY', 'Productivité'],
    ['KNOWLEDGE', 'Connaissances'],
    ['WEB_BROWSING', 'Navigation web'],
    ['SEARCH', 'Recherche'],
    ['CLOUD', 'Cloud'],
    ['SECURITY', 'Sécurité'],
    ['FILESYSTEM', 'Système de fichiers'],
    ['VERSION_CONTROL', 'Gestion de versions'],
    ['MONITORING', 'Supervision'],
    ['OTHER', 'Autre'],
  ])('localizes only the French label for %s', (domain, label) => {
    expect(extensionDomainLabel(domain, 'fr', translate)).toBe(label);
    expect(extensionDomainLabel(domain, 'fr-CA', translate)).toBe(label);
    expect(extensionDomainLabel(domain, 'en', translate)).toBe(domain.replace(/_/g, ' ').toLowerCase());
  });

  it('retains the existing display fallback for unknown domains', () => {
    expect(extensionDomainLabel('CUSTOM_DOMAIN', 'fr', translate)).toBe('custom domain');
    expect(extensionDomainLabel('', 'fr', translate)).toBe('');
  });
});
