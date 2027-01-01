# HOLD — Intégrations, Facturation et Ressources sur #1232

Le candidat a pour unique parent le main indiqué. Le diff complet est identique au diff du lot sauvegardé. Les chemins, modes et objets Git des 11 fichiers sont identiques aux trois originaux et au lot combiné. Aucun ajout des 29 fiches. Les 3 fichiers de #1232 et les 20 de #1231 sont inchangés par comparaison directe à chaque commit. git diff --check réussi.

## Tests locaux

Vitest 3.2.6 avec --maxWorkers=2. Les tests de rendu sur données synthétiques ne mesurent pas la présentation dans un navigateur.

```text
 ✓ app/components/chat/integration-sync-honesty.spec.tsx (24 tests) 1905ms
 ✓ app/routes/mfa-setup.spec.ts (17 tests) 113ms
 ✓ app/lib/stores/workbench.invalid-syntax-proposal.spec.ts (43 tests) 2208ms
 ✓ app/components/chat/UserMessage.menu.spec.tsx (22 tests) 624ms
 ✓ app/routes/cost-display.spec.tsx (30 tests) 1744ms
 ✓ app/routes/billing.feedback.spec.tsx (6 tests) 1289ms
 ✓ app/components/workbench/ProjectResourcesPanel.spec.tsx (7 tests) 624ms
 ✓ app/routes/usage.feedback.spec.tsx (2 tests) 672ms
 ✓ app/routes/billing.spec.ts (13 tests) 61ms
 ✓ app/routes/projects.new.spec.ts (8 tests) 139ms
 ✓ app/routes/projects.new.model-i18n.spec.ts (6 tests) 2007ms
 ✓ app/utils/idee-relayee.spec.ts (10 tests) 13ms
 ✓ app/lib/chat/first-idea-layout.spec.ts (6 tests) 10ms
 ✓ app/lib/i18n/catalogs/billing.spec.ts (5 tests) 71ms
 ✓ app/lib/i18n/catalogs/billing.payg-labels.spec.ts (2 tests) 7ms
 ✓ app/routes/billing.spend-usage.spec.ts (3 tests) 6ms
 Test Files  16 passed (16)
      Tests  204 passed (204)
```

## Qualification de présentation en attente

Aucun des trois navigateurs gérés par Playwright n’est installé. Chromium système lancé avec chromiumSandbox=true a refusé le démarrage, le propriétaire de chrome-sandbox étant incompatible avec le bac à sable SUID. Aucune protection ni permission modifiée. Aucun écran qualifié. Reprendre sur banc fonctionnel avec données synthétiques en FR et EN à 320, 375, 768 et 1440 px. Vérifier recherche vide et catalogue vide, montants et données partielles selon docs/billing-usage-display-qa.md, puis lecture lente et rafraîchissement manuel des ressources. Build, lint et typage globaux non exécutés.

## Contrôle Git

```text
Candidat c257a801b3577ad5fda6c49068e24d4a6cff7de8
Base 6df4b33fd6401d8c69c2075796896edd19d70133
Lot 81d41302c2123a677b88c05c2fe5819328a3720b

Original cdede65920f4c42d9d40c5a93b5904fe19fe5919
100644 blob 87456537eb1c4559c29d914939964ecb86051b2d	app/components/chat/BaseChat.tsx
100644 blob 2afcea70d1b0da6f9fcd44e754487c5f5a45765b	app/components/chat/integration-sync-honesty.spec.tsx
100644 blob 2df9f815f702ff622d88c53ed151720cfe99c779	app/lib/i18n/catalogs/base-chat-ast.ts

Original ca0c31ada07eaf6297488a402421e107ee9d12ca
100644 blob 2967afc7076fb1e483d3d313644ea125051a7c5d	app/lib/i18n/catalogs/billing.ts
100644 blob 7ed8322687cfe363f6891fe0bef85401e197d18b	app/routes/billing.tsx
100644 blob 76818692a3ddcb4d8f71733a8cd605d3c06d7b41	app/routes/cost-display.spec.tsx
100644 blob 9e9e018f9a0d76478b971b070bccb350c9e8e183	app/routes/usage.tsx
100644 blob f881bb726151c282aa30ff4678ffce8d786aaf09	app/styles/index.scss
100644 blob 7f984a26f1988037f237f7103eff97a0f26e25e0	docs/billing-usage-display-qa.md

Original bb44920146a5d1a3e3ab00704c6494cb227c0ac6
100644 blob add8c4ec6ad2721bb4eb420f017e8d3c5cbf1dc4	app/components/workbench/ProjectResourcesPanel.spec.tsx
100644 blob a0ade7500cea6f82fba1bd85af4b2cb1abfecb93	app/components/workbench/ProjectResourcesPanel.tsx

Conservation #1232 6df4b33fd6401d8c69c2075796896edd19d70133
app/lib/stores/workbench.invalid-syntax-proposal.spec.ts
app/lib/stores/workbench.ts
docs/qa/validation-lot-react.md

Conservation #1231 5a71e3b75932c6a2473a1a491cdc072688da59ee
BUG_INVENTORY_LIVE.md
app/components/chat/UserMessage.menu.spec.tsx
app/components/chat/UserMessage.tsx
app/lib/chat/first-idea-layout.spec.ts
app/lib/chat/first-idea-layout.ts
app/lib/chat/first-idea-provenance.ts
app/lib/first-idea.ts
app/routes/login.tsx
app/routes/mfa-setup.spec.ts
app/routes/mfa-setup.tsx
app/routes/projects.new.model-i18n.spec.ts
app/routes/projects.new.spec.ts
app/routes/projects.new.tsx
app/utils/idee-relayee.spec.ts
app/utils/idee-relayee.ts
docs/bugs/BUG-HOME-LOGIN-RELAY-IDENTITY.md
docs/bugs/BUG-MFA-SETUP-SELF-REDIRECT.md
services/api/src/app.ts
services/api/src/tests/transcript-terminal.spec.ts
tests/e2e/idee-accueil-survit-inscription.spec.ts
```
