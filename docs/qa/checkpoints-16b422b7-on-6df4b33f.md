# Points de contrôle automatiques sur #1232

**HOLD — banc incomplet.** Relecture statique uniquement. Les résultats des deux rapports antérieurs concernent leurs propres révisions.

- Branche candidate `candidate/checkpoints-16b422b7-on-6df4b33f`
- Base main #1232 `6df4b33fd6401d8c69c2075796896edd19d70133`
- Source `16b422b7222afc994f03fac972347f834a58ddef`
- Ancêtre commun `5a71e3b75932c6a2473a1a491cdc072688da59ee`
- Port relu avant ajout de ce rapport `271bef80c72c9b253af022c69ff2830a14f9f477`

Les huit commits propres à la source ont été repris une fois chacun dans l’ordre avec git cherry-pick -x, sans conflit. Les deux diffs (ancêtre → source et base → port) ne diffèrent que par les identifiants de blobs de workbench.ts. Dans le sens source → port, le patch-id stable est celui de #1232, `262261238aea84bf796fee242c209a05c6f11add`. Git diff --check passe.

## Relecture de Workbench et de ses appelants

- Les cinq insertions dans les tables de validation passent toujours par #importValidationPath. Le retrait du préfixe ./ reste limité aux clés. Les tests React de #1232 restent identiques. Ils exigent pour src et ./src l’ordre Card, App, App.test et, sans Card, un échec à la clôture puis à la nouvelle tentative avec diagnostic ./Card et aucune écriture de App.tsx.
- Pour un document existant, #saveDocument et saveFile conservent leurs options de concurrence et de confirmation. Pour un nouveau fichier, writeAcceptedAgentFile puis confirmAcceptedAgentFile précèdent toujours le rafraîchissement. Le changement transmet le contenu confirmé à FilesStore. Seul un chemin exact déjà listé à distance, sans entrée en cache ni contenu fourni et d’encodage UTF-8 ou non précisé, peut en bénéficier. Ce mécanisme ne crée pas d’entrée pour un chemin absent de la liste. Les contrôles de contexte restent en place.
- Chat.client conserve son appel de fin de tour. Workbench réutilise la promesse par message dans le contexte courant, y compris après erreur. Le traitement en lot quitte toujours la méthode avant la création individuelle. Le POST de tour attend les tâches et conserve le contrôle du reçu. Seule la notification suivant ce reçu ajoute le projet et l’identifiant du point. Dans BaseChat, cette notification déclenche une lecture partagée, sans POST supplémentaire. Cette déduplication en mémoire ne démontre aucune garantie après redémarrage.

## Limites de qualification

Le contrôle standard node scripts/typecheck.mjs sort avec le code 1 avant TypeScript car qrcode-generator et jsqr manquent. Aucune installation ou modification de contrôle. Conformément à la limite fixée pour le banc, aucune suite Vitest, aucun lint ni build lancé. Les scénarios ci-dessus restent à exécuter sur un banc complet avec fichiers fictifs et stockage temporaire local, notamment workbench.invalid-syntax-proposal, workbench.runtime-listing-save, workbench.project-storage-return et checkpoint-local-history. Aucun appel de modèle, compte réel ou service applicatif.
