# Revue du candidat Agent — HOLD

Le banc IDE isolé manque. Aucun serveur local sur 3001 et 5173 lors du contrôle. Les scénarios responsive-ide et agent-scroll-pill exigent inscription et création de projet. Aucun compte créé, aucun modèle appelé. Le glissement du séparateur, la restauration après rechargement, le retour au dernier message dans l’IDE et le clavier mobile natif restent à vérifier. Pas de validation globale du build ou du typage.

## Assemblage vérifié

Parent unique 5a71e3b75932c6a2473a1a491cdc072688da59ee. Candidat 876d38cf490c23510b9390ffd32db672795cef12.

- Défilement 2405b87ec19df73c5fd005682f6e505d23244e54. Réserve conditionnée au bouton, gouttière stable, adaptation en paysage court. La règle de placement du composeur fait partie du correctif d’origine.
- Messages 5ae2747ad8a1de9a08d54073370f1480a75df366. Chaîne 79e3fa5b → 56d11d77 → 5ae2747a appliquée une fois. Le constat historique de coupure dans docs/messages-reflow-5a71e3b7.md précède le minimum de 2ch et le contrôle de ID et 42.
- Séparateur 5bfa4396b0ffc5ad97ddd6528873ffed83c76467. Ordre DOM et panneaux visibles alignés, largeurs calculées hors poignées de 8 px.
- Aucun lot brouillons, composeur ou notifications ajouté. Aucun conflit. Les 12 fichiers propres à un lot sont identiques à leur source. Les deux fichiers partagés sont identiques au résultat de git merge-tree --write-tree 2405b87e 5bfa4396, sans créer de commit de fusion. Les patch-id stables sur ces fichiers sont inchangés dans les deux sens (edcea9a4152413f7962e2b97f34b8e2d18a1d8ee et fe370fce26f00b08a826236240b69f03fa4d6719).

## Résultats relus

Chromium système 154.0.8037.57. Données fictives, requêtes navigateur bloquées. Rendu statique sombre, FR et EN, panneau et chat autonome, utilisateur et assistant, neuf tailles ou rotations par combinaison (320, 390, 768 et 1440 px). Les 72 vérifications de ligne incluent les cellules courtes. Ce contrôle géométrique ne mesure pas la fluidité en images par seconde. Les tests de tailles du séparateur couvrent les bornes et les largeurs avec et sans bibliothèque. Avertissements React useLayoutEffect en rendu serveur et i18next dans la projection. ESLint des fichiers TS et TSX modifiés et git diff --check réussis.

```text
 ✓ app/lib/project-agent-layout.spec.ts (6 tests) 11ms
 ✓ app/styles/agent-scroll-to-latest.spec.ts (9 tests) 26ms
 ✓ app/components/chat/Messages.reflow.spec.tsx (1 test) 4906ms
   ✓ keeps ordinary message text inside both rows on rotation  4904ms
 Test Files  3 passed (3)
      Tests  16 passed (16)
 ✓ app/components/chat/agent-scroll-stability.spec.ts (8 tests) 29ms
 ✓ app/components/chat/Messages.i18n.spec.tsx (3 tests) 489ms
 ✓ app/components/chat/Messages.parsed-projection.spec.tsx (2 tests) 53ms
 Test Files  3 passed (3)
      Tests  13 passed (13)
  ✓  1 tests/e2e/agent-native-scrollbar.spec.ts:4:1 › desktop agent keeps the same reading width when streaming first overflows (2.4s)
  ✓  2 tests/e2e/agent-scroll-clearance.spec.ts:4:1 › agent scroll button clears every line and releases its space without shifting text (3.7s)

BUG_INVENTORY_LIVE.md 2405b87e OK
app/components/chat/BaseChat.tsx 2405b87e 5bfa4396 OK
app/components/chat/Markdown.module.scss 5ae2747a OK
app/components/chat/Messages.reflow.spec.tsx 5ae2747a OK
app/lib/project-agent-layout.spec.ts 5bfa4396 OK
app/lib/project-agent-layout.ts 5bfa4396 OK
app/styles/agent-scroll-to-latest.spec.ts 2405b87e OK
app/styles/index.scss 2405b87e 5bfa4396 OK
docs/bugs/BUG-AGENT-SCROLL-RESERVE-001.md 2405b87e OK
docs/messages-reflow-5a71e3b7.md 5ae2747a OK
tests/e2e/agent-native-scrollbar.spec.ts 2405b87e OK
tests/e2e/agent-scroll-clearance.spec.ts 2405b87e OK
tests/e2e/agent-scroll-pill.spec.ts 2405b87e OK
tests/e2e/responsive-ide.spec.ts 5bfa4396 OK
```
