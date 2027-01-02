# Relecture de l’historique et enregistrement de l’IDE

[Audit 53193231879](https://github.com/openaxcloud/vibecore/actions/runs/53193231879). Les journaux des jobs 164723487064 (390), 164723487098 (768), 164723486962 (1024) et 164723487038 (1440) contiennent tous des 412 sur /ide-state. Le journal mobile les montre en anglais et en français. Ces traces ne donnent pas l’ordre des réponses GET et PUT ni les versions échangées. Elles ne suffisent donc pas à attribuer tous les échecs à la course reproduite ici.

## Comparaison locale

Le test de project-chat-scope.spec.ts utilise un faux transport en mémoire qui renvoie 412 si If-Match diffère de la version courante. Une lecture initiale reçoit la version 7. On retarde le retour de la seconde lecture éventuelle, puis on enregistre la largeur 500. Le serveur confirme 8. On met la sélection de local.ts en attente, libère la lecture et vide la file.

| Module projectIdeMemory.ts | GET | If-Match successifs | 412 |
| --- | ---: | --- | ---: |
| main 6df4b33fd6401d8c69c2075796896edd19d70133 | 1 | 7, 8 | 0 |
| PR 02dd8295f8e3f48e5ae2a6d2938774a9c2fe06f8 | 2 | 7, 7, 8 | 1 |
| Candidat dad79dcd6e68fe0f72542d45becfcde9f34a49df | 2 | 7, 8 | 0 |

Modules de référence extraits par git show et exercés séparément dans le banc de la PR. Pour main, la seconde demande reçoit directement le cache, donc le contrôle compte une lecture et ne vérifie pas le contenu d’une réponse retardée. Les assertions sur les deux écritures et le cache final restent les mêmes.

useChatHistory relance la lecture pour une identité liée, même avec un cache chargé. Sur la PR, lireUneFois réinstallait la version 7 et son état après confirmation de 8. Le candidat conserve la relecture. Après contrôle du projet, une réponse plus ancienne que la révision déjà connue pour cette identité et ce périmètre laisse intacts le cache, la base du fil et la version. Les deux écritures restent conditionnelles. Le serveur, le proxy, la gestion des conflits et les assertions de l’audit sont inchangés.

## Vérification ciblée

```sh
node_modules/.bin/vitest run app/lib/persistence/{project-chat-scope,projectIdeMemory,useChatHistory.stale-load,ide-state-proxy.server}.spec.* scripts/index-a-jour.spec.mjs
node_modules/.bin/eslint app/lib/persistence/{project-chat-scope.spec,projectIdeMemory}.ts
node_modules/.bin/prettier --check app/lib/persistence/{project-chat-scope.spec,projectIdeMemory}.ts
```

68 tests réussis dans cinq fichiers, dont conflits réels simulés, conservation du brouillon et isolation des identités. Avertissement i18next dans le banc du hook. ESLint, Prettier et git diff --check réussis. Aucun rejeu navigateur, build complet, appel au réseau applicatif ni relance de CI.
