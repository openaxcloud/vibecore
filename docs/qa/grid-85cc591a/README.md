# Grille FR et EN — maintien des lignes pendant l’actualisation

Le [constat initial](https://github.com/openaxcloud/vibecore/tree/48248857e30ae4f8cd5322e8fc2ca3672b5d49d8/docs/qa/grid-85cc591a) porte sur le candidat `85cc591a0a79674e965e7a46a765f369af13ea93`. Les lignes disparaissaient lors du rafraîchissement de la grille.

Dans DatabaseStudio, le rendu conserve en mémoire la dernière page reçue sans erreur pour le projet, la clé de connexion, le schéma, la table et le décalage concernés. Le statut localisé se trouve hors de la région occupée pour rester lisible pendant le chargement. Toute erreur à la fin du chargement remplace les lignes par une alerte.

| Cas vérifié dans les deux langues | Résultat |
| --- | --- |
| Présentation et pagination | 51 lignes synthétiques, en-têtes, texte, valeur nulle et objet. Aller et retour entre 50 / 0 et 50 / 50, boutons localisés et bornes respectées. |
| Actualisation du schéma | Les 50 lignes restent dans le DOM. |
| Même page | Les 50 lignes restent lors d’une nouvelle sélection. En seconde page, la ligne reste visible même si le résultat fourni disparaît pendant le chargement. Statut « Actualisation des lignes… » ou « Refreshing rows… », grille occupée et navigation désactivée. La réponse suivante remplace la ligne. |
| Autre contexte | Aucune ligne précédente en attente après changement de page, schéma, table, projet ou clé fictive. |
| Échec simulé avec résultat résiduel | Alerte localisée, aucun tableau, statut de réussite ou export. La tentative suivante ne réaffiche pas les anciennes lignes. |

## Reproduction

Depuis la racine, exécuter `node_modules/.bin/vitest run --config docs/qa/grid-85cc591a/vitest.config.ts`.

20 tests sur 20 réussis. TypeScript ciblé et Prettier passent. ESLint ne relève aucune erreur et signale un avertissement préexistant à la ligne 179 de DatabaseStudio.tsx.

Vitest et jsdom rendent le composant avec son catalogue de traduction. Les états et pages sont injectés en mémoire. La configuration neutralise à la volée le contenu initial de l’éditeur, la construction et l’envoi de la commande de navigation. Les dépendances hors périmètre sont doublées. Aucune connexion ni requête applicative. La visibilité désigne la présence dans le DOM. Pas de navigateur, de build général ou d’essai d’intégration.
