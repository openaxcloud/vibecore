# Qualification Anthropic sur le gateway partagé

## Composition locale

Base de revue : 56995f6edc8b4d96f855199c456404ad46300529. Le serveur déployé ne construit pas ce parcours. La recette utilise le SDK et le protocole de streaming de l'IDE avec transport captif. Elle ouvre puis édite un fichier synthétique. La migration 001 est réservée à la base de qualification et ne figure pas dans les migrations Prisma de lancement.

1. Sur un banc isolé, appliquer une fois `001-enrollment.sql` avant toute inscription. Vérifier que les deux tables sont vides, que le triplet est unique et qu'une enveloppe de triplet divergent est refusée. Appliquer uniquement au primaire dédié ; une erreur de migration interdit l'inscription. Séparer les droits d'administration du registre, de réservation et de consommation. Aucun rôle runtime ne doit pouvoir supprimer l'inscription ou remettre le compteur à zéro.
2. Avant ouverture du compte, un émetteur d'identité de confiance doit fournir une audience explicite indépendante du registre de budget, avec le compte authentifié. Résoudre projet et organisation via l'API autorisée. Exclure les anciennes sessions ordinaires pour ce compte, y compris pendant la transition d'inscription. Ne jamais tirer l'audience ou l'identité d'un paramètre client. Le web dédié demande désormais GET /projects/:projectId/qualification-audience à l’API. Son authentification de session, le droit projects:write, les coordonnées configurées côté serveur et le registre durable doivent concorder. La réponse est non cachable. Le test traverse le cookie, apiRequest, Fastify et le transport SDK captif. Le magasin des utilisateurs est un TestApiStore et le registre utilise PGlite.
3. Pour isoler une ancienne version, réserver à la recette un émetteur et un magasin de sessions que les origines ordinaires ne reconnaissent pas. Avant émission, vérifier l’absence de sessions ordinaires pour le compte dédié. À la frontière indépendante du déploiement applicatif, autoriser uniquement le POST /api/chat dédié sur les digests qualifiés et le chemin interne du gateway pour son identité de service. Une cible absente ou ancienne doit rendre la recette indisponible. Fermer cette entrée avant tout rollback et examiner les tickets en vol. Cette isolation de routage reste à établir sur le déploiement. Placer `routeQualificationSpend` avant la sélection de réplique sur **chaque entrée de dépense**. Un appel ordinaire exige une audience ordinaire explicite et aucune correspondance dans le registre. Une audience dédiée sans ligne, une correspondance partielle ou une audience absente bloque. L'indisponibilité du primaire suspend aussi le trafic non classifiable sur cette entrée. Ce coût de disponibilité doit être approuvé. Une requête dédiée ne peut viser que l'entrée interne de qualification. HTTP 404, refus, timeout ou perte de configuration terminent la tentative. Aucune reprise via le chat ordinaire.
4. Le web réserve sur le primaire avant chaque requête physique, y compris les continuations. L'enveloppe fixe un montant et un nombre d'appels indépendants (un par défaut, dix-sept au maximum). Le client de service envoie les octets exacts au endpoint interne. Le gateway consomme le ticket sous authentification de service, puis transmet ces octets une seule fois. Aucun retry HTTP, fallback modèle ou dispatch parallèle dans l'adaptateur à fournir. Après résultat inconnu, laisser la réservation ouverte. Ne jamais remettre une enveloppe incertaine en service après un restore du registre : geler l'identité en amont et réconcilier avec une preuve indépendante de consommation fournisseur.
5. Avant tout essai payant : vérifier les digests et routes de toutes les répliques Web/API/gateway et leur comportement avec perte de configuration et rollback ; vérifier également les endpoints de sous-agents, connecteurs et les appels en arrière-plan. Le gateway historique ne peut pas appliquer une règle qu'il ne connaît pas. Le verrou d'entrée doit survivre au rollback des applications et les anciennes routes doivent être inaccessibles à cette identité. Bloquer l'essai si une route ou une autorité indépendante reste inconnue.
6. Pour le workspace dédié, contrôler les noms des secrets projet, envFrom, montages, mutations d'admission, sorties du pod et du navigateur. Le test suit le manifeste jusqu'à l'environnement du terminal et de Vite avec données synthétiques. Le filtre du terminal préserve les variables utilisateur : il ne protège pas d'une clé fournisseur injectée par erreur dans le pod. Aucune lecture de valeur réelle n'est requise.
7. Avant comparaison avec #1114 et le futur patch runtime, conserver les règles du refus HTTP 402 et du maximum de 50 étapes de fallback du lot runtime séparé. Refaire ses tests propres sur l'arbre combiné ; ce patch ne contient pas ces corrections. Vérifier le gel externe et les requêtes déjà en vol avant rollback. Maintenir l'inscription durable même si les enveloppes sont retirées. Aucun montant réel autorisé par cette recette.

