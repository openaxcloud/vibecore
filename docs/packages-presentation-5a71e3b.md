# Packages • Revue du seul historique des résultats

## Report vérifié

Base exacte `5a71e3b75932c6a2473a1a491cdc072688da59ee`. Ancêtre commun avec la source `04e4f68fa9aaed98cff0f4cd1b03d6e84599f1eb`.

| Source | Report par cherry-pick -x |
| --- | --- |
| 57e07c4139dd6bc8c1d5654c9bfb1fb8a78dbee5 | 11c1fe35aa030cc5b7b9960b331237135989126a |
| 1f84a72c94248ee4791505db0439331d2b7f7594 | 35473cc8b7853d3c575526ee8ee835290d38ca14 |

Le diff cumulé a le même patch-id stable `eef2f4110d925e7f84b3c782fd8c4fb4de3c3dcb` de part et d’autre. Seuls BaseChat.tsx et ports-packages-accessibility.spec.tsx dans app/components/chat changent avant cette note. Les deux fichiers sont identiques octet pour octet à la source. Range-diff ne relève que les mentions de provenance. Git diff --check passe.

La route api.projects.$projectId.ide-panel.$panel.ts (vers 2902) détermine le statut via packageDiagnosticSucceeded pour audit et outdated et conserve le code. normalizePackagesState garde les douze dernières entrées sans réécrire ces champs. Le panneau lit data.packagesState.runs. Un diagnostic réussi avec constats peut donc afficher 1 sans annoncer un échec. Le panneau ne valide pas lui-même le rapport.

## Contrat isolé • 16 cas par langue, 32 réussis

Node 24.19.0, expressions JavaScript de ProjectPackagesPanel pour le statut, la classe et le libellé, extraites du fichier relu. Lecture des chaînes de chat.ts et base-chat-ast.ts et substitution littérale de {status} et {code}. Comparaison avec des textes et classes attendus indépendants. Données fictives uniquement. Chaque couple statut/code du tableau constitue un cas. Le tiret indique une valeur absente ou nulle.

| Intention | Statut/code | FR | EN | Classe attendue après text-bolt-elements- |
| --- | --- | --- | --- | --- |
| install-package | succeeded/0 | réussi · code de sortie 0 | succeeded · exit 0 | icon-success |
| audit et outdated | succeeded/1 chacun | réussi · code de sortie 1 | succeeded · exit 1 | icon-success |
| install-package | succeeded/1 | échoué · code de sortie 1 | failed · exit 1 | icon-error |
| audit | failed/0 | échoué · code de sortie 0 | failed · exit 0 | icon-error |
| audit | failed/– | échoué | failed | icon-error |
| audit | –/–, succeeded/–, cancelled/0, succeeded/"0" (texte) | inconnu | unknown | textSecondary |
| audit | running/1, pending/0, queued/– | En cours | Working | textSecondary |
| audit | –/0 | réussi · code de sortie 0 | succeeded · exit 0 | icon-success |
| audit | –/1, failed/1 | échoué · code de sortie 1 | failed · exit 1 | icon-error |

## Mobile et bureau • revue statique FR et EN

Les quatre cadres HTML fictifs prévus à 360 et 1366 px reprenaient les mêmes libellés. Dans app/styles/index.scss (16259–16549), la grille réserve 300 px à l’historique sur grand écran et passe à une colonne sous 960 px inclus. Un conteneur de 760 px ou moins déclenche également une colonne et autorise la coupure des libellés. Hors de cette règle les libellés peuvent être tronqués par ellipse. Les classes seules ne prouvent pas les couleurs calculées.

Chromium protégé n’a retourné aucun DOM exploitable dans le délai. Aucune mesure de débordement, capture ou validation visuelle. Aucun montage React, moteur i18n intégré, Vitest, lint, typecheck ou build. L’attente et l’erreur concernent ici les entrées de l’historique. Aucun appel API, installation, audit, recherche de mises à jour, exécution de paquet tiers, écriture d’état ou changement de projet réel. Aucune validation de bout en bout.
