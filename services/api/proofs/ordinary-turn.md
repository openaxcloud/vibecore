# Sauvegarde ordinaire du tour Agent

Base locale vérifiée avant essai et arbre initial propre, révision 5a71e3b75932c6a2473a1a491cdc072688da59ee. Aucun défaut reproduit. Le test se trouve dans `services/api/proofs/ordinary-turn.mts`. Aucun changement produit.

## Résultats du banc local

| Interruption simulée des écritures du client | TestApiStore mémoire | Prisma sur PGlite disque rouvert |
|---|---|---|
| Après la demande, sans réponse partielle | PASS | PASS |
| Après renvoi de la demande avec réponse partielle | PASS | PASS |

Pour chaque cas, inscription locale, projet et conversation fictifs via Fastify inject. Les fonctions demandeAPersister et reponseAPersister fournissent les données des PUT /transcript de api.chat.ts. Le premier GET /messages retrouve une ligne. Dans le scénario partiel, projectAiTranscriptMessages renvoie la question avec le début de réponse. L’identifiant de la question reste le même. En l’absence de nouvelles écritures client, le serveur reçoit une réponse synthétique complète avec reçu. Elle conserve l’identifiant du début de réponse s’il existe. Le GET de reprise, puis celui après resynchronisation du tour complet, retrouvent exactement la question et la réponse, dans cet ordre, avec les mêmes identifiants, textes et reçu terminal lié à la réponse.

## Portée

Les identifiants client sont stables. Pour le disque, seules les opérations syncAiTranscriptMessage et listAiMessages passent par PrismaApiStore. Les tables AiConversation et AiMessage, leur liaison et la colonne du reçu proviennent des migrations 0001 et 0093. Fermeture du client Prisma, du serveur local et de PGlite puis réouverture du même répertoire avant relecture. Les comptes, projets et contrôles de conversation restent sur le banc mémoire.

HOLD pour PostgreSQL autonome, absent du banc. La preuve ne couvre ni redémarrage complet du service ni déconnexion réseau réelle, navigateur ou poursuite de génération. Aucun modèle, dépense, accès externe, mutation de production, PR, fusion ou déploiement. Aucune modification du composeur, de la génération ou des contrôles.

## Journal synthétique

Extrait des quatre lignes de résultat du banc local, sans identifiants de session.

```text
memory immediate PASS: 1 user, 1 complete assistant, stable IDs and receipt after resume and sync
disk immediate PASS: 1 user, 1 complete assistant, stable IDs and receipt after resume and sync
memory partial PASS: 1 user, 1 complete assistant, stable IDs and receipt after resume and sync
disk partial PASS: 1 user, 1 complete assistant, stable IDs and receipt after resume and sync
```

## Reproduction

À la racine du dépôt avec les dépendances locales et Node 24.19.0, utiliser la commande suivante.

```sh
env -i PATH="$PATH" HOME=/tmp NODE_ENV=test node_modules/.bin/tsx --tsconfig tsconfig.json services/api/proofs/ordinary-turn.mts
```

Contrôles effectués lors de la qualification locale — TypeScript strict ciblé avec configuration locale adaptée aux alias du projet, Prettier du test et vérification inverse du patch. Build et lint globaux non exécutés.