## Rejouer sans fournisseur

Le modèle `docs/qualification.env.example` documente les sept paramètres réservés au banc isolé. Sur les services ordinaires, laisser le rôle absent. Une valeur vide ou un rôle incohérent entraîne un refus.

Depuis la racine avec les dépendances du lockfile :

    pnpm exec vitest run anthropic-qualification.integration.spec.ts app/routes/qualification-egress.spec.ts packages/k8s-client/src/index.spec.ts
    (cd services/api && pnpm exec vitest run src/tests/ai-gateway-routes.spec.ts)
    (cd services/ai-gateway && pnpm exec vitest run src/app.spec.ts src/qualification-gateway.spec.ts)
    (cd services/workspace-agent && pnpm exec vitest run src/qualification-child-env.spec.ts)
    pnpm exec vitest run scripts/qa/anthropic-qualification/{ceiling,gateway-ticket}.test.mjs
    pnpm typecheck
    pnpm run i18n:check

PGlite exécute la migration et le registre par défaut. Le mode optionnel `VIBECORE_QUALIFICATION_LOCAL_PG16=1` exige PostgreSQL 16 installé localement et démarre uniquement le cluster jetable de la fixture sur socket privé. Il ne lit aucun DSN existant. L'absence de PostgreSQL doit arrêter ce mode. L'exercice captif ne mesure ni facturation réelle, ni egress déployé, ni RPO/RTO. En l'absence de frontière complète, demander un plafond fournisseur indépendant vérifiable couvrant les appels en vol ; aucune valeur de plafond fournisseur n'est attestée ici.

## Session dédiée et décision de déploiement

L'API de recette peut échanger sa session de démarrage authentifiée contre une session dédiée (POST sur le projet, suffixe /qualification-session). Son audience, son organisation, son projet et son enveloppe viennent du serveur. Sa validité est limitée au minimum entre 120 secondes et la fin de l'enveloppe. Réserver la clé de signature Ed25519 à cet émetteur et distribuer uniquement la clé publique au backend dédié. La clé et la session de démarrage doivent rester hors du navigateur de qualification, du workspace, du terminal et des tâches de fond. L'adaptateur signé refuse les cookies. Le chat retire l'autorisation avant le traitement du prompt. Le ticket du gateway reste à usage unique.

Le chart offre un Service interne désactivé par défaut. Avant de lui attribuer un ReplicaSet, vérifier les imageID de chaque conteneur, les owners du ReplicaSet, son rôle dédié, les endpoints et leur capacité disponible. Un pod-template-hash sert à sélectionner des pods et ne constitue pas une attestation de leur image. Le chart n'installe ni route publique, ni pod, ni clé. Les règles ordinaires de session affinity ne garantissent pas une version.

**Serveur et fermeture.** Le web démarre par défaut sur son port ordinaire et refuse les sessions dédiées. Seul le rôle serveur `VIBECORE_WEB_ROLE=signed-qualification` écoute sur 3187, avec la route exacte `POST /internal/qualification/chat`, puis transmet le contexte signé au gestionnaire React Router de la construction. Le Service ClusterIP doit cibler ce port numérique et rester hors de tout Ingress public. L'ancien processus web sur 3000 ne peut recevoir le trafic du Service à travers son port ordinaire.

