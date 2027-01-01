# Rapport de preuve — HOLD

Base Git `5a71e3b75932c6a2473a1a491cdc072688da59ee`. [Diagnostic et plan](../../agent-continuity-hold.md).

[Journal TAP original](test.tap) relu intégralement et conservé sans modification. Exécution locale initiale sous Node v24.19.0 avec `node --test --test-reporter=tap tests/agent-continuity/contract.mts`. Aucun nouvel essai lors de l’archivage.

Quatre tests réussis, aucun échec, abandon ou test ignoré. Le premier reproduit l’arrêt du suivi réel sur perte du signal de requête. Les trois suivants décrivent uniquement le contrat en mémoire du projet fictif Jardin.

- Après déconnexion, un lecteur reprend au curseur 1 et reçoit le second fragment une seule fois.
- Un double arrêt reste terminal, même si le producteur tente ensuite de terminer.
- Deux soumissions successives du même tour partagent le même producteur. Un autre tour reçoit une identité distincte.

Aucune preuve de persistance après redémarrage, de concurrence entre processus, de reprise HTTP ou d’écriture de fichiers. Aucun changement applicatif. Build, lint, vérification des types et recette live non exécutés.

## Empreintes SHA-256

```text
576fdc8b0ab57cb375c7f7341646658b22040b2fead666b3ba3783a9c27840f9  tests/agent-continuity/contract.mts
61df2a0c2ca74ab089e367ea7d3d315ac3daca498fa90023bfed211a9c72f0d8  docs/agent-continuity-hold.md
3a2def670f1757dc13783dd15bc5a0e7b24259a7fc9021821b9033acbc10a395  docs/evidence/agent-continuity/test.tap
```
