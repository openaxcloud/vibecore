# Retour à la ligne des messages FR et EN

**Avis de revue — report fidèle, lisibilité partielle des tableaux.** Le texte long reste dans les bulles. À 320 px, la colonne courte du tableau peut afficher « ID » et « 42 » sur deux lignes, un caractère par ligne. La lecture de ces valeurs reste donc fragile. Le test géométrique ne vérifie pas cette colonne. Aucune correction supplémentaire appliquée au candidat.

## Provenance

- Base `5a71e3b75932c6a2473a1a491cdc072688da59ee`
- Source `a776f703fd55255af294718ff7eb40b08c2594ae`
- Report `79e3fa5ba7faa7546b2d1097210638a2738c7c09` sur `candidate/messages-reflow-5a71e3b7`
- Identifiant stable du patch avant et après report `c1abf0e680e1122238d02721fbdfea4d069882cb`

Seuls Markdown.module.scss et Messages.reflow.spec.tsx changent dans le report. Les titres, éléments de listes et cellules des messages ordinaires héritent de la possibilité de couper les chaînes sans espaces. Le conteneur utilisateur peut rétrécir et la bulle est limitée à sa largeur. Les paragraphes et le code en ligne disposaient déjà de règles de coupure. Aucun changement au streaming, aux brouillons ou au défilement.

## Contrôles locaux

Chromium 154.0.8037.57, Vitest 3.2.6, thème sombre. Rendu statique du composant Messages avec styles Sass et utilitaires UnoCSS, données fictives, requêtes du navigateur bloquées et streaming désactivé.

```sh
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium node_modules/.bin/vitest run app/components/chat/Messages.reflow.spec.tsx --testTimeout 60000
node_modules/.bin/eslint app/components/chat/Messages.reflow.spec.tsx
git diff --check 5a71e3b75932c6a2473a1a491cdc072688da59ee HEAD
```

- Avec le module Sass de la base dans une copie temporaire du test, échec dès le panneau FR à 320 × 768 px. Largeur du document mesurée à 2 106 px.
- Avec le report, 1 test réussi sans saut. Deux langues, panneau IDE et chat autonome, deux rôles, neuf étapes par combinaison avec rotations et retours aux dimensions initiales. Les 72 contrôles de ligne passent aux largeurs de 320, 390, 768 et 1 440 px. Aucun débordement détecté pour le titre H2, le paragraphe, les deux types de listes, le code en ligne et la première cellule de données.
- Huit captures relues à 320 et 1 440 px, dans les deux langues et les deux présentations. Le texte reste visible. La colonne courte peut aussi se scinder dans la bulle utilisateur du panneau sur bureau. Les copies de diagnostic sont exclues du report.
- ESLint ciblé et contrôle des espaces réussis. Avertissements React useLayoutEffect liés au rendu serveur. Aucun test sur appareil physique ni validation de l’application hydratée, du build ou du typage global.