Le répertoire serveur en lecture seule `/run/vibecore/qualification` fournit `release.json` (digest, compte, organisation, projet, run, expiration Unix en millisecondes), `session-public.pem`, `registry-dsn`, `gateway-url` et `gateway-token`. Le gestionnaire compare le digest et l'hôte à `QUALIFICATION_IMAGE_DIGEST` et `QUALIFICATION_GATEWAY_HOST`, exige TLS interne sans redirection, vérifie le feu vert à la réception et juste avant chaque envoi. Sur changement de configuration, fermer, drainer et redémarrer le processus. Pour le manager, configurer ensemble `QUALIFICATION_WORKSPACE_PROJECT` et `QUALIFICATION_WORKSPACE_ORGANIZATION` sur chaque réplique concernée. Une variable projet additionnelle, une référence secrète utilisateur ou une injection de stockage fait refuser ce workspace avant création. Valider séparément image, PVC et mutations d'admission.

**Prérequis d'exploitation.** Un contrôleur ou opérateur autorisé doit vérifier les imageID et endpoints réellement observés (web, gateway et manager), l'autorité TLS, la configuration des identités et le périmètre du registre avant de fournir le feu vert. Un digest déclaré dans un fichier ne constitue pas cette observation. Fermer le feu vert, vérifier sa prise en compte sur chaque réplique, drainer les appels déjà admis et conserver les tickets inconnus avant retrait du Service ou rollback. Le processus historique /api/chat n'impose pas la nouvelle audience. Son refus sur /auth/me ne suffit pas à établir le refus sur ses surfaces de dépense. Exiger une frontière indépendante des rollbacks, qui refuse la qualification sur toute origine ordinaire avant sélection du backend. Vérifier également que le compte ne peut obtenir une session ordinaire auprès d'un ancien émetteur et que les sources d'identité et secrets montés sont séparés. Une réplique manquante ou une cible ambiguë doit rendre le test indisponible. Avant un rollback, fermer la route dédiée, constater zéro nouvelle admission, rapprocher les tickets en vol, puis retirer le backend du routage. Conserver les réservations de résultat inconnu. Ne pas lancer d'appel payant tant que ces conditions sont ouvertes.

Pour reproduire le contrôle inter-processus, préparer un checkout propre de 56995f6edc8b4d96f855199c456404ad46300529 avec ses dépendances verrouillées, puis depuis le candidat :

    QUALIFICATION_LEGACY_CHECKOUT=/chemin/checkout-historique pnpm exec vitest run anthropic-qualification.integration.spec.ts app/routes/qualification-egress.spec.ts

La vérification optionnelle exécute l'API historique dans un second processus Node. Elle transmet le jeton synthétique sur stdin, vérifie le statut de /auth/me et ferme Fastify. Le chat historique et le routage inter-répliques ne sont pas exécutés par ce contrôle.

Recette HTTP locale dans les processus Express du build :

    pnpm run build
    QUALIFICATION_OLD_SERVER=/chemin/ancien/server.mjs QUALIFICATION_OLD_BUILD=/chemin/ancien/build/server/index.js node scripts/qa/anthropic-qualification/express-rehearsal.mjs

PostgreSQL est remplacé par PGlite. La sortie réseau des appels fournisseur est remplacée par un compteur après réservation et une perte de réponse. Le port 3188 héberge le web ordinaire pendant cette recette.

### Démarrage API et gateway

Le mode ordinaire s'applique lorsque `VIBECORE_QUALIFICATION_ROLE` est absent. Pour un émetteur privé, le point d'entrée API accepte uniquement le rôle `issuer` et écoute sur 3189. Il réutilise l'authentification de session et les permissions du projet sans lancer les initialisations ou ordonnanceurs de l'API ordinaire. Son dossier monté contient uniquement le feu vert de sa propre image, le DSN du registre et `session-private.pem`. Le web reçoit uniquement la clé publique.

