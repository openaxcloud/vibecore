import { resolveMarketingLanguage } from './marketing';

export const PRIMARY_IDEA_COUNT = 9;
export type LandingExampleId =
  | 'workshop'
  | 'sites'
  | 'solar'
  | 'website'
  | 'insights'
  | 'portfolio'
  | 'shop'
  | 'tracker'
  | 'team'
  | 'ecommerce'
  | 'chat'
  | 'chatbot'
  | 'dashboard'
  | 'saas'
  | 'project';
export type LandingAssuranceId = 'payment' | 'deploy' | 'scale';
export type ForumCategoryId = 'announcements' | 'support' | 'showcase' | 'features';
export type ForumGuidelineId = 'kindness' | 'topic' | 'search' | 'share';
export type ForumStatId = 'members' | 'posts' | 'solutions';

type CountCopy = Readonly<{ one: string; other: string }>;

interface MarketingExactLandingForumCopy {
  exactLanding: {
    seo: { title: string; description: string; imageAlt: string };
    toast: {
      continueTitle: string;
      continueDescription: string;
      setupTitle: string;
      setupDesignDescription: string;
      setupFullDescription: string;
      storageWarningTitle: string;
      storageWarningDescription: string;
      relayFailed: string;
      tooLongTitle: string;
      tooLongDescription: string;
    };
    hero: {
      badge: string;
      titleLineOne: string;
      titleLineTwo: string;
      titleLineThree: string;
      description: string;
      placeholder: string;
      buildNow: string;
      building: string;
      watchDemo: string;
      viewPricing: string;
      examplesTitle: string;
      moreIdeas: string;
      restoreIdea: string;
      examples: readonly { id: LandingExampleId; label: string; prompt: string }[];
      assurances: readonly { id: LandingAssuranceId; text: string }[];
    };
  };
  exactForum: {
    seo: { title: string; description: string; imageAlt: string };
    hero: { title: string; description: string; growingMembers: CountCopy };
    stats: { items: readonly { id: ForumStatId; label: string }[] };
    categories: {
      title: string;
      topics: CountCopy;
      posts: CountCopy;
      items: readonly { id: ForumCategoryId; title: string; description: string }[];
    };
    guidelines: {
      title: string;
      description: string;
      items: readonly { id: ForumGuidelineId; title: string; description: string }[];
    };
    cta: { title: string; description: string; button: string };
  };
}

export type ForumCountCopy = CountCopy;

