# Extensions | Vérification hors ligne FR et EN

Base examinée `355fd3c90c5fde3a4f934f7538f262730751390f`. Les trois observations initiales et le scénario de reproduction avant correction sont conservés au commit `6a9f004f0`.

## Vérifications après correction

- **Confirmation de la configuration.** Dans le test du conteneur, retenir la réponse de relecture après la soumission simulée. Le bouton témoin reste désactivé avec les anciennes données, même après l’arrivée tardive de la lecture initiale. Retourner la configuration alpha attendue. Le conteneur quitte l’état occupé. Dans le rendu isolé avec alpha configurée, le bouton du catalogue reste désactivé et la carte propose les actions de gestion.
- **Échec ou résultat différent.** Renvoyer une erreur HTTP 400 simulée, puis dans un cas distinct une réponse HTTP 200 contenant uniquement beta. L’ancien formulaire disparaît. Réessayer recharge la liste sans nouvelle écriture. Les quatre appels simulés sont GET, POST, GET, GET.
- **Catalogues vides.** Deux listes vides donnent « Aucune extension installée pour le moment. » et « No extensions installed yet. » selon la langue, sans invitation à installer. L’invitation de l’en-tête dépend de la présence d’une entrée visible et disponible. Une ancienne entrée reste en lecture seule.
- **Nombre.** Le moteur de traduction teste 0, 1 et 2 installations et les libellés du résumé au singulier et au pluriel. Le rendu inclut « 1 installation », « 1 install », « 2 extensions installées » et « 2 extensions installed ».

## Reproduction avec les dépendances locales

Exécuter depuis la racine avec Node 24 et Vitest 3.2.6. Conserver le filtre pour limiter la suite aux cas en mémoire.

```sh
node docs/proof/extensions/replay.cjs
node_modules/.bin/vitest run --config docs/proof/extensions/vitest.config.mjs app/components/project-ide/extension-domain-label.spec.ts app/components/chat/panel-retry-recovery.spec.tsx app/components/chat/qa-i18n-counts.spec.ts -t 'extensionDomainLabel|Extensions panel availability|Extensions readback|BUG-QA-I18N-COUNT-003'
node_modules/.bin/eslint app/components/chat/{BaseChat.tsx,panel-retry-recovery.spec.tsx,qa-i18n-counts.spec.ts} app/lib/i18n/catalogs/{base-chat-ast,chat}.ts
git diff --check 355fd3c90 HEAD
```

Résultat local du rendu isolé et des tests ciblés satisfaisant. Vitest a exécuté 111 tests (89 de traduction et de contrôle des compteurs, 17 de domaines, 5 de disponibilité et de relecture), avec 43 cas hors sélection. Les messages d’erreur HTTP proviennent des réponses simulées attendues.

Le rendu statique extrait le composant et remplace les contrôles visuels par des éléments simples. Aucun compte, serveur applicatif, téléchargement, installation ou exécution d’extension. Les tests ne couvrent ni le rendu visuel sur appareil ni la validation globale du produit.
