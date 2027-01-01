# GO limité aux tests locaux du changement de projet

Base exacte `62ba408c61a3a978fa0d837db7d77a909cf94b83`. La [preuve initiale](https://github.com/openaxcloud/vibecore/tree/d3191664984e646df6d2b00a92b43e48f6f1b110/docs/proof/preview-62ba408c) obtenait 8 succès et 4 échecs. Le changement de projet annulait le statut de chargement déjà établi pour le nouveau document, ce qui affichait « prêt » par défaut dans les journaux.

Le correctif dans Preview.tsx ne réinitialise le statut au changement de projet que si aucun document n’est identifié. Les gardes de démarrage, les paramètres de sandbox et le traitement des messages restent inchangés. Le signal load indique le chargement du document sans garantir le fonctionnement du contenu.

## Résultats

- Même script et mêmes fixtures de la preuve, rejoués sur la correction avant intégration des tests dans la spec. 12 succès, 0 échec, 40 exclus. Les quatre changements de projet (HTML et URL, avec et sans workspace en cours) passent. Les huit cas déjà verts le restent.
- Le double de mémoire projet renvoie désormais des préférences UI vides pour éviter une erreur de lecture artificielle pendant les tests.
- Six scénarios intégrés dans Preview.load-evidence.spec.tsx, dont les changements de HTML ou de chemin à origine identique. Vérification du chargement avant et après événements tardifs, puis du load courant et de la persistance d’une erreur malgré un nouveau load.
- Huit suites ciblées, 116 succès, 0 échec, 1 exclusion volontaire du test qui ouvre des serveurs HTTP. Les scénarios précédents sont inclus dans ce bilan.

## Rejouer la suite intégrée

Bash à la racine du dépôt avec les dépendances installées, Node v24.19.0 et Vitest 3.2.6.

```bash
guard=$(mktemp --suffix=.cjs)
trap 'unlink "$guard"' EXIT
echo "globalThis.fetch = async () => { throw Error('No application network'); };" > "$guard"
NODE_OPTIONS="--require=$guard" node_modules/.bin/vitest run \
  app/components/workbench/Preview.{load-evidence,frame-identity,start-notice,indeterminate,journaux-lisibles}.spec.tsx \
  app/components/workbench/Preview.{boot-progress,startup-overlay,inspector-message}.spec.ts \
  -t '^(?!.*bounds proxy failures)'
node_modules/.bin/eslint app/components/workbench/Preview{.tsx,.load-evidence.spec.tsx}
git diff --check 62ba408c61a3a978fa0d837db7d77a909cf94b83 HEAD
```

Les événements sont synthétiques. Aucun Chromium, réseau applicatif, compte réel ou déploiement. Cette vérification ciblée ne couvre ni le navigateur réel ni le build ou le typage global.