export const marketingExactLandingForumEn = {
  exactLanding: {
    seo: {
      title: 'E-Code — Build, ship and scale apps with AI',
      description:
        'Create production-ready full-stack applications with AI agents, collaborate in real time and deploy with E-Code.',
      imageAlt: 'E-Code AI development platform',
    },
    toast: {
      continueTitle: 'Continue refining',
      continueDescription: 'Take your time to refine your app description.',
      setupTitle: 'Setting up your project…',
      setupDesignDescription: 'Opening the builder to create your design prototype.',
      setupFullDescription: 'Opening the builder to generate your full application.',
      storageWarningTitle: 'Project handoff is unavailable',
      storageWarningDescription:
        'The builder will still open, but your browser requires you to enter the app description again.',
      relayFailed: 'We couldn’t confirm the transfer. Your idea is still here. Please try again.',
      tooLongTitle: 'Your description is too long',
      tooLongDescription:
        'It has {characters} characters; the limit is {maximum}. Shorten it so nothing gets cut off, then try again.',
    },
    hero: {
      badge: 'From idea to preview',
      titleLineOne: 'Build and deploy',
      titleLineTwo: 'production apps',
      titleLineThree: 'at your pace',
      description: 'Describe your idea, try it in Preview and refine it with the agent.',
      placeholder: 'Describe your app idea in any language…',
      buildNow: 'Build now',
      building: 'Opening the builder…',
      watchDemo: 'Watch demo ({duration})',
      viewPricing: 'View pricing',
      examplesTitle: 'Pick an idea to customize',
      moreIdeas: 'More examples',
      restoreIdea: 'Restore my text',
      examples: [
        {
          id: 'workshop',
          label: 'Workshop signup',
          prompt:
            'Create a workshop signup page with three sample sessions, available seats and a booking summary. Update capacity, prevent overbooking and keep bookings locally. No payments or email.',
        },
        {
          id: 'sites',
          label: 'Job site dashboard',
          prompt:
            'Build a dashboard for six fictional job sites. Filter by status, edit progress and the next visit date, and update the totals. Store changes locally so they survive reload.',
        },
        {
          id: 'solar',
          label: 'Solar estimator',
          prompt:
            'Build an illustrative solar calculator with sliders for panel area, sunlight and electricity price. Show the annual estimate, units, formula and assumptions. No customer data or external services.',
        },
        {
          id: 'website',
          label: 'Café website',
          prompt:
            'Make a neighborhood café website with a filterable menu, opening hours and directions. Use sample items and a warm, mobile-friendly design.',
        },
        {
          id: 'insights',
          label: 'Sales dashboard',
          prompt:
            'Build a sales dashboard for a small shop with weekly sales and product filters. Use sample orders and update both the chart and total on every filter change.',
        },
        {
          id: 'portfolio',
          label: 'Photo portfolio',
          prompt:
            'Build my photography portfolio with a themed gallery, keyboard-friendly full-screen viewing and a contact email link I can customize.',
        },
        {
          id: 'shop',
          label: 'Home decor shop',
          prompt:
            'Create a pottery store with a catalog, price filters and an editable cart. Keep quantities after reload and stop before any real payment.',
        },
        {
          id: 'tracker',
          label: 'Visit tracker',
          prompt:
            'Build a mobile visit tracker with three sample sites, Alder, Flint and Maple. Add a To visit filter and a Visited button that updates the count and keeps visits after reload.',
        },
        {
          id: 'team',
          label: 'Team planner',
          prompt:
            'Create an internal task planner for a sample team. Let me create, edit, assign and archive tasks and keep all changes after reload.',
        },
        {
          id: 'ecommerce',
          label: 'Market stalls',
          prompt:
            'Build a market of fictitious vendors with a searchable catalog and an order summary. Keep the cart locally. Do not connect Stripe or take payments.',
        },
        {
          id: 'chat',
          label: 'Team notebook',
          prompt:
            'Build a local team notebook with topics, sample notes, search and pinned messages. Store edits in this browser, without Slack or WebSocket integration.',
        },
        {
          id: 'chatbot',
          label: 'Help center',
          prompt:
            'Build a searchable local help center with ten sample questions and editable answers. Show only matching answers. No AI service, OpenAI GPT-5 or RAG required.',
        },
        {
          id: 'dashboard',
          label: 'Analytics dashboard',
          prompt:
            'Build an analytics dashboard for a sample Fortune 500 company. Use six months of fictional sales, a chart and KPI totals that change with the selected period.',
        },
        {
          id: 'saas',
          label: 'SaaS plans',
          prompt:
            'Create a comparison of three fictional SaaS plans with a seat slider, monthly and annual totals and a printable estimate. No signup or payment.',
        },
        {
          id: 'project',
          label: 'Project board',
          prompt:
            'Create a local Kanban board for a sample team. Add, assign and move tasks by keyboard or drag and drop. Save changes locally without connecting to Jira.',
        },
      ],
      assurances: [
        { id: 'payment', text: 'No credit card required' },
        { id: 'deploy', text: 'Preview before publishing' },
        { id: 'scale', text: 'Publish when you choose' },
      ],
    },
  },
  exactForum: {
    seo: {
      title: 'Community Forum — E-Code',
      description: 'Get help, share projects and help shape E-Code in the community forum.',
      imageAlt: 'The E-Code community forum',
    },
    hero: {
      title: 'Join the E-Code community',
      description:
        'Get help, share what you build and shape the future of E-Code with thousands of developers around the world.',
      growingMembers: {
        one: '{count} member and growing',
        other: '{count} members and growing',
      },
    },
    stats: {
      items: [
        { id: 'members', label: 'Members' },
        { id: 'posts', label: 'Posts' },
        { id: 'solutions', label: 'Solutions' },
      ],
    },
    categories: {
      title: 'Browse categories',
      topics: { one: '{count} topic', other: '{count} topics' },
      posts: { one: '{count} post', other: '{count} posts' },
      items: [
        {
          id: 'announcements',
          title: 'Announcements',
          description: 'Product updates, release notes and news straight from the E-Code team.',
        },
        {
          id: 'support',
          title: 'Help and support',
          description: 'Stuck on a build? Ask a question and get answers from the community.',
        },
        {
          id: 'showcase',
          title: 'Showcase',
          description: 'Share the apps you built with E-Code and get feedback from your peers.',
        },
        {
          id: 'features',
          title: 'Feature requests',
          description: 'Tell us what to build next and vote on ideas from the community.',
        },
      ],
    },
    guidelines: {
      title: 'Community guidelines',
      description:
        'The forum works best when everyone helps keep it welcoming. A few simple rules keep conversations useful for every builder.',
      items: [
        {
          id: 'kindness',
          title: 'Be kind and respectful',
          description: 'Treat everyone with respect. No harassment, hate speech or personal attacks.',
        },
        {
          id: 'topic',
          title: 'Stay on topic',
          description: 'Post in the right category and keep threads focused so others can find answers.',
        },
        {
          id: 'search',
          title: 'Search before posting',
          description: 'Your question may already be answered. A quick search keeps the forum tidy.',
        },
        {
          id: 'share',
          title: 'Share what you learn',
          description: 'Mark helpful replies as solutions and pay it forward to the next builder.',
        },
      ],
    },
    cta: {
      title: 'Ready to jump in?',
      description:
        'Create an account, introduce yourself and start your first thread. The community is ready to help you ship.',
      button: 'Join the forum',
    },
  },
} as const satisfies MarketingExactLandingForumCopy;

