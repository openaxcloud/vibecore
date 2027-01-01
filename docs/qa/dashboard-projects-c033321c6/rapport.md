# Tableau de bord projets — qualification locale

Base exacte `5a71e3b75932c6a2473a1a491cdc072688da59ee`, parent unique du candidat local `c033321c62be73d645a3c1caa14b94032f7ea41b`. Deux tests ajoutés dans candidat.patch. Aucun défaut métier reproduit.

## Résultats et portée

- API Fastify par injection locale. Inscription fictive avec envoi d’e-mail simulé, création ordinaire d’un projet vide (201), liste, résolution du lien canonique et détail (200). Après PATCH du seul nom (200), les mêmes lectures donnent toujours un seul projet, identifié par `project_81hta3u8s7xmydd2yxu`, passé de « Atlas Local » à « Atlas Revised ». TestApiStore conserve et relit les métadonnées en mémoire.
- Grille sous jsdom. Donnée initiale fournie, transport API simulé. La vraie grille, son menu, le formulaire, l’action de route et React Router produisent une seule requête PATCH au bon identifiant. Après revalidation, un seul titre actualisé, ancien titre absent, un seul lien vers /@dashboard-sandbox/atlas-local. Le clic atteint une destination simulée.
- Disque local. Deux instances neuves de LocalProjectStorage relisent le contenu initial non vide du même dossier avant et après changement du nom et le trouvent identique. Ceci ne démontre ni la persistance du nom sur disque ni celle des métadonnées après redémarrage.
- Aucun test PostgreSQL, production, navigateur réel ou chargement complet de l’IDE. Reprise après connexion et sauvegarde de fichiers hors périmètre. Aucun envoi externe, suppression de projet ou changement applicatif.

## Reproduction depuis la racine avec les dépendances locales

```sh
(cd services/api && env -i PATH="$PATH" HOME=/tmp ../../node_modules/.bin/vitest run src/dashboard-project-lifecycle.spec.ts)
env -i PATH="$PATH" HOME=/tmp node_modules/.bin/vitest run app/components/dashboard/ProjectGrid.lifecycle.spec.tsx app/components/dashboard/ProjectCardMenu.router.spec.tsx app/lib/dashboard-projects.spec.ts
node_modules/.bin/eslint services/api/src/dashboard-project-lifecycle.spec.ts app/components/dashboard/ProjectGrid.lifecycle.spec.tsx
```

12 tests réussis sur 12, dont 2 nouveaux. ESLint et diagnostics TypeScript syntaxiques et sémantiques ciblés sur les deux fichiers sans erreur. Vérification Git des espaces et du patch inverse réussie. Build, typage et suite globale du dépôt non lancés. Aucun push, PR, fusion ou déploiement.
