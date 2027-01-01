# Renommage d’un projet fictif dans le tableau des projets

Base vérifiée sur GitHub et localement le jour de la qualification `6df4b33fd6401d8c69c2075796896edd19d70133`.

## Reproduction

Sur la branche de preuve, depuis la racine du dépôt avec ses dépendances déjà installées, utiliser Node.js 24.19.0 et Vitest 3.2.6.

```sh
node_modules/.bin/vitest run app/routes/projects.fixture-rename.spec.tsx --reporter=verbose
```

## Résultats de la qualification initiale

Les huit scénarios ont réussi. Chaque combinaison de langue (FR, EN) et de vue (grille, liste) couvre le succès et une indisponibilité simulée.

1. Ouvrir au clavier « Actions du projet Orbite » ou « Project actions for Orbite », sélectionner « Renommer » ou « Rename », vérifier le champ prérempli puis valider « Aurore » avec Entrée.
2. Vérifier un seul PATCH simulé sur `/projects/fake-a/settings` avec le corps `{"name":"Aurore"}`.
3. En cas de succès, vérifier le remplacement du titre et la présence de Sillage. Rechercher Aurore, vérifier `?q=Aurore` et la disparition de Sillage des résultats. Après remontage sans filtre, retrouver Aurore et Sillage.
4. En cas de réponse 503 simulée, vérifier l’appel de la notification d’erreur localisée et le maintien du brouillon Aurore dans le champ actif. Après remontage, retrouver Orbite et Sillage.

Deux échecs initiaux en liste concernaient la sélection du bouton avant restauration de la préférence de vue. Le test conservé attend la ligne avant de sélectionner le bouton. Aucun changement du produit.

## Portée et limites

Le test monte `/projects` sous jsdom avec React Router en mémoire, la grille partagée avec le dashboard, la liste, le chargeur et l’action de renommage. Il remplace l’enveloppe AppShell, intercepte la notification et simule apiRequest. Le test vérifie qu’aucun appel global à fetch n’a eu lieu.

Une variable locale conserve le nom entre deux montages dans un même scénario. Chaque scénario repart d’Orbite. La relecture démontre le rechargement de cette fixture uniquement. Elle ne vérifie ni base de données, ni persistance après redémarrage, ni serveur réel. La route complète du dashboard, le rendu visuel de la notification et un navigateur réel restent hors périmètre.

## Journal de l’exécution initiale

```text
RUN  v3.2.6 /workspace/vibecore

 ✓ app/routes/projects.fixture-rename.spec.tsx > fr grid unavailable=false 826ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > fr grid unavailable=true 243ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > fr list unavailable=false 420ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > fr list unavailable=true 235ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > en grid unavailable=false 367ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > en grid unavailable=true 186ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > en list unavailable=false 393ms
 ✓ app/routes/projects.fixture-rename.spec.tsx > en list unavailable=true 209ms

 Test Files  1 passed (1)
      Tests  8 passed (8)
   Start at  20:20:37
   Duration  11.67s (transform 4.12s, setup 47ms, collect 2.29s, tests 2.88s, environment 582ms, prepare 174ms)
```