Le point d'entrée du gateway accepte le rôle `gateway` et écoute sur 127.0.0.1:3190 derrière la terminaison TLS privée à vérifier. Ses fichiers propres sont le feu vert de son image, le DSN, `gateway-token` et `provider-token`. L'identité web → gateway commence par `vqgw1.` suivi de 32 octets aléatoires en hexadécimal. Elle est réservée à la route interne et au quadruplet compte, organisation, projet et enveloppe. Une configuration contenant aussi les identifiants de service ordinaires ferme le démarrage dédié. Le registre doit confirmer le ticket unique avant l'envoi. Le transport n'effectue aucune reprise après une réponse perdue. Le retrait ou changement du feu vert arrête les prochaines admissions et transmissions. Pendant une rotation, fermer et drainer les appels en vol avant de changer les montages.

Lancer `node scripts/qa/anthropic-qualification/services-rehearsal.mjs` après construction du web. Pour tester le rollback du gateway historique, fournir `QUALIFICATION_OLD_GATEWAY` pointant vers son server.ts dans un checkout avec dépendances locales. La recette lance les trois points d'entrée Node, utilise TestApiStore pour les sessions synthétiques, PGlite pour le registre partagé, une redirection de test strictement loopback pour la liaison web → gateway et une interception avant tout trafic fournisseur. Aucun résultat de ce test n'atteste le TLS, les ACL ou les endpoints d'un cluster.

### Recette locale d’un envoi lié à une session

La migration additive `002-bound-send.sql` concerne uniquement le registre dédié. L’option du constructeur API `qualificationBoundSend` et l’option du lecteur `dedicatedSession.boundSend` sont absentes du démarrage déployé. La réservation exige une enveloppe mono-appel préinscrite, une décision de quota sur la session authentifiée et l’empreinte du permis de cette session. Une réponse perdue après émission consomme le droit d’émission. Une réponse transport incertaine laisse la réservation maximale immobilisée. La mesure du flux terminé est conservée à part. Le portefeuille commercial actif provoque un refus jusqu’à qualification d’un règlement sur la réservation commerciale exacte.

Avant toute activation, qualifier PostgreSQL 16 avec deux connexions indépendantes et les rôles réels, y compris les droits de colonnes et l’impossibilité de réarmer un permis. Exiger l’attestation indépendante de l’isolement des anciennes répliques et du transport physique. Pour revenir en arrière, fermer l’entrée dédiée, retirer les émetteurs et consommateurs de cette génération et vérifier les réservations en attente. Conserver les lignes et les colonnes pour investigation. Une réservation indéterminée interdit de rouvrir son enveloppe.

### Portefeuille commercial et reprise — activation bloquée

Le montant maximal du fournisseur et le prix en crédits du client sont distincts. Le registre conserve désormais les compteurs d’entrée et de sortie acceptés à la fin du flux, dans la transaction qui atteste son règlement technique. Un ancien agrégat seul ne permet pas de reconstituer ces compteurs. Le débit commercial doit utiliser les règles existantes de prix, de marge et de priorité des packs. La seule réponse admise avec portefeuille commercial actif reste 402.

Le témoin isolé ci-dessous appelle le véritable service de débit. Avec 100 cents disponibles et 100 cents retenus par le premier appel, le deuxième checkpoint peut encore débiter 100 cents. De plus, le balayage de CreditReservation expire les lignes HELD sans connaître le ticket de transport, et completeAgentCheckpoint puis debitCredits sont deux transactions distinctes. Réappeler settleCheckpoint sur une réponse perdue ne constitue pas une réconciliation.

| Rôle | Preuve et opérations requises avant activation |
| --- | --- |
| API authentifiée | Vérifier acteur, session, organisation, projet, quota et enveloppe. Demander une seule retenue au portefeuille avec une clé d’opération stable. |
| Propriétaire du portefeuille | En une transaction, protéger les fonds de tous les autres débits, enregistrer réservation et opération unique. Répondre aux répétitions par relecture de la même opération. Appliquer la tarification existante et les priorités des packs. |
| Registre dédié | Enregistrer la référence immuable du hold avant de rendre le permis consommable. Distinguer jamais envoyé, envoyé sans résultat et usage complet. Ne jamais effacer les compteurs d’envoi. |
| Gateway | Consommer une fois le ticket lié au corps exact et au permis. Aucun accès au portefeuille. |
| Réconciliateur | Après crash, lire les deux autorités sur leurs primaires. Une preuve durable de fermeture avant envoi peut justifier une libération de la retenue exacte. Un appel consommé sans usage terminal reste immobilisé. Une mesure complète autorise un règlement unique lié au checkpoint et au débit de ledger dans la même transaction commerciale. |

