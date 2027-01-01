# Grille de données — HOLD

Base examinée `6df4b33fd6401d8c69c2075796896edd19d70133` (HEAD local avant le rapport).
La référence locale `origin/main` pointe sur `7ce2aa9ceac014b2449d053e3991baeaea9f427d`, ancêtre de cette base. Aucun accès distant pour vérifier la pointe de main.

## Décision

Aucune fixture identifiée pour lire une valeur fictive, la modifier dans la grille et la relire avec PGlite embarqué sans port. Aucun essai lancé. Ce constat porte sur le banc disponible et ne permet aucune conclusion sur le fonctionnement du produit.

| Parcours | Résultat |
| --- | --- |
| PGlite en mémoire, lecture puis modification et relecture | Non testé |
| PGlite sur disque, fermeture puis réouverture et relecture | Non testé |
| PostgreSQL autonome | Non testé |

## Vérification statique reproductible

Sur la base indiquée, `git grep -il pglite` recense les usages du moteur. Le répertoire local `node_modules/.pnpm` contient PGlite 0.4.1.

- [Test de la grille](../../app/components/database/sql-grid.spec.ts) vérifie la construction de SQL sans exécution sur un moteur.
- [Test du panneau](../../services/api/src/tests/database-panel.postgres.spec.ts) utilise notamment « Odd Table » et `rowUpdateSql`. Il exige une URL locale explicite vers `database_audit`, un client pg et Prisma. Le [lanceur CI](../../scripts/qa/database-panel-persistence-ci.ts) contrôle sa cible PostgreSQL.
- [Test des routes](../../services/api/src/database-row-routes.spec.ts) utilise des métadonnées synthétiques et interdit la connexion à la base.
- [Fixture Git](../../services/private-git-authority/acceptance.fixture.mjs) rouvre PGlite pour son registre spécifique. La [preuve IDE](../../services/api/proofs/ide-state-create-cas.mts) ouvre un port. Aucune des deux ne fournit de fixture embarquée pour le panneau.

Aucun adaptateur ajouté, aucune configuration modifiée et aucun service démarré.
