# Qualification locale du panneau Intégrations
Base Git `5a71e3b75932c6a2473a1a491cdc072688da59ee`. Candidat limité aux tests.

## Inventaire du panneau projet
Les 32 cartes de ProjectIntegrationsPanel dans app/components/chat/BaseChat.tsx ouvrent une fiche locale. Trois proposent aussi /settings/connections (GitHub, GitLab et Vercel). Les 29 autres sont Slack, Jira, Notion, Discord, Trello, Asana, Figma, Linear, Zendesk, Datadog, Sentry, PagerDuty, New Relic, Grafana, Jenkins, CircleCI, GitHub Actions, AWS S3, MongoDB, PostgreSQL, Redis, Elasticsearch, Stripe, Twilio, Resend, Intercom, HubSpot, Salesforce et Zapier.

## Vérification
La fixture React du panneau clique sur les 32 boutons en français et en anglais. Elle vérifie les trois liens, l’absence de soumission et la mention de non-connexion sans badge sur les 30 cartes sans enregistrement. Slack et GitHub ont des données historiques fictives. La fiche GitHub distingue la vérification personnelle de l’ancienne configuration.

Les réglages Connexions proposent /settings/github. Le bouton GitHub est monté séparément dans jsdom. Son POST /api/integrations/oauth/github/connect passe par l’action applicative en mémoire. Le service amont est simulé avec le résolveur de configuration et le constructeur d’URL GitHub du dépôt. Le test impose une valeur d’état fictive. Il intercepte window.open.
- Configuration fictive présente — une seule ouverture simulée vers https://github.com/login/oauth/authorize avec identifiant, retour fixture.invalid et état attendus. Bouton désactivé en attente.
- Configuration vide — réponse simulée 503 PROVIDER_NOT_CONFIGURED traduite en OAUTH_PROVIDER_NOT_CONFIGURED. Alerte, bouton à nouveau disponible, aucune fenêtre. Aucun signal de réussite dans les deux scénarios.

Pas de navigation externe, inscription, échange, rappel ou connexion réelle. Les transitions entre écrans sont vérifiées par liens et fixtures séparées. Les autres fournisseurs ne sont pas qualifiés au-delà du panneau. Aucun défaut fonctionnel constaté dans le périmètre simulé. Aucun build global ni test en production.

Commit local fbfce68420f241fbe6a3c0373c205bc6b61dff4d. Vitest ciblé, 8 réussites dans 4 fichiers, 32 tests hors filtre. ESLint et Prettier sur les deux fichiers, TypeScript ciblé, git diff --check et application inverse à blanc du patch réussis. Une exception ESLint limitée à l’import du constructeur API permet de tester le composant avec le code du service hors de l’alias web.