Ordre de qualification : corriger ou isoler la garde commerciale au point de débit, tester le balayage avec une ancienne réplique, puis prouver réservation, liaison et règlement en interrompant chaque frontière SQL. Rollback : fermer l’émission et la consommation avant retour d’une ancienne version, réconcilier les deux registres, conserver les lignes incertaines. Aucune expiration temporelle seule ne vaut preuve de non-envoi.

Sur service CI PG16 jetable migré, avec la cible exacte admise par validateCiDatabaseTarget, le contrôle commercial distinct s’exécute par `node --import tsx scripts/qa/anthropic-qualification/wallet-isolation.ts --ci-pg16`. Sur le parent 93a44f7f, ce témoin échoue avec 100 cents dépensés. Le candidat qualification/wallet-atomic exige zéro. Son mode `--memory` utilise TestApiStore. Pour les transitions de registre et le vrai handler, utiliser `VIBECORE_QUALIFICATION_CI_PG16=1 pnpm exec vitest run anthropic-qualification.integration.spec.ts --maxWorkers=1` dans ce même environnement. Aucun de ces contrôles ne nécessite de clé fournisseur.

Pour plusieurs tours : une enveloppe parent par session consentie, un enfant idempotent par envoi physique, et une réservation pessimiste atomique du solde restant avant chaque continuation, sous-agent ou outil payant. L’usage attesté rend disponible l’excédent uniquement après règlement. Un enfant incertain conserve son maximum. Un outil sans coût maximal attesté est refusé. Ce modèle reste une proposition.

### Candidat local — protection des retenues au débit

Le débit indépendant verrouille la ligne CreditWallet, calcule le montant disponible après les retenues, puis enregistre le delta exact du ledger et celui du solde dans une seule transaction. Un ajustement ou une expiration qui entamerait une retenue échoue intégralement. L’ordonnanceur doit réconcilier ces refus avant de considérer un renouvellement de crédits terminé.

L’adaptateur de qualification réserve sur le solde du portefeuille, avec un identifiant dérivé du permis et une empreinte de son périmètre complet. Avant envoi, une seule transition vers IN_FLIGHT est autorisée. Un crash après cette transition immobilise la retenue même après l’expiration ; la date ne permet aucune déduction sur l’envoi. Le réconciliateur lit les compteurs terminaux sur le primaire du registre. Le débit du montant exact, la libération du maximum réservé et le reçu de ledger sont atomiques. Une nouvelle lecture du même reçu est idempotente. Ces fonctions internes ne sont pas branchées sur un endpoint actif.

Qualification native sur le service CI jetable migré : exécuter wallet-isolation.ts --ci-pg16 (deux clients Prisma), puis wallet-settlement.ts --ci-pg16 (deux sessions dans un nouveau schéma). La variante locale du deuxième test utilise PGlite. Avant tout raccord commercial, vérifier aussi les droits des trois rôles, la priorité des packs/quotas et du checkpoint, et la réconciliation de chaque frontière entre registres. Ne pas activer pendant un déploiement mixte : un ancien écrivain ignore heldCents au débit. Pour un rollback, fermer les nouvelles admissions et drainer les écrivains. Avec une réservation IN_FLIGHT sans reçu, conserver le nouveau débit protégé, garder la retenue et bloquer le retour des anciens écrivains. Aucune migration destructive ni remise à zéro.

### Règlement avec packs et checkpoint (local, OFF)

La retenue mono-appel doit être entièrement couverte par le portefeuille à l'admission. À la réception d’un usage terminal, le règlement réutilise le catalogue et la règle de marge existants. Il verrouille les packs utilisables, applique leur ordre d’expiration, puis débite uniquement le reste du solde. Le checkpoint Lite et son ledger lié, le détail des prélèvements sur les packs et la libération de la retenue sont engagés ensemble. Un checkpoint préexistant sans règlement correspondant provoque un refus et un rollback. Un permis dont le registre primaire atteste durablement la fermeture avant envoi peut libérer la retenue sans mouvement de consommation. Une réponse manquante seule ne la libère jamais.