export const marketingExactLandingForumFr = {
  exactLanding: {
    seo: {
      title: 'E-Code — Créez, déployez et faites évoluer vos applications avec l’IA',
      description:
        'Créez des applications complètes prêtes pour la production avec des agents IA, collaborez en temps réel et déployez-les avec E-Code.',
      imageAlt: 'Plateforme de développement E-Code propulsée par l’IA',
    },
    toast: {
      continueTitle: 'Continuez à préciser votre idée',
      continueDescription: 'Prenez le temps d’affiner la description de votre application.',
      setupTitle: 'Préparation de votre projet…',
      setupDesignDescription: 'Ouverture de l’outil pour créer votre prototype de design.',
      setupFullDescription: 'Ouverture de l’outil pour générer votre application complète.',
      storageWarningTitle: 'Le transfert du projet est indisponible',
      storageWarningDescription:
        'L’outil de création va tout de même s’ouvrir, mais votre navigateur vous demandera de saisir à nouveau la description de l’application.',
      relayFailed: 'Transfert non confirmé. Votre idée est toujours ici. Réessayez.',
      tooLongTitle: 'Votre description est trop longue',
      tooLongDescription:
        'Elle fait {characters} caractères, pour une limite de {maximum}. Raccourcissez-la pour que rien ne soit coupé, puis réessayez.',
    },
    hero: {
      badge: 'De l’idée à l’aperçu',
      titleLineOne: 'Créez et déployez',
      titleLineTwo: 'des applications de production',
      titleLineThree: 'à votre rythme',
      description: 'Décrivez votre idée, testez l’aperçu et affinez le résultat avec l’agent.',
      placeholder: 'Décrivez votre idée d’application…',
      buildNow: 'Créer maintenant',
      building: 'Ouverture de l’outil de création…',
      watchDemo: 'Voir la démo ({duration})',
      viewPricing: 'Voir les tarifs',
      examplesTitle: 'Choisissez une idée à personnaliser',
      moreIdeas: 'Plus d’exemples',
      restoreIdea: 'Retrouver mon texte',
      examples: [
        {
          id: 'workshop',
          label: 'Atelier',
          prompt:
            'Crée une page d’inscription à un atelier avec trois créneaux fictifs, les places restantes et un récapitulatif. Empêche de dépasser la capacité et conserve les réservations localement. Aucun paiement ni envoi de mail.',
        },
        {
          id: 'sites',
          label: 'Chantiers',
          prompt:
            'Crée un tableau de bord pour six chantiers fictifs. Filtre les chantiers par état, permets de modifier l’avancement et la prochaine visite, puis recalcule les totaux. Conserve les changements localement après rechargement.',
        },
        {
          id: 'solar',
          label: 'Solaire',
          prompt:
            'Crée un simulateur solaire indicatif avec des curseurs pour la surface, l’ensoleillement et le tarif électrique. Affiche la production annuelle estimée, les unités, la formule et les hypothèses. Aucune donnée client ni service externe.',
        },
        {
          id: 'website',
          label: 'Site de café',
          prompt:
            'Crée le site d’un café de quartier avec menu filtrable, horaires et itinéraire. Utilise des produits fictifs et un design chaleureux adapté au téléphone.',
        },
        {
          id: 'insights',
          label: 'Suivi des ventes',
          prompt:
            'Crée un tableau de bord pour une petite boutique. Affiche les ventes par semaine et par produit avec des données fictives. Chaque filtre doit actualiser le graphique et le total.',
        },
        {
          id: 'portfolio',
          label: 'Portfolio photo',
          prompt:
            'Crée mon portfolio de photographe avec une galerie par thème, une vue plein écran au clavier et un lien de contact par e-mail à personnaliser.',
        },
        {
          id: 'shop',
          label: 'Boutique déco',
          prompt:
            'Crée une boutique de céramiques avec catalogue, filtre de prix et panier modifiable qui conserve les quantités après rechargement. Arrête le parcours avant tout paiement réel.',
        },
        {
          id: 'tracker',
          label: 'Carnet de visites',
          prompt:
            'Crée une application mobile de suivi des visites avec trois sites fictifs, Aulne, Silex et Érable. Ajoute un filtre « À visiter » et un bouton « Visité » qui actualise le compteur et conserve les visites après rechargement.',
        },
        {
          id: 'team',
          label: 'Outil d’équipe',
          prompt:
            'Crée un outil interne pour répartir les tâches d’une équipe fictive. Permets de créer, modifier, attribuer et archiver une tâche, puis de retrouver les changements après rechargement.',
        },
        {
          id: 'ecommerce',
          label: 'Marché local',
          prompt:
            'Crée un marché de vendeurs fictifs avec catalogue, recherche et récapitulatif de commande. Conserve le panier localement. Ne connecte pas Stripe et ne prélève aucun paiement.',
        },
        {
          id: 'chat',
          label: 'Carnet d’équipe',
          prompt:
            'Crée un carnet d’équipe local avec thèmes, notes fictives, recherche et épingles. Conserve les modifications dans ce navigateur, sans connexion à Slack ni WebSocket.',
        },
        {
          id: 'chatbot',
          label: 'Centre d’aide',
          prompt:
            'Crée un centre d’aide local avec dix questions fictives et des réponses modifiables. Affiche uniquement les résultats correspondants, sans appel à une IA, à OpenAI GPT-5 ni à un service RAG.',
        },
        {
          id: 'dashboard',
          label: 'Tableau de bord analytique',
          prompt:
            'Crée un tableau de bord analytique pour une entreprise fictive du Fortune 500, avec six mois de ventes inventées, un graphique et des totaux KPI qui suivent la période choisie.',
        },
        {
          id: 'saas',
          label: 'Offres SaaS',
          prompt:
            'Crée un comparateur de trois offres SaaS fictives avec curseur du nombre de places, totaux mensuels et annuels et devis imprimable. Aucune inscription ni aucun paiement.',
        },
        {
          id: 'project',
          label: 'Gestion de projet',
          prompt:
            'Crée un tableau Kanban local avec ajout et attribution de tâches, déplacement au clavier ou par glisser-déposer et sauvegarde locale sans connexion à Jira.',
        },
      ],
      assurances: [
        { id: 'payment', text: 'Aucune carte bancaire requise' },
        { id: 'deploy', text: 'Aperçu avant publication' },
        { id: 'scale', text: 'Vous choisissez quand publier' },
      ],
    },
  },
  exactForum: {
    seo: {
      title: 'Forum de la communauté — E-Code',
      description: 'Obtenez de l’aide, partagez vos projets et contribuez à l’évolution d’E-Code sur le forum.',
      imageAlt: 'Forum de la communauté E-Code',
    },
    hero: {
      title: 'Rejoignez la communauté E-Code',
      description:
        'Obtenez de l’aide, partagez vos créations et contribuez à l’avenir d’E-Code avec des milliers de développeurs du monde entier.',
      growingMembers: {
        one: '{count} membre et une communauté qui grandit',
        other: '{count} membres et une communauté qui grandit',
      },
    },
    stats: {
      items: [
        { id: 'members', label: 'Membres' },
        { id: 'posts', label: 'Publications' },
        { id: 'solutions', label: 'Solutions' },
      ],
    },
    categories: {
      title: 'Parcourir les catégories',
      topics: { one: '{count} sujet', other: '{count} sujets' },
      posts: { one: '{count} publication', other: '{count} publications' },
      items: [
        {
          id: 'announcements',
          title: 'Annonces',
          description: 'Actualités du produit, notes de version et nouvelles publiées par l’équipe E-Code.',
        },
        {
          id: 'support',
          title: 'Aide et assistance',
          description: 'Une difficulté pendant la création ? Posez votre question et obtenez l’aide de la communauté.',
        },
        {
          id: 'showcase',
          title: 'Réalisations',
          description: 'Partagez les applications créées avec E-Code et recueillez l’avis de vos pairs.',
        },
        {
          id: 'features',
          title: 'Suggestions de fonctionnalités',
          description: 'Dites-nous quoi créer ensuite et votez pour les idées proposées par la communauté.',
        },
      ],
    },
    guidelines: {
      title: 'Règles de la communauté',
      description:
        'Le forum est plus utile lorsque chacun contribue à son accueil. Quelques règles simples permettent de garder des échanges constructifs pour tous.',
      items: [
        {
          id: 'kindness',
          title: 'Faites preuve de bienveillance et de respect',
          description:
            'Respectez chaque personne. Le harcèlement, les propos haineux et les attaques personnelles sont interdits.',
        },
        {
          id: 'topic',
          title: 'Restez dans le sujet',
          description:
            'Publiez dans la bonne catégorie et gardez les discussions ciblées pour faciliter la recherche de réponses.',
        },
        {
          id: 'search',
          title: 'Recherchez avant de publier',
          description:
            'Votre question a peut-être déjà une réponse. Une recherche rapide aide à garder le forum clair.',
        },
        {
          id: 'share',
          title: 'Partagez ce que vous apprenez',
          description:
            'Marquez les réponses utiles comme solutions et transmettez à votre tour ce que vous avez appris.',
        },
      ],
    },
    cta: {
      title: 'Vous souhaitez participer ?',
      description:
        'Créez un compte, présentez-vous et lancez votre première discussion. La communauté est prête à vous aider à publier votre projet.',
      button: 'Rejoindre le forum',
    },
  },
} as const satisfies MarketingExactLandingForumCopy;

