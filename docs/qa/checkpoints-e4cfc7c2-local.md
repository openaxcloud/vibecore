# Checkpoints automatiques — revue indépendante locale

Candidat `e4cfc7c27c95a9eb9bbb9ad1fc3af80679060f9a`, identique à la référence GitHub `candidate/checkpoints-16b422b7-on-6df4b33f` lors de la revue. Node 24.19.0 et Vitest 3.2.6 déjà installés. Les deux commandes sont sorties avec le code 0. Quatre cas Workbench réussis (76 exclus par filtre) et un cas API réussi.

## Cas observés

| Cas | Résultat vérifié |
| --- | --- |
| Tour fictif, import ZIP confirmé | Aucune demande de point avant le reçu, puis une demande pour delayed et résultat ok vrai. |
| Deux lots backend et frontend | Aucun point après le premier import seul. Les deux reçus précèdent une demande unique pour owner, même après répétition de la clôture. |
| Import ZIP refusé | Réponse 403 simulée, ok faux, alerte d’erreur, aucun appel de création ni redémarrage de preview. Le statut intermédiaire accepted ne prouve donc pas la sauvegarde. |
| Écriture du document refusée | saveCurrentDocument rejette avec write refused. ORIGINAL reste stocké et le brouillon UNSAVED-DRAFT reste marqué modifié après le retour de la liste antérieure. |
| Sauvegarde et restauration sur disque temporaire | Écriture de A, création du point automatic (201) et unique entrée listée (200). Après écriture de B et ajout de added.txt, une nouvelle instance relit A dans l’archive. Restauration par l’identifiant choisi (200), lecture directe de A dans src/file.txt et ENOENT pour added.txt. Deux entrées dans l’historique final, dont l’archive de sécurité contenant B et added.txt. |

## Reproduction depuis la racine du candidat

Utiliser les spécifications existantes avec leurs données fictives. Le test API crée et nettoie son propre sous-répertoire dans TMPDIR.

```bash
set -e
test "$(git rev-parse HEAD)" = e4cfc7c27c95a9eb9bbb9ad1fc3af80679060f9a
TMPDIR=$(mktemp -d /tmp/qa-e4cfc7.XXXXXXXX)
export TMPDIR
node_modules/.bin/vitest run app/lib/stores/workbench.invalid-syntax-proposal.spec.ts app/lib/stores/workbench.runtime-listing-save.spec.ts -t 'gates a turn checkpoint on a delayed ZIP receipt: (saved|refused)$|checkpoints both lanes together|keeps a failed save rejected and dirty' --reporter=verbose
(cd services/api && ../../node_modules/.bin/vitest run src/checkpoint-local-history.spec.ts --reporter=verbose)
```

## Portée

Workbench utilise un adaptateur et des réponses simulés. Le cas delayed appelle explicitement la méthode de tour. Le cas à deux lots observe le déclenchement après les imports. Séparément, Fastify inject reçoit un type automatic fourni par le test, avec TestApiStore en mémoire et LocalProjectStorage sur disque. Aucun parcours continu depuis un Agent réel jusqu’à la restauration, aucune validation navigateur ou après redémarrage. Aucun banc global, installation, changement produit ou déploiement. Ces résultats locaux ne lèvent pas le HOLD global.