Avant toute PR de livraison : les deux recettes du nouveau contrôle PG16 doivent réussir sur deux connexions distinctes. Maintenir le refus commercial du handler tant que l’autorité d’émission, la coexistence avec les écrivains de packs et la réconciliation entre les deux bases ne sont pas qualifiées. Préserver les retenues incertaines pendant un rollback.

### Émission et chat commercial sur transport captif uniquement

Les constructeurs du test injectent le portefeuille captif dans l'émetteur et dans le handler. Aucun bootstrap déployé ne le fournit. L'audience dédiée et la marge signée lient le permis à ce mode. L'émetteur vérifie la session, les droits, les quotas et l'enveloppe avant de renvoyer le permis dont la retenue commerciale a réussi. Un manque de fonds renvoie 402 ; une preuve ou un mode indisponible renvoie 503. Une panne après affectation de l'empreinte au registre peut consommer le droit d'émission sans rendre le permis au client. Ne jamais réinitialiser ce droit pour réessayer.

Le handler vérifie la retenue exacte avant le flux et l'arme avant la réservation du ticket physique. Seul le reçu terminal complet débite le portefeuille ; le chemin ordinaire de comptabilisation du chat ne reçoit pas ce tour captif. Après une réponse perdue, le maximum reste retenu. L'opérateur du banc ne libère une retenue armée qu'après lecture de l'attestation durable de non-envoi sur le registre primaire. Une terminaison technique acquise avec règlement commercial indisponible exige une réconciliation sur le même reçu, sans renvoyer le prompt.

Recettes locales : `pnpm exec vitest run --maxWorkers=1 anthropic-qualification.integration.spec.ts packages/billing/src`, puis `node --import tsx scripts/qa/anthropic-qualification/wallet-isolation.ts --memory` et `node --import tsx scripts/qa/anthropic-qualification/wallet-settlement.ts --pglite`. Pour la prochaine PR, exiger les deux contrôles PG16 sur connexions distinctes déjà déclarés dans ci.yml, puis la matrice de privilèges avec les rôles effectivement prévus. Les tests de chat utilisent un portefeuille PGlite distinct et un fournisseur captif. Garder le pilote OFF dans l'attente de la qualification native, du transport TLS et de l'identité fournisseur.

### Native SQL role gate (qualification only, HOLD)

The disposable PG16 CI job runs wallet-isolation.ts, wallet-settlement.ts, and
wallet-role-boundary.ts in that order. Each must exit zero and emit its exact
success receipt. Only fixture setup connects as the CI owner. Separate random
LOGINs run the business operations. The fixture roles last until the disposable
CI database service is destroyed. Never run this recipe against a shared server.

Keep admissions closed. Apply 004-gateway-receipt.sql after 001–003 to a fresh
dedicated registry. It aborts if any bound permit already exists. Preserve the
old registry and holds for reconciliation. No receipt is backfilled.
Install the exact column grants exercised by wallet-role-boundary.ts using five
distinct non-owner identities without inherited/table-wide grants. Keep enrollment
and schema ownership outside all five. The web freezes the dispatch digest at
issuance. The gateway alone can set consumed_digest; its separate confirmation
connection writes the checked terminal counters. The settlement reader can only
read the registry. Refuse any dropped, replaced or old permit; a lost provider
reply leaves consumption recorded and the commercial hold in place.

The normal gateway bootstrap supplies no confirmation connection. A bound request
therefore stops before ticket consumption or provider dispatch. Do not enable it.
Require native PG16 LOGIN/PID and privilege checks, identity/TLS qualification
and removal of every old writer before any separate activation decision.
For rollback close admissions, drain and reconcile; preserve uncertain holds
and all rows, constraints, triggers and grants. Never return a live bound registry
to a gateway that clears ticket_digest. The PGlite role test uses SET ROLE on one
backend and cannot emit the native CI receipt.
