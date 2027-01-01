import { resolveMarketingLanguage } from './marketing';

export const marketingLandingTemplatesEn = {
  'marketingLandingTemplates.title': 'Start with templates',
  'marketingLandingTemplates.subtitle': 'Choose a starting point for your project.',
  'marketingLandingTemplates.loading': 'Loading templates…',
  'marketingLandingTemplates.viewAll': 'View all templates',
  'marketingLandingTemplates.open': 'Open template',
  'marketingLandingTemplates.openNamed': 'Open the {name} template',
  'marketingLandingTemplates.fallback.saas.name': 'SaaS starter kit',
  'marketingLandingTemplates.fallback.saas.description':
    'Complete SaaS application with authentication, billing, and a dashboard',
  'marketingLandingTemplates.fallback.saas.category': 'Business',
  'marketingLandingTemplates.fallback.ecommerce.name': 'E-commerce',
  'marketingLandingTemplates.fallback.ecommerce.description':
    'Complete online store with a cart, checkout, and inventory management',
  'marketingLandingTemplates.fallback.ecommerce.category': 'Commerce',
  'marketingLandingTemplates.fallback.analytics.name': 'Analytics dashboard',
  'marketingLandingTemplates.fallback.analytics.description': 'Real-time charts and data visualization',
  'marketingLandingTemplates.fallback.analytics.category': 'Analytics',
  'marketingLandingTemplates.fallback.chat.name': 'Chat application',
  'marketingLandingTemplates.fallback.chat.description': 'Real-time messaging with WebSocket',
  'marketingLandingTemplates.fallback.chat.category': 'Communication',
  'marketingLandingTemplates.fallback.documentation.name': 'Documentation',
  'marketingLandingTemplates.fallback.documentation.description':
    'Polished documentation with search and version management',
  'marketingLandingTemplates.fallback.documentation.category': 'Content',
  'marketingLandingTemplates.fallback.admin.name': 'Admin panel',
  'marketingLandingTemplates.fallback.admin.description': 'Complete administration dashboard with CRUD operations',
  'marketingLandingTemplates.fallback.admin.category': 'Business',
} as const;

export type MarketingLandingTemplatesKey = keyof typeof marketingLandingTemplatesEn;
export type MarketingLandingTemplatesCopy = Readonly<Record<MarketingLandingTemplatesKey, string>>;

export const marketingLandingTemplatesFr: MarketingLandingTemplatesCopy = {
  'marketingLandingTemplates.title': 'Commencez avec un modèle',
  'marketingLandingTemplates.subtitle': 'Choisissez un point de départ pour votre projet.',
  'marketingLandingTemplates.loading': 'Chargement des modèles…',
  'marketingLandingTemplates.viewAll': 'Voir tous les modèles',
  'marketingLandingTemplates.open': 'Ouvrir le modèle',
  'marketingLandingTemplates.openNamed': 'Ouvrir le modèle {name}',
  'marketingLandingTemplates.fallback.saas.name': 'Kit de démarrage SaaS',
  'marketingLandingTemplates.fallback.saas.description':
    'Application SaaS complète avec authentification, facturation et tableau de bord',
  'marketingLandingTemplates.fallback.saas.category': 'Entreprise',
  'marketingLandingTemplates.fallback.ecommerce.name': 'E-commerce',
  'marketingLandingTemplates.fallback.ecommerce.description':
    'Boutique en ligne complète avec panier, paiement et gestion des stocks',
  'marketingLandingTemplates.fallback.ecommerce.category': 'Commerce',
  'marketingLandingTemplates.fallback.analytics.name': 'Tableau de bord analytique',
  'marketingLandingTemplates.fallback.analytics.description': 'Graphiques en temps réel et visualisation des données',
  'marketingLandingTemplates.fallback.analytics.category': 'Analytique',
  'marketingLandingTemplates.fallback.chat.name': 'Application de messagerie',
  'marketingLandingTemplates.fallback.chat.description': 'Messagerie en temps réel avec WebSocket',
  'marketingLandingTemplates.fallback.chat.category': 'Communication',
  'marketingLandingTemplates.fallback.documentation.name': 'Documentation',
  'marketingLandingTemplates.fallback.documentation.description':
    'Documentation soignée avec recherche et gestion des versions',
  'marketingLandingTemplates.fallback.documentation.category': 'Contenu',
  'marketingLandingTemplates.fallback.admin.name': 'Panneau d’administration',
  'marketingLandingTemplates.fallback.admin.description':
    'Tableau de bord d’administration complet avec opérations CRUD',
  'marketingLandingTemplates.fallback.admin.category': 'Entreprise',
};

export const marketingLandingVideoEn = {
  'marketingLandingVideo.title': 'Inside the editor',
  'marketingLandingVideo.mediaLabel':
    'Sample E-Code project with the assistant on the left, editor in the centre and files on the right.',
  'marketingLandingVideo.caption': 'Example workspace. The interface and cost estimate shown are illustrative.',
} as const;

export type MarketingLandingVideoKey = keyof typeof marketingLandingVideoEn;
export type MarketingLandingVideoCopy = Readonly<Record<MarketingLandingVideoKey, string>>;

export const marketingLandingVideoFr: MarketingLandingVideoCopy = {
  'marketingLandingVideo.title': 'Aperçu de l’éditeur',
  'marketingLandingVideo.mediaLabel':
    'Projet de démonstration E-Code avec l’assistant à gauche, l’éditeur au centre et les fichiers à droite.',
  'marketingLandingVideo.caption':
    'Exemple de projet. L’interface et l’estimation du coût sont présentées à titre indicatif.',
};

type MarketingLandingInterpolationValue = string | number | bigint;

function interpolateMarketingLandingCopy(
  template: string,
  values: Readonly<Record<string, MarketingLandingInterpolationValue>>,
): string {
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/gu, (token, key: string) => {
    const value = values[key];

    return value === undefined ? token : String(value);
  });
}

export function getMarketingLandingTemplatesCopy(language?: string | null): MarketingLandingTemplatesCopy {
  return resolveMarketingLanguage(language) === 'fr' ? marketingLandingTemplatesFr : marketingLandingTemplatesEn;
}

export function formatMarketingLandingTemplateLinkLabel(name: string | undefined, language?: string | null): string {
  const copy = getMarketingLandingTemplatesCopy(language);
  const normalizedName = name?.trim();

  if (!normalizedName) {
    return copy['marketingLandingTemplates.open'];
  }

  return interpolateMarketingLandingCopy(copy['marketingLandingTemplates.openNamed'], { name: normalizedName });
}

export function getMarketingLandingVideoCopy(language?: string | null): MarketingLandingVideoCopy {
  return resolveMarketingLanguage(language) === 'fr' ? marketingLandingVideoFr : marketingLandingVideoEn;
}
