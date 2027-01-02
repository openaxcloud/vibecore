# Chat IDE — diagnostic sur 02dd8295

[Base exacte](https://github.com/openaxcloud/vibecore/commit/02dd8295f8e3f48e5ae2a6d2938774a9c2fe06f8) · [Agrégat officiel](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164734551296)

13 variantes Chromium en échec dans les six fichiers demandés. Les journaux des quatre tranches montrent la même assertion au passage initial et aux deux reprises de chaque variante. Les traces réseau citées sont celles de la première reprise. Les archives détaillées 1 et 3 ont pu être lues. Le transfert des archives 2 et 4 a échoué (HTTP 403). Pour celles-ci, le diagnostic repose sur les journaux officiels et le code. Aucune trace brute dans le dépôt.

## [Tranche 1](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164723404121) — 7 variantes

Dans tests/e2e, agent-iphone-wall.spec.ts:151 (320 et 390 FR/EN, 1280 EN) et agent-iphone-patches.spec.ts:169 appelée ligne 302 (390 FR et 320 EN) attendent le bouton de brouillon après envoi. Les deux jeux de données initialisent une clé de session à trois éléments, sans conversation. Les sept traces de l’archive 18423977890 montrent la création de conversation (201), puis les écritures IDE avec son identifiant (200). Chat.client.tsx:681 et 3136 transmet cette nouvelle identité à ChatConflictRecovery.tsx:31–57. Le composant remonte et lit uniquement la clé à quatre éléments de chat-conflict-draft.ts. Sans brouillon dans ce fil, aucun bouton ne s’affiche. Le test local vérifie que l’ancienne copie reste intacte. L’attente du scénario est incompatible avec cette séparation. La géométrie des éléments après ce point reste inconnue.

## [Tranche 2](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164723404127) — 1 variante

manual-agent-transcript-reopen.spec.ts:143 retrouve le message d’accueil mais aucune occurrence de la première demande après Stop et le premier rechargement. Le contrôle de l’accusé retenu puis le second envoi restent hors d’atteinte. Le blocage simulé attend lui-même la réponse du serveur avant de retenir l’accusé.

Deux mécanismes locaux peuvent expliquer ce symptôme. Le rejet de sauvegarde décrit ci-dessous peut empêcher l’écriture initiale. En outre, projectIdeMemory.ts:1052–1073 remplace la partie chat locale par celle du serveur si les identifiants divergent. Le scénario initialise un accueil sans chat.id. useChatHistory.ts:633 et 793 peut ensuite assigner un identifiant local de projet. Avec une conversation identique et un serveur encore sans chat.id, la reproduction écarte le message local plus récent, puis réécrit le cache avec l’accueil seul. Avec les deux identifiants alignés, elle conserve le message. Un historique serveur non vide est prioritaire sur IndexedDB (useChatHistory.ts:253). Le journal seul ne permet pas de choisir entre ces mécanismes ni de conclure à une perte permanente.

## [Tranche 3](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164723404246) — 3 variantes

**Reprise du tour.** recovered-project-turn.spec.ts:149–159 confirme la réponse récupérée à l’écran, puis ne lit que l’accueil avant même de recharger ou renvoyer. Deux faits se cumulent.

1. Le test lit la clé historique par projet. Avec un lecteur identifié, useChatHistory.ts:192 et projectIdeMemory.ts:286–296 utilisent une clé distincte intégrant le lecteur. La reproduction montre qu’une écriture réussie peut laisser l’ancienne clé inchangée.
2. Les deux traces de l’archive 18424345139 signalent aussi un échec de persistance du tour pour conflit de fusion, sans réponse HTTP 412 sur ide-state. Un 409 du transcript apparaît uniquement dans la variante envoi. Chat.client.tsx:1427–1430 affiche le fil après avoir lancé sa sauvegarde sans attendre le résultat. Une correction de la clé de test seule ne démontre donc pas la durabilité du tour.

**Défaut local reproduit.** Une sauvegarde de l’accueil est en attente quand le premier identifiant de conversation est attribué. Le remontage du composant remplace l’observateur. La sauvegarde des métadonnées hérite de la cible précédente. Lors de la vidange, projectIdeMemory.ts:1741–1745 détecte le changement de cible, supprime la sauvegarde et bloque le chat. Le tour suivant, même rattaché à la bonne conversation, est refusé ligne 1131. L’erreur construite ligne 1429 porte le statut 412 sans requête HTTP. La reproduction vérifie zéro appel et un cache réduit à l’accueil. Les traces attestent le rejet mais ne permettent pas d’identifier avec certitude la branche interne prise. Toute correction doit conserver la séparation entre lecteurs et conversations.

**Collage.** queued-prompt-auth-reopen.spec.ts:215, écritures autorisées. Les trois instantanés montrent le champ actif contenant exactement deux copies concaténées et la confirmation de sauvegarde. La vérification du presse-papiers avait réussi. Le scénario colle sans sélectionner ni vider la saisie existante. BaseChat.tsx:7736 conserve le texte à l’envoi et Chat.client.tsx:1285–1306 conditionne son effacement à la réception et à la révision. La cause exacte du maintien du texte avant collage reste ouverte. La trace contient un HTTP 412 antérieur à Stop sur les métadonnées, suivi d’une relecture et d’une écriture 200. Le refus 401 ultérieur est injecté par le test. Le double texte dans le champ ne prouve aucun double envoi.

## [Tranche 4](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164723404131) — 2 variantes

stream-ack.spec.ts:260, FR et EN. Les six tentatives comptent deux réponses HTTP 412 sur les PUT observés, avec If-Match 2 puis 4, pour une seule attendue. Le scénario perd volontairement un accusé après écriture et intercale une modification conditionnelle exclue du comptage. Le contrôle du contenu filtré côté serveur et la présence des versions passent avant l’échec. La vérification des pièces jointes et du rechargement reste à faire. Le second conflit relève de l’analyse HTTP 412 séparée. Le journal ne permet pas d’attribuer l’écriture concurrente. Aucun motif pour élargir le nombre accepté sur cette seule preuve.

## Reproduction hors ligne

Depuis la racine avec les dépendances présentes, sous Node 24, exécuter dans Bash

```bash
node_modules/.bin/vitest run docs/proofs/chat-53193231865 \
  app/lib/persistence/projectIdeMemory.{stream,turn-order}.spec.ts \
  app/components/chat/{ChatConflictRecovery.spec.tsx,prompt-receipt.spec.ts} \
  app/lib/hooks/useRattrapageALaReprise.receipt.spec.tsx
```

67 tests dans six fichiers, dont cinq observations locales dans scope.spec.tsx. Les cas synthétiques exercent le composant et la persistance avec stockage jsdom et transport fictif. Ils caractérisent le comportement de la base, y compris les refus. Ils ne valident ni correctif ni exécution E2E complète. Aucune modification du produit ou des scénarios officiels.
