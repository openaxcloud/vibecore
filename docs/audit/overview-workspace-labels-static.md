# Statut de l’espace de travail dans ProjectOverviewPanel

Revue statique sur quatre entrées fictives. Aucun lancement ni rendu. **HOLD Vitest** — aucun banc local accessible sans commande. Les tests joints ne sont pas exécutés.

## Avant correction

| Entrée | FR déduit | EN déduit | Résultat de la lecture |
| --- | --- | --- | --- |
| STARTING | STARTING | STARTING | Libellé brut dans les deux langues |
| RUNNING | En cours | Running | Conforme |
| STOPPED | Arrêté | Stopped | Conforme |
| ERROR | Erreur | Error | Conforme |

Dans app/lib/i18n/catalogs/project-overview-panel.ts (blob 756d857d82db85a6a0960715689a21c0419d5eb9), workspaceStatusKeys omet starting. mappedLabel conserve alors la valeur d’entrée. Aucune des trois entrées hors RUNNING ne produit le libellé de fonctionnement.

Dans app/components/project-ide/ProjectOverviewPanel.tsx (blob 804fc0f4ddf753d444225fd0550f66a9ee34b1aa), lignes 98–107, 428 et 527–532, le groupe nommé reprend la même valeur à l’écran et dans aria-label. Le test existant ProjectOverviewPanel.spec.tsx vérifie déjà le groupe en français pour RUNNING. Le même composant occupe une grille de 1, 2 puis 4 colonnes selon la largeur. Le retour à la ligne est autorisé. La lisibilité réelle, les débordements et les annonces par lecteur d’écran restent à vérifier.

## Après correction

Commit `2edea5b311d2b246a657011dbcdd21d5a5f56ad9` relu sur GitHub. Trois lignes ajoutées au catalogue, les autres lignes sont identiques. La clé projectOverview.workspace.status.starting est associée à starting. La lecture des clés et des deux dictionnaires donne désormais « Démarrage » en français et « Starting » en anglais. Les trois autres paires du tableau sont inchangées.

Le composant utilise déjà ce libellé pour la valeur visible et le nom du groupe. La vérification statique ne confirme ni le rendu ni les transitions du DOM. Aucun changement des contrôles ou du démarrage.
