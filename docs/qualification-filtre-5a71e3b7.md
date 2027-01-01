# Qualification locale du filtre et du compteur — HOLD

Base Git vérifiée avant et après essai `5a71e3b75932c6a2473a1a491cdc072688da59ee`.
SHA-256 du fichier de test après ajout du cas `bdf73030257302814d65ba9b31020e89f2abe3df42538b6a0ad01a0240398ead`.

| Étape | Preuve et limite |
| --- | --- |
| Création | Simulée. Le banc préexistant initialise un dossier temporaire avec un squelette. Le nouveau cas fournit un artefact fermé déterministe avec deux actions fichier. Aucun prompt envoyé, compte créé ou modèle appelé. |
| Application | Observée. StreamingMessageParser et ActionRunner ont traité les deux actions jusqu'au statut complete. Deux confirmations distinctes, deux écritures, aucune réparation. |
| Relecture | Observée. L’adaptateur de test écrit sur disque. Après les deux actions, readFile de Node vérifie intégralement index.html remplacé et src/filter.js créé. Les premiers essais ont révélé le formatage automatique. La fixture finale en tient compte et conserve l’égalité stricte. Le banc supprime le dossier après essai. |
| Service workspace-agent | HOLD. Échec de collecte sur ERR_MODULE_NOT_FOUND pour @vibecore/workspace-agent/src/app. Aucune assertion du test de service exécutée. |
| Aperçu et interaction | HOLD. Aucun conteneur actif selon docker ps, aucun processus Node ou Bun de service observé. Chromium système présent, cache Playwright standard absent. Aucun lancement ni serveur de substitution. Les valeurs attendues 3 à vide, 2 pour « is », 0 pour « z » puis 3 après effacement restent à observer. |

## Commandes exécutées à la racine

```sh
node_modules/.bin/vitest run app/lib/runtime/action-runner-validation.real.spec.ts -t 'filter counter' --reporter=verbose
node_modules/.bin/vitest run app/lib/runtime/agent-file-write.integration.spec.ts --reporter=verbose
```

Le premier essai ciblé dans sa version finale passe (1 réussi, 11 hors sélection). Le second s’arrête avant les tests. Le parcours depuis l’interface de création jusqu’à l’aperçu reste sans validation intégrée.
