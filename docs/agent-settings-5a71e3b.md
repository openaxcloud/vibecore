# Réglages Agent — vérification locale sur 5a71e3b

Branche isolée `HOLD/agent-settings-5a71e3b`. La révision applicative évaluée est
`3a166125f8e723e77ddc4b4020c18ac475958582`. Le commit du rapport ne modifie pas l’application.

## Provenance et absence de doublon

- Base exacte et parent du premier report — `5a71e3b75932c6a2473a1a491cdc072688da59ee`.
- Candidat récupéré sur `HOLD/agent-settings-04e4f68` — `04c98da92a64f298949c75602176026687ac6f1f`.
- Ancêtre commun — `04e4f68fa9aaed98cff0f4cd1b03d6e84599f1eb`.
- Libellés FR/EN — `c513445f73512b44f9baa42443b1f99e23911a50` → `8ce9abe8a6025463e42633aba29c81fce7d280a2`.
- Échec et reprise — `04c98da92a64f298949c75602176026687ac6f1f` → `3a166125f8e723e77ddc4b4020c18ac475958582`.

Les sept fichiers du candidat étaient inchangés entre l’ancêtre et la base.
Les deux correctifs étaient absents selon `git cherry`. Après report, `git range-diff`
associe chaque correctif une fois avec le signe égal. Comparaison des sept fichiers
avec le candidat sans différence. Le gestionnaire de sélection appelle une seule fois
la sauvegarde. La reprise réémet uniquement la préférence et ne rediffuse pas la sélection.
Un seul avertissement est affiché, dans la feuille ouverte ou dans le composeur fermé.

## Essais sur données fictives

| Langue | Chromium | Choix et rechargement | Échec et reprise |
| --- | --- | --- | --- |
| FR | 390 × 844 tactile | réussi | réussi |
| FR | 1440 × 900 | réussi | réussi |
| EN | 390 × 844 tactile | réussi | réussi |
| EN | 1440 × 900 | réussi | réussi |

Harnais temporaire Playwright sur le composant ChatBox et ses contrôles réels,
avec outils annexes neutralisés, langue imposée et requêtes interceptées.
Deux parcours par configuration, avec et sans activation d’effort élevé et Turbo.
Le mode interne `max` et les options choisies sont relus après rechargement.
Passage en `lite`, options remises à faux, réponse simulée 503, avertissement
localisé et choix conservés après rechargement sans requête automatique.
La première reprise échoue sur interruption réseau simulée, la suivante reçoit 200.
Après rechargement, Lite reste coché et l’avertissement a disparu.
Quatre PATCH dans le parcours simple, six avec les deux options supplémentaires.
Les trois derniers corps sont identiques et contiennent uniquement `preferences.agentMode`.

Le stockage Chromium est réel dans l’onglet de test. Le choix utilise `localStorage`
et le signalement de l’échec utilise `sessionStorage`. Les réponses HTTP du navigateur
sont simulées. Essai distinct réussi sur les routes locales PATCH et GET
`/user/preferences` via Fastify inject et TestApiStore avec utilisateur fictif.
Les relectures après max puis lite conservent la préférence indépendante eventLogs.
Ce magasin est en mémoire. Aucune preuve de durabilité en base après redémarrage,
de synchronisation entre appareils ou de fonctionnement de l’IDE complet.

## Contrôles

- Vitest ciblé, 39 tests réussis dans ChatBox.toolbar, ChatControls.i18n,
  AgentPowerControls.escape, AgentPowerControls.lite-model et agentPowerEstimate.
  Les cas incluent les réponses tardives et la sélection locale en session invitée.
- Le parcours avancé a aussi été rejoué dans les quatre configurations avec les
  styles compilés index et root, sans imports ni ressources externes.
- ESLint sur les sept fichiers, `git diff --check`, `npm run build` client et SSR
  et `tsc -p tsconfig.web.json --noEmit` réussis. Avertissements de build non bloquants.
- Deux liens locaux dans node_modules ont été rétablis depuis les fichiers présents
  pour qrcode-generator et @vibecore/security. Aucun changement de dépendance versionné.
  Le précontrôle de `node scripts/typecheck.mjs` reste bloqué par jsqr 1.4.0
  absent du cache hors ligne. La vérification TypeScript globale reste donc ouverte.

Aucun compte réel, appel de modèle, changement de droits ou de quota, dépense,
publication en production, fusion ou demande de fusion.
