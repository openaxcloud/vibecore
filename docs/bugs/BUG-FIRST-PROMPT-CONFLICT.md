---
id: BUG-FIRST-PROMPT-CONFLICT
---

## Bug

Signalement de 18 h 50. Un premier prompt sur un projet neuf peut afficher « Two changes to this conversation could not be merged », même avec un seul onglet.

## 📤 Dispatché

Diagnostic local avec projet synthétique.

## 💻 Codé

En attente.

## ✅ Testé live

En attente.

## Preuve locale

Sur cee1e278 et 6585064ba, fermer un artefact neuf sans contrôleur de revue demande un remplacement ZIP. Le serveur efface alors les messages. Un tour en cours dont la réponse évolue après cet effacement produit un conflit suppression/modification au prochain PUT conditionnel. Le mode agent avec contrôleur utilisait déjà la fusion. Le mode actif lors du signalement reste inconnu.

Le test de fermeture passe après passage systématique en fusion pour les sauvegardes automatiques. Chromium, API locale avec TestApiStore et stockage disque, flux IA synthétique et import ZIP déclenché par le banc après accusé de réception du texte partiel. Remplacement explicite reproduit le dialogue et préserve le brouillon. Fusion conserve les deux messages après 412 puis succès conditionnel et rechargement, avec un seul envoi de génération. Aucun test sur le projet réel.

### Contrôles sur 6585064bad819981adc4893afe197faf3d702114

Le test « premier tour sans revue active » appelle la fermeture réelle avec `batchReview: true` et revue désactivée. Avant correction, 1 échec sur 12 tests du fichier. Après correction, 12 sur 12. Le changement porte uniquement sur l’import automatique. Le remplacement ZIP demandé explicitement par l’utilisateur conserve sa sémantique.

Les deux captures proviennent du même build corrigé, une fenêtre et un onglet par essai. Le banc déclenche le POST ZIP via l’API du projet après enregistrement de la réponse partielle en révision 6 et avant sa continuation. Le test de fermeture vérifie séparément le choix du mode d’import. Le flux synthétique remplace uniquement la génération et les requêtes de modèles sont neutralisées. Le runtime de prévisualisation n’est pas testé.

| Essai | Écriture de fin de tour | Résultat |
|---|---|---|
| [Remplacement explicite](first-prompt-zip/red.png) | 412 sur la révision 6 | Historique IDE vide en révision 7, conflit visible et brouillon local contenant le prompt et la réponse. Aucune réécriture. |
| [Fusion automatique](first-prompt-zip/green.png) | 412 sur la révision 6 puis 200 sur la révision 7 | Aucun conflit affiché. Deux messages en révision 9, toujours présents en révision 11 après rechargement. Un seul POST de génération. |

Le banc a vérifié le texte multiligne après le préfixe interne, son empreinte et l’identifiant du prompt, puis la réponse complète. Le validateur existant normalise les espaces répétés avant envoi. Ce test ne couvre pas la fidélité de ces espaces.

### Tests ciblés

152 tests web et 17 tests API réussis. Depuis la racine du dépôt, avec les dépendances installées, lancer les deux commandes suivantes.

```sh
node_modules/.bin/vitest run app/lib/stores/workbench.retour-ne-recule-pas.spec.ts app/lib/stores/workbench.invalid-syntax-proposal.spec.ts app/lib/stores/workbench.tour-interrompu.spec.ts app/lib/persistence/projectIdeMemory*.spec.ts app/lib/persistence/ide-state-proxy.server.spec.ts --maxWorkers=2
(cd services/api && ../../node_modules/.bin/vitest run --config vitest.config.ts src/tests/ide-state-materialise-une-fois.spec.ts src/tests/ide-state-conditional-get.spec.ts --maxWorkers=2)
```
