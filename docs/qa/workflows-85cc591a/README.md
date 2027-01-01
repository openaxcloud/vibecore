# Correctif des listes Workflows FR et EN

Le candidat initial est `85cc591a0a79674e965e7a46a765f369af13ea93`. La preuve antérieure aux corrections est conservée au commit `79b39e6faebd726ef1c8f09755ecad891022bcb4`.

## Reproduction hors ligne

Depuis la racine de cette branche avec les dépendances locales, sous Node 24.19.0, lancer la commande suivante.

```sh
node_modules/.bin/tsx docs/qa/workflows-85cc591a/check.ts
```

Résultat observé et attendu en sortie avec code 0.

```text
fr OK
en OK
```

## Vérifications

- Une liste réellement vide conserve ses deux sections et leurs messages d’origine. Sur trois lignes fictives, la recherche « absent » donne un seul message de statut, « Aucun flux de travail ne correspond à votre recherche. » ou « No workflows match your search. ». Pour un résultat partiel, seule la section correspondante reste visible.
- Les fragments LpH et BeT isolent Alpha et Beta. Les espaces périphériques de « Beta » sont ignorés pour le filtre sans réécriture de la saisie. Une recherche composée uniquement d’espaces ou effacée rétablit les trois lignes.
- Le champ porte le nom « Rechercher un flux de travail » ou « Search for a workflow ». Les trois boutons de dépliage annoncent initialement aria-expanded=false. Ouvrir puis refermer la fiche fictive Zulu fait passer cet attribut à true puis à false en accord avec les détails affichés.
- Tri, titres, badges, compteurs, modes, contrôles et lien de documentation sont vérifiés. L’erreur initiale HTTP 503 simulée sans données montre une alerte localisée et le seul bouton Réessayer / Retry. Aucune relance.

## Limites

Le script extrait par AST le composant privé et les branches de présentation du conteneur. Il utilise jsdom, les primitives du panneau et les catalogues du dépôt avec un adaptateur de traduction local. Les composants de confirmation et de texte avec code sont neutralisés dans le banc. Seuls la saisie et le dépliage de fiche sont sollicités. Aucun réseau applicatif, compte, stockage, changement de droits, envoi de formulaire ou lancement de workflow. Le test ne certifie ni le rendu visuel intégré, ni un lecteur d’écran, ni le backend.
