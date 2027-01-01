# Import GitHub sur #1232 — HOLD

Branche `HOLD/import-github-6df4b33`. Qualification réelle non démontrée.

## Périmètre vérifié

- Candidat de départ `94a8af61612984268d6ee68da431531259601d39`. Son rapport concerne #1231. Seul son parent produit `1a290544021e1ab1763436cd47f45e6b44d003bd` est repris.
- Produit testé `66f6cd1e7dad7d48560e361203c37c6291208129`, parent direct `6df4b33fd6401d8c69c2075796896edd19d70133` (#1232), lui-même fils de `5a71e3b75932c6a2473a1a491cdc072688da59ee` (#1231).
- Report sans conflit. Les trois fichiers de la source sont identiques après report. Patch-id stable commun `7fce927a4ec9bfc81d106229bf8938dde902cc70`. Aucun fichier modifié par #1231 ou #1232 ne change.
- La page distingue liste vide et vérification indisponible et conserve le choix public. Le loader propage toujours les redirections de réauthentification et les réponses 401. Aucun changement de l’action, des accès, des quotas ou des protections.

## Résultats sur le produit

Vitest 3.2.6, 170/170 dans 11 suites existantes. ESLint ciblé sur les trois fichiers et git diff --check réussis.

| Périmètre | Suites | Réussites |
| --- | --- | ---: |
| Import | import-github.action, import-github.endpoint, import-routes.i18n | 13 + 3 + 9 |
| #1231 | mfa-setup, idee-relayee, first-idea-layout, projects.new, projects.new.model-i18n | 17 + 10 + 6 + 8 + 6 |
| #1232 | post-validate, topological-apply, workbench.invalid-syntax-proposal | 44 + 11 + 43 |

Deux bancs temporaires complémentaires utilisent uniquement des fixtures fictives. Ils ont été retirés du dépôt après exécution. Leurs premières exécutions ont révélé des erreurs du banc corrigées localement (URL et encodage du formulaire, lecture de la Map en mémoire).

**Formulaire et action, 8/8.** Avec le banc jsdom de import-routes.i18n, en FR et EN, la liste vide affiche l’absence et la vérification indisponible propose de recharger. Ces deux états n’ont pas de sélecteur. Lorsqu’un compte fictif existe, le choix public reste initial. Seule la sélection explicite de Banc entraîne une réservation simulée et la transmission de son identifiant de réservation. Chaque cas vérifie la validité du formulaire, le bouton désactivé et la progression en soumission, les corps POST pour acme/app, main, Banc et la destination /@acme/app renvoyée par l’action. Routeur et API simulés.

**API séparée, 1/1.** Avec les fixtures de services/api/src/tests/api.spec.ts, app.inject, TestApiStore, TestGitProvider et MemoryProjectStorage, inscription fictive en mémoire puis import public de acme/app sur main (201). Lecture des fichiers (200), README.md et package.json, contenu du README vérifié en mémoire. Le fournisseur fictif génère ces fichiers.

Aucun OAuth réel, clone externe, compte réel, modèle, dépense ou production. Aucun test navigateur de bout en bout, de persistance après arrêt, de build, de typecheck global ou de suite complète. Aucune PR, fusion ou mise en production.