export function getMarketingExactLandingForumCopy(language?: string | null): MarketingExactLandingForumCopy {
  return resolveMarketingLanguage(language) === 'fr' ? marketingExactLandingForumFr : marketingExactLandingForumEn;
}

function intlLocale(language?: string | null): string {
  return resolveMarketingLanguage(language) === 'fr' ? 'fr-FR' : 'en-US';
}

function interpolate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '');
}

export function formatLandingDemoLabel(template: string, minutes: number, language?: string | null): string {
  const duration = new Intl.NumberFormat(intlLocale(language), {
    style: 'unit',
    unit: 'minute',
    unitDisplay: 'short',
  }).format(minutes);

  return interpolate(template, { duration });
}

export function formatForumCount(
  count: number,
  forms: ForumCountCopy,
  language?: string | null,
  notation: 'standard' | 'compact' = 'compact',
): string {
  const locale = intlLocale(language);
  const pluralCategory = new Intl.PluralRules(locale).select(count);
  const template = pluralCategory === 'one' ? forms.one : forms.other;

  const formattedCount = new Intl.NumberFormat(locale, {
    notation,
    maximumFractionDigits: notation === 'compact' ? 1 : 0,
  }).format(count);

  return interpolate(template, { count: formattedCount });
}

export function formatForumStat(
  count: number,
  language?: string | null,
  notation: 'standard' | 'compact' = 'compact',
): string {
  return `${new Intl.NumberFormat(intlLocale(language), {
    notation,
    maximumFractionDigits: notation === 'compact' ? 1 : 0,
  }).format(count)}+`;
}
