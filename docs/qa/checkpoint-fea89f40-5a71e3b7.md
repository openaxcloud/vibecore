# Points de restauration automatiques — qualification locale partielle

Branche `codex/checkpoint-fea89f40-on-5a71e3b7`. Aucun changement sur main.

## Intégration

- Base exacte `5a71e3b75932c6a2473a1a491cdc072688da59ee`.
- Source unique `fea89f40adc3aa5c9d3fedc2a554ac3054971c40` (HOLD/checkpoint-04e4), ancêtre commun `04e4f68fa9aaed98cff0f4cd1b03d6e84599f1eb`.
- Six commits distincts selon git cherry, repris dans l'ordre une fois chacun avec cherry-pick -x. Aucun conflit. Aucun des neuf fichiers ne chevauche le changement propre à la base. Les deux diffs git binaires (ancêtre → source et base → port `c882e3bec02333807cb8de62316bc09445760d6a`) ont le même SHA-256 `26f724c0336d1de864a02abcab9b40e0b576c7320ab60259ca72009f9be537eb`.
- Révision avec tests `af8881e5aceddc723c6b7727cd1458aa30aafe12`. Seuls deux tests ont changé après le port. Le contrôle statique de fin de tour suit désormais l'abonnement partagé et vérifie aussi le désabonnement.
- Le déclencheur existant de Chat.client reste unique. Workbench attend la fin des tâches et le reçu avant de signaler projet et instantané. BaseChat partage la lecture entre historique et panneau par projet et utilisateur, regroupe les notifications concurrentes et renouvelle la lecture après confirmation. La relecture d'un nouveau fichier distant vise le chemin UTF-8 confirmé sans remplacer une entrée déjà présente. Aucune seconde création ajoutée, aucune modification serveur applicative.

## Preuves locales

Node 24.19.0, Vitest 3.2.6. 260 tests ciblés réussis, 46 hors filtre, sans compter deux fois les relances.

- Présentation et contrats côté application, 150 réussites. panel-retry-recovery (55, composants extraits, réponses contrôlées et HTTP local), panel-single-flight (6), snapshot-editor-refresh.submit (7), snapshot-editor-workspace-route (3), checkpoint-rollback-client (14), checkpoint-snapshots (11), workbench.runtime-listing-save (37), route snapshot-restore.action (17). Historique tardif, regroupement, erreurs, reprise et isolation projet/utilisateur couverts. Aucun constat visuel navigateur.
- Câblage statique fin-de-tour-cablage (5) et contrats éditeur workbench.project-storage-return (84). workbench.invalid-syntax-proposal avec filtre `streams the SaaS|checkpoint` (10 réussites, 29 hors filtre). Tour fictif, demande concurrente dédupliquée et reçus simulés. La méthode de création est invoquée par le test.
- API depuis services/api, checkpoint-restore-proof et checkpoint-routes (9 réussites en mémoire) et project-storage-workspaces (1 restauration locale avec espace secondaire préservé), filtre `keeps .*intact when the primary tree is restored|checkpoint|Checkpoint` (17 hors filtre). Les routes /checkpoints sont distinctes du flux /snapshots.
- Disque, 1 réussite reproductible depuis services/api avec `../../node_modules/.bin/vitest run src/checkpoint-local-history.spec.ts`. Fastify inject, session fictive, TestApiStore en mémoire et LocalProjectStorage en répertoire temporaire. POST /snapshots de type automatic (201), GET (200) avec un seul point associé au message, à la conversation et au tour. Après remplacement de A par B et ajout d'un fichier, nouvelle instance du stockage relisant A dans l'archive. POST de restauration (200), relecture directe de A et absence du fichier ajouté (ENOENT). Second GET (200) avec deux entrées, archive de sécurité relue contenant B et le fichier ajouté. Répertoire temporaire nettoyé.

## Limites

Aucun parcours continu du chat au disque. Type automatic fourni à l'API par le test. Métadonnées, quotas et sessions en mémoire. Aucune preuve de survie de l'historique après redémarrage, de persistance PostgreSQL, de synchronisation avec un pod ou de restauration de base ou mémoire agent. Aucun compte ni contenu réel, appel de modèle, dépense ou changement de droits. Aucun déploiement, fusion ou PR.

ESLint ciblé sur les 11 fichiers et git diff --check réussis. Le précontrôle de node scripts/typecheck.mjs a bloqué avant TypeScript sur qrcode-generator et jsqr absents. Aucune installation ni contournement. Build, suite exhaustive et parcours navigateur non exécutés. Cette preuve ne vaut pas validation de mise en production.
