# Panneau Collaborateurs — vérification locale

## Provenance

- Base exacte `5a71e3b75932c6a2473a1a491cdc072688da59ee`
- Source `2b10e642ebfe430438c566c61d8efe2601eb772d` sur `04e4f68fa9aaed98cff0f4cd1b03d6e84599f1eb`
- Report unique par `git cherry-pick -x` sans conflit, commit `2fec5a5e06b6eee880ee4a44f68e281a19491ec9`

Les 12 chemins touchés ont le même contenu initial sur les deux parents. Les deux sorties de `git diff --binary <parent> <commit>` ont le même SHA-256, `0ca00cb8044a9cb8a6819f2f8d95af6ea14c8fb15a3c9a69d7347229fc75f7b0`. Aucun écart signalé par `git diff --check`.

## Relecture du comportement

Le report inclut le client partagé et l’indicateur de présence de l’en-tête de l’IDE. Le badge en direct attend la liste initiale du projet. Une liste vide reçue en direct prime sur une ancienne liste HTTP. En cas de coupure, les données antérieures sont signalées comme telles. L’activité regroupe les doublons par identifiant, conserve les événements distincts et affiche un libellé localisé au lieu des identifiants internes. Le panneau place les messages de retour dans une zone séparée du formulaire. Aucun changement du serveur applicatif ou du modèle de permissions.

## Contrats

- 135 tests réussis avec `vitest --run app/components/chat/panel-retry-recovery.spec.tsx app/components/chat/qa-i18n-counts.spec.ts app/lib/collaboration/projectCollaborationClient.spec.ts`.
- 4 tests réussis avec `vitest --run app/lib/collaboration/useProjectCollaboration.spec.tsx`.
- 7 tests réussis avec `node --test tests/guards/e2e-spec-discovery-contracts.mjs`, dont le rejet de rapports qui omettent la suite Collaborateurs.

## Interface

Commande avec les exécutables locaux du projet dans PATH

```sh
CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium playwright test -c playwright.collaboration-local.config.ts --output=/tmp/collab-proof
```

Le serveur de lecture en mémoire est limité à 127.0.0.1 et refuse les écritures. Le navigateur intercepte les soumissions du formulaire et les événements WebSocket. Les utilisateurs et les réponses sont fictifs. Aucune invitation envoyée, aucun compte ou droit réel consulté ou modifié. La livraison, la persistance, la collaboration entre comptes et la synchronisation réseau réelles restent non testées. La vérification ne couvre ni le build complet ni la validation de mise en production.

Le premier lancement a été interrompu lors du rendu serveur faute de `qrcode-generator`. L’installation standard avec pnpm 9.14.4 et `--frozen-lockfile` a rétabli la dépendance déclarée sans modifier le verrou. Deux compilations facultatives des services ont échoué (`node-pty`, `re2`). Le vérificateur des dépendances racine et les 146 tests ci-dessus ont ensuite réussi.

Premier passage complet après installation, Chromium 154 avec 2 workers, 4 échecs sur 4. Vite a signalé un fichier de cache absent. À 390 × 900, le menu n’est pas apparu dans les 180 s. À 1440 × 900, les deux langues ont atteint l’état vide après une erreur 503 et une nouvelle tentative. Le badge hors ligne n’a pas été trouvé dans les 20 s après rechargement. La capture française de fin montre néanmoins le badge « Hors ligne » et la présence historique. Une capture tardive ne valide pas le délai.

**Relance à configuration identique — 4/4 réussis en 3,2 minutes.** Aucun délai, test ou critère modifié. Les variations de démarrage limitent la reproductibilité à froid.

| Langue | Fenêtre | Durée | Relecture visuelle |
| --- | --- | --- | --- |
| FR | 390 × 900 | 2,3 min | « Hors ligne » sous le texte explicatif, « Lecteur » conservé après échec, bouton visible. |
| EN | 390 × 900 | 2,2 min | « Offline » sous le texte, cartes de rôles empilées, erreur et confirmation lisibles au-dessus du formulaire. |
| FR | 1440 × 900 | 44,4 s | Deux colonnes, aide dense mais lisible. Le nom fictif « Alice QA » est abrégé dans la liste avec le rôle Administrateur. |
| EN | 1440 × 900 | 47,6 s | Deux colonnes, rôle Viewer visible après erreur, confirmation et bouton visibles ensemble. |

Les scénarios contrôlent la visibilité du badge, du bouton et des retours, les transitions simulées de présence (0, 1, changement du fichier, départ et coupure), les heures localisées et l’absence de débordement horizontal du fil d’activité. Le bandeau de réussite indique seulement que les modifications sont enregistrées. La réponse fictive change le libellé du rôle d’Alice et ne prouve aucune réception par le destinataire. Les captures de travail ne sont pas versionnées.
