# Grille FR et EN — qualification partielle

Candidat `85cc591a0a79674e965e7a46a765f369af13ea93`, composant `DatabaseStudio`. Le maintien des lignes pendant leur actualisation échoue dans les deux langues.

| Scénario | Observation identique en français et en anglais |
| --- | --- |
| Présentation | Trois en-têtes, texte, valeur nulle rendue par ∅ et objet sérialisé. |
| Pagination | 51 lignes synthétiques. Sur 50 / 0, 50 lignes et retour désactivé. Sur 50 / 50, une ligne et avance désactivée. Retour à la première page confirmé. Libellés localisés. |
| Actualisation du schéma | Les 50 lignes restent dans le DOM pendant le chargement. |
| Actualisation de la grille | Sur la seconde page, la ligne reste en mémoire mais disparaît du DOM. Un statut localisé remplace la table et les deux boutons sont désactivés. La ligne revient au repos. Voir DatabaseStudio.tsx, lignes 740 à 762. |
| Erreur simulée avec résultat conservé | Alerte localisée, aucun tableau, statut de réussite ou bouton d’export dans la zone testée. Avance désactivée. |

## Reproduction locale

Depuis la racine avec les dépendances déjà présentes, exécuter `node_modules/.bin/vitest run --config docs/qa/grid-85cc591a/vitest.config.ts`.

Les huit tests de caractérisation passent. Deux d’entre eux constatent explicitement la disparition des lignes. Une correction future devra inverser cette attente. ESLint et TypeScript ciblés sans diagnostic.

Vitest et jsdom rendent le composant avec son catalogue de traduction. Les états et pages sont injectés en mémoire. La configuration neutralise à la volée le contenu initial de l’éditeur, la construction et l’envoi de la commande de navigation. Les contrôles et le rendu de la grille sont ceux du candidat. Les dépendances hors périmètre sont doublées, sans accès à un service ou à une base. Aucun fichier produit modifié. La visibilité désigne ici la présence dans le DOM. Aucun contrôle graphique en navigateur, build général ou essai d’intégration.
