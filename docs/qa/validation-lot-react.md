# Validation des imports relatifs dans un lot React

**HOLD** pour la qualification globale. Le banc local a validé les trois suites ciblées. Deux dépendances déclarées manquent pour TypeScript et le build.

- Base vérifiée `5a71e3b75932c6a2473a1a491cdc072688da59ee`
- Correctif et tests `308c51d92f116fa504a6dd873d8ff3fbceca691f`
- Branche `candidate/validation-lot-react`. Le premier envoi a été vérifié par `git ls-remote` au SHA du correctif.

## Reproduction et relecture

Le banc en mémoire reçoit trois fichiers fictifs dans l’ordre App.test.tsx, App.tsx, Card.tsx. Avant correction, avec le préfixe `./src/`, la clôture produit les états `failed, pending, pending`. Avec `src/`, les trois propositions passent. Le tri retirait déjà le préfixe `./`, tandis que les clés de validation le conservaient.

Après correction, les trois propositions passent à `pending`, puis à `accepted` dans les deux variantes. Le test vérifie l’ordre d’écriture Card, App, App.test et le maintien des chemins fournis. Si Card manque, App échoue à la clôture puis à la nouvelle tentative. Le diagnostic identifie `./Card` et aucun App.tsx n’est écrit.

Le diff de production limite le retrait de `./` aux clés des tables de validation des imports de WorkbenchStore. Les chemins de diagnostic et d’écriture, les contrôles de chemins, les droits, les limites et la validation avant écriture restent inchangés. Cette conclusion repose sur la relecture du diff et les tests fonctionnels, sans test d’exploitation.

## Résultats locaux

```sh
node_modules/.bin/vitest run app/services/agent/post-validate.spec.ts app/lib/runtime/topological-apply.spec.ts app/lib/stores/workbench.invalid-syntax-proposal.spec.ts
```

| Suite | Réussites |
| --- | ---: |
| post-validate | 44/44 |
| topological-apply | 11/11 |
| workbench.invalid-syntax-proposal | 43/43 |
| Total | 98/98 |

Vitest 3.2.6 a exécuté les trois fichiers sans filtre en 8,08 s. ESLint sur les deux fichiers modifiés et `git diff --check` passent.

`node scripts/typecheck.mjs` a renvoyé le code 1 avant la compilation. Le contrôle d’installation signale l’absence de `qrcode-generator` (1.5.2) et de `jsqr` (1.4.0). Build non lancé sur cette installation incomplète. Aucune dépendance téléchargée, aucun seuil modifié. TypeScript et build restent à vérifier sur un banc complet.
