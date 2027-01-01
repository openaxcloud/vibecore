# Workflows — création et relecture nominales

Base exacte `5a71e3b75932c6a2473a1a491cdc072688da59ee`.
Candidat local `620b529b72b69e81c0ba210ab3ab4f50434719a7`, enfant direct de la base.
Seul ajout du candidat : `app/routes/api.projects.$projectId.ide-panel.workflows-create.spec.ts`.

## Ce que le banc observe

1. L’action réelle de la route reçoit le formulaire synthétique `create-workflow` pour `fixture-workflows`. Le champ de tâche contient le commentaire `# fixture` afin d’éviter la commande par défaut. Aucune tâche n’est exécutée.
2. Le double local de `apiRequest` renvoie une liste de variables vide puis accepte le PUT sur `/projects/fixture-workflows/env-vars`. L’action répond `ok: true`. Le test décode la valeur effectivement proposée sous `VIBECORE_WORKFLOWS_STATE` et vérifie un seul workflow nommé « Fixture inerte », son identifiant numérique, son projet, le mode séquentiel, sa tâche, sa planification désactivée et l’historique vide.
3. Une nouvelle requête au loader relit la paire clé-valeur capturée en mémoire. Les six lectures simulées couvrent le projet, ses variables, le tableau de bord, l’activité, les paquets et les planifications. Le panneau répond `ok` et restitue les champs sérialisés, dont le même identifiant. Aucune planification enregistrée ou échue dans ce scénario.

## Limite et décision

L’accusé du PUT et la réponse de relecture sont fournis par le test. Le banc démontre la sérialisation et la relecture de cette valeur par la route. Il ne démontre ni écriture effective dans le service, ni conservation après redémarrage, ni affichage dans le navigateur. Aucun défaut nominal reproduit à ce niveau. Aucun changement applicatif.

## Vérifications locales

Vitest 3.2.6, filtre `workflows-create.spec.ts` : 1 fichier, 1 test réussi (24 ms). ESLint et diagnostics TypeScript syntaxiques et sémantiques ciblés sur le fichier : aucune erreur. Contrôle Git des espaces réussi. Aucun build, test global, appel réseau ou service réel dans cette qualification ciblée.
