# Ajout direct dans le panneau Collaborateurs

Candidat [b639f3f62e2d6941281bb1271072e75fe4d1150c](https://github.com/openaxcloud/vibecore/commit/b639f3f62e2d6941281bb1271072e75fe4d1150c), référence relue sur GitHub. La note héritée cite a8c961d87. Les essais ci-dessous portent sur les sources de b639f3f62.

## Résultats locaux

39 tests réussis sous Node 24.19.0. Les 24 cas du formulaire et les 13 cas de la route sont complétés par deux parcours jsdom, un par langue.

1. Alice QA est membre. Saisir bob@example.test, sélectionner Lecteur / Viewer et cliquer sur Ajouter au projet / Add to project. Un seul POST simulé contient l’adresse et le rôle viewer. Sur HTTP 503 avec corps vide au sens JSON (objet `{}`), le texte d’attente disparaît. L’alerte contient 503, aucune confirmation n’est émise, le brouillon reste intact et Alice reste seule.
2. Cliquer une seconde fois. HTTP 200 et `{"ok":true}` déclenchent « Collaborateur ajouté au projet. » / « Collaborator added to the project. ». Le champ se vide, le rôle revient à Membre / Member et le gestionnaire demande une actualisation silencieuse. La liste fournie par la simulation affiche Alice QA comme membre et Bob QA comme lecteur.
3. L’aide précise dans les deux langues que le compte doit exister, que l’accès est immédiat et que les invitations sont indisponibles. Les textes de la barre IDE, du nom accessible, de l’infobulle et du conseil d’aperçu ont été relus dans les catalogues. Aucun de ces textes ne promet un envoi.

## Reproduction depuis la racine de la branche de preuve

Avec les dépendances déjà installées, sans navigateur ni service réseau.

```sh
node_modules/.bin/vitest run docs/qa/b639f3f/add.spec.tsx app/components/chat/CollaborationDraftForm.spec.tsx 'app/routes/api.projects.$projectId.ide-panel.collaborators.spec.ts'
node_modules/.bin/eslint docs/qa/b639f3f/add.spec.tsx
git diff 39851032c b639f3f62 -- app/components/chat/BaseChat.tsx app/lib/i18n/catalogs
git diff --stat 6df4b33fd b639f3f62
```

La modification d’ajout direct depuis 39851032c conserve le formulaire, les contrôles, les rôles et le transport. Dans BaseChat, seules deux lignes spécialisent le message après confirmation. Le diff élargi depuis 6df4b33fd ne touche ni routes serveur ni services de gestion des droits. Aucun compte ou droit réel n’a été manipulé.

Le test extrait le formulaire, la carte, les bandeaux et le gestionnaire de BaseChat par TypeScript. Il utilise les catalogues FR/EN avec une fonction de traduction locale. Les réponses, la mise à jour des données et le rendu après changement d’état sont pilotés par le banc. Il vérifie la demande de rafraîchissement et le rendu des données fournies. Il ne mesure ni GET réel, ni résolution d’identité réelle, ni persistance, ni synchronisation entre sessions. Aucun Chromium, contrôle visuel, build ou typage global.
