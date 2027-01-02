# Accueil, attribution de la première discussion et rechargement

Base exacte [b4cd03047](https://github.com/openaxcloud/vibecore/commit/b4cd0304709ac67b311545227b41864b0ea9776b). [Candidat c159321ab](https://github.com/openaxcloud/vibecore/commit/c159321ab17114ed5e7c317f28e1d1157e5b6989). [Sonde de départ](https://github.com/openaxcloud/vibecore/blob/543cb62fc8e7d1a2df8247f34d2ec16b54b4515c/docs/proofs/chat-53193231865/scope.spec.tsx).

Les cinq observations de la sonde d’origine se reproduisent sur la base. Trois des dix premiers contrôles de régression échouent avant correction. Les deux ordres de remontage rejettent la sauvegarde des métadonnées et le rechargement sans chat.id perd le tour local.

## Parcours vérifiés

Le banc jsdom monte le véritable composant ChatConflictRecovery avec useChatHistory et la persistance réelle. Le routeur, le transport et la récupération secondaire sont simulés. Le déclenchement de la création est représenté par la remise des métadonnées, comme dans Chat.client.tsx.

- Le premier test enregistre l’accueil via storeMessageHistory. L’identifiant arrive avant ou après le remontage de l’observateur. Le premier PUT porte l’accueil et le nouvel identifiant. Le second porte aussi la demande. If-Match passe de 1 à 2. Seul un accueil assistant unique, sans discussion préalable, peut suivre la première attribution, avec concordance du message de référence lorsqu’il existe.
- Le hook restitue le tour local plus récent quand le serveur omet chat.id et conserve exactement le début non vide du fil. La clé locale doit être celle du lecteur et le chat doit porter l’identifiant de projet par défaut et la même conversation explicite. Les métadonnées et la référence de fusion restent celles du serveur. Une suppression, un accueil modifié, un fil distinct ou plus récent ne sont pas remplacés par cette reprise.
- Le banc direct reproduit aussi l’attribution sans lecture préalable. Les changements de lecteur, projet, discussion et la présence d’un tour utilisateur en attente ne permettent pas le transfert. Un 412 signalant une autre discussion est refusé après un seul PUT, même sans historique de référence. Dans ce dernier cas, le contrôle ajouté pendant la correction a d’abord observé des promesses résolues malgré le conflit. La vérification des identifiants précède désormais le retour anticipé en l’absence de référence.

## Rejeu local

Depuis la racine du candidat, dépendances déjà installées, sous Bash.

```bash
node_modules/.bin/vitest run app/lib/persistence/{first-conversation.spec.tsx,project-chat-scope.spec.ts,projectIdeMemory.spec.ts,projectIdeMemory.stream.spec.ts,projectIdeMemory.turn-order.spec.ts,useChatHistory.stale-load.spec.tsx,ide-state-proxy.server.spec.ts} app/components/chat/{ChatConflictRecovery.spec.tsx,prompt-receipt.spec.ts} app/lib/hooks/useRattrapageALaReprise.receipt.spec.tsx
node_modules/.bin/eslint app/lib/persistence/{first-conversation.spec.tsx,projectIdeMemory.ts}
```

151 tests réussis dans dix fichiers, dont 18 nouveaux. Avertissement i18next dans useChatHistory.stale-load.spec.tsx. ESLint et git diff --check réussis. Diagnostics syntaxiques et sémantiques TypeScript sans erreur pour les deux fichiers modifiés, avec les options du projet.

Le banc ne vérifie pas le navigateur complet, IndexedDB réel, Stop, la création distante de discussion ou la durabilité côté serveur. Il ne démontre pas la disparition de tous les échecs de l’audit. Aucun changement des assertions E2E ou des anciennes clés, aucun appel applicatif réel ni relance CI.
