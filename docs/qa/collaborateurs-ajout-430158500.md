# Collaborateurs · ajout par adresse et relecture

Base 5a71e3b75932c6a2473a1a491cdc072688da59ee
Candidat 430158500efe94d4d7e43cd699e6237039fa05e2
Seul changement dans services/api/src/tests/api.spec.ts, test isolé du panneau.

Le POST du projet ajoute directement un membre fictif existant. Aucun statut d’invitation en attente ou d’acceptation par un destinataire dans ce contrat (services/api/src/app.ts, lignes 27670 à 27723 et 27783 et suivantes). Le test vérifie zéro ligne pour ce membre avant ajout, puis une seule avec le même identifiant et le rôle viewer. TestApiStore en mémoire, mêmes instance et processus, TestEmailProvider sans envoi supplémentaire. Aucun test de persistance locale durable, de livraison, d’interface ou de présence. Aucun changement du code métier.

Depuis services/api

```
env -i PATH="$PATH" HOME=/tmp CI=true ../../node_modules/.bin/vitest run --config vitest.config.ts src/tests/api.spec.ts -t 'adds an existing member by email'

GET /projects/:id/collaboration 200
POST /projects/:id/collaborators 201
GET /projects/:id/collaboration 200
✓ src/tests/api.spec.ts (140 tests | 139 skipped) 456ms
✓ SaaS API > adds an existing member by email and reads the same collaborator back from the panel  454ms
Tests  1 passed | 139 skipped (140)
```

Vitest ciblé et typecheck API réussis. Build API compilé sans diagnostic. ESLint direct sur le fichier hors périmètre du lint app en échec avec les mêmes 92 diagnostics sur la base et le candidat, après correction du décalage de 58 lignes. Git diff --check propre.

Empreintes SHA-256 des archives du commit de test

```
98fa9155360280947607eab348b0d8b284c07193684f4baf08868261a9749cda  collaborateurs-430158500.bundle
15873166a687419c4bbada005be836d5b7478cb1fa54414edde4199800ba51cc  collaborateurs-430158500.patch
```
