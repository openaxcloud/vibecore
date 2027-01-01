# Sélection locale d’un ZIP en français et en anglais

Base testée `6df4b33fd6401d8c69c2075796896edd19d70133`. Les deux cas Vitest sous jsdom passent. Le filtre écarte les neuf autres tests du fichier.

```sh
node_modules/.bin/vitest run app/routes/import-routes.i18n.spec.tsx -t 'shows local ZIP selection and retry' --reporter=verbose
```

Pour chaque langue, JSZip crée en mémoire demo.zip avec alpha.txt et beta.txt contenant respectivement Alpha et Beta.

1. Le bouton d’import est désactivé. Un clic sur le bouton de choix déclenche le contrôle fichier.
2. La sélection simulée remplace le texte initial par demo.zip et active l’import sans alerte.
3. Pendant la soumission simulée, le bouton indique une activité et reste désactivé. La barre de progression porte un libellé localisé.
4. Après une erreur importFailed simulée, une alerte localisée propose de réessayer. La progression disparaît, demo.zip reste affiché et le bouton est disponible.

Le test couvre le composant de la page et son bouton. Le sélecteur natif, la soumission réelle, le serveur et la création de projet restent hors périmètre.
