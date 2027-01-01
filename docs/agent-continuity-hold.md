# Continuité de l’Agent — HOLD

Base `5a71e3b75932c6a2473a1a491cdc072688da59ee`. Aucun changement du serveur ou du client. La fermeture de l’onglet peut toujours interrompre le travail. Aucun fichier de l’application fictive n’est écrit.

## Pourquoi conserver le comportement actuel

- `app/components/chat/Chat.client.tsx:954,1584–1602` utilise /api/chat et appelle stop() pour l’arrêt volontaire. La suppression locale du tour et la sauvegarde éventuelle du prompt annulé ne commandent pas un producteur serveur indépendant.
- `app/routes/api.chat.ts:315–320,733,826,1576,2516,2724` traite l’abandon de la requête comme une déconnexion. Ce signal commande aussi le nettoyage, les sous-agents et la chaîne bornée. Même en isolant un seul signal, `app/lib/.server/llm/chaine-de-generation.ts` propage encore cancel au lecteur source. Détacher globalement la requête ferait perdre le moyen actuel de stopper la génération.
- Dans `services/ai-gateway/src/app.ts:415–434`, la fermeture interrompt aussi le flux des spécialistes. Dans `agent-executor.ts:810,936,960–980`, l’identifiant est créé pendant l’exécution et l’enregistrement arrive après la collecte des résultats. Cela ne réserve pas le tour ordinaire avant lancement.
- `services/worker/src/index.ts:525,545,603` instancie workspace-jobs, enterprise-jobs et deploy-jobs. Aucun propriétaire durable du tour de chat identifié. Relire des événements ne fait pas avancer la génération. Le rejeu conditionnel du prompt côté client (Chat.client.tsx:1999–2069) pourrait lancer un second travail.
- `app/lib/stores/workbench.ts:4165` appelle writeAcceptedAgentFile qui utilise runtime.writeFile (`app/lib/runtime/agent-file-write.ts:42`). Produire une réponse ne garantit ni application ni persistance des fichiers.

## Proposition bornée avant toute activation

1. Réserver atomiquement un tour après les contrôles existants, avec unicité sur organisation, utilisateur, projet, conversation et identifiant stable du tour. Associer un identifiant serveur et une empreinte du contenu. Retourner le même état sur répétition identique et refuser un contenu différent sous la même clé. Une seule admission et une seule comptabilisation. Vérifier les droits sur chaque opération.
2. Confier le flux à un consommateur serveur propriétaire du tour, indépendant des abonnés. Persister état, échéance initiale, progression numérotée et résultat borné. Garantir un seul propriétaire actif par acquisition atomique et version. Après perte du propriétaire sans point de reprise fiable, signaler une interruption et interdire une relance implicite. Conserver quotas, délais et nettoyage.
3. Fournir lecture par identifiant et curseur, puis arrêt explicite idempotent avec accusé de réception. Sérialiser arrêt et fin, ignorer les résultats tardifs, propager l’arrêt aux opérations en cours. Fermer un lecteur détache uniquement cet abonné. Au retour, retrouver le tour avant tout rejeu du prompt. Garder le chemin actuel tant que l’arrêt indépendant manque.
4. Limiter le premier essai à une page fictive et un producteur déterministe. Vérifier séparément deux admissions simultanées, interruption du propriétaire, échéance, arrêt pendant génération et reprise après fermeture. Garder la livraison des fichiers en attente du client et de ses validations habituelles. Exiger une confirmation du runtime avant de déclarer les fichiers appliqués. Toute écriture autonome est hors périmètre.

## Preuve locale

Depuis la racine avec Node 24, exécuter `node --test --test-reporter=tap tests/agent-continuity/contract.mts`.

Le premier test passe le signal de requête au vrai suivi de chaîne comme la route. Les trois autres utilisent ce même suivi avec un signal d’arrêt indépendant dans une fixture locale à projet et contenu fixes. La progression est pilotée manuellement. L’unicité vaut pour les appels successifs dans la même instance. Aucun test de route, concurrence distribuée, redémarrage, modèle, réseau, disque applicatif ou navigateur. La validation complète du dépôt reste ouverte.
