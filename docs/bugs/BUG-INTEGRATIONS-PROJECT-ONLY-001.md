---
id: BUG-INTEGRATIONS-PROJECT-ONLY-001
section: "Intégrations — contrat fonctionnel"
---

## Bug

**29 fiches proposent une connexion de compte alors qu’elles enregistrent les réglages du projet.** Base `5a71e3b75932c6a2473a1a491cdc072688da59ee`. Dans `ProjectIntegrationsPanel` de `BaseChat.tsx`, ces fiches annoncent aussi des permissions et une révocation sans échange avec le fournisseur. Les trois fiches avec lien vers les connexions du compte (GitHub, GitLab et Vercel) sont hors périmètre.

## Contrat observé dans le panneau

Dans `app/routes/api.projects.$projectId.ide-panel.$panel.ts`, l’intention interne `connect` enregistre l’organisation, même vide, avec `configured=true`, `connected=false` et `status=unverified`. Si un jeton est fourni, le code existant le stocke comme secret de projet. L’intention `disconnect` retire ce secret éventuel et désactive la configuration. Aucune vérification de jeton, autorisation de compte, révocation distante ni exécution fournisseur dans ces branches. La synchronisation renvoie HTTP 503 et `INTEGRATION_SYNC_UNAVAILABLE`. Cette conclusion porte uniquement sur ces fiches, indépendamment des autres connecteurs, outils et webhooks de l’application.

| Famille | Fiches avec configuration de projet uniquement | Opérations absentes de ces fiches |
| --- | --- | --- |
| Communication (4) | Slack, Discord, Twilio, Resend | Envoi de notifications, appels, SMS ou courriels |
| Projet (6) | Jira, Notion, Trello, Asana, Figma, Linear | Import ou synchronisation de tâches, documents et maquettes |
| Assistance et CRM (4) | Zendesk, Intercom, HubSpot, Salesforce | Échange de tickets, messages ou contacts |
| Observabilité (5) | Datadog, Sentry, PagerDuty, New Relic, Grafana | Collecte de métriques, erreurs ou alertes |
| CI/CD (3) | Jenkins, CircleCI, GitHub Actions | Déclenchement ou suivi de pipelines |
| Données (5) | AWS S3, MongoDB, PostgreSQL, Redis, Elasticsearch | Test de connexion, lecture ou écriture distante |
| Paiements (1) | Stripe | Paiement, facturation ou réception d’événements Stripe |
| Automatisation (1) | Zapier | Déclenchement de workflows |

## 📤 Dispatché

Oui, audit des 29 fiches sans lien de connexion.

## 💻 Codé

Candidat local uniquement. « Configurer » ou « Gérer », explication des limites dans les deux langues et retrait des promesses de permissions. Les formulaires, les erreurs, la synchronisation désactivée et les états historiques non vérifiés restent en place.

## ✅ Testé live

Non. Vérifications locales sur données fictives uniquement.

## Preuves locales

- `integration-sync-honesty.spec.tsx` ouvre les 29 fiches en anglais et en français, vérifie les libellés, l’absence de lien et de liste de permissions, les intentions de formulaire et l’absence de soumission à l’ouverture. Slack représente une ancienne configuration.
- `api.projects.$projectId.ide-panel.integrations-sync.spec.ts` utilise une API en boucle locale et refuse tout autre destinataire. Un exemple par famille vérifie l’enregistrement sans jeton, le refus de synchronisation et le retrait. Les scénarios existants couvrent aussi les erreurs de lecture et de suppression.
- Chromium hors ligne sur le HTML des fixtures avec les règles du panneau extraites de `index.scss`, en 320, 820 et 1440 px. Contrôle du débordement des pieds de carte et de l’explication, sans le reste de l’IDE.

Résultats relus sur la copie isolée du candidat : 101 tests réussis dans cinq suites (les deux suites ci-dessus, `base-chat-ast`, `panel-uniformization-lot8`, `index-a-jour`). Aucun débordement mesuré sur les 174 combinaisons (29 fiches × 2 langues × 3 largeurs). Relecture visuelle de Jira à 320 px en français.
