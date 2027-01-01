# Continuer un tour de génération après fermeture de l’écran

Proposition pour revue sur `openaxcloud/vibecore`, main `6df4b33fd6401d8c69c2075796896edd19d70133`. Conception seule. Les constats sur la fermeture HTTP, la relecture des événements et l’application côté client sont les prémisses fournies. Aucun diagnostic rejoué.

## Décision proposée

Le serveur prend en charge un tour ordinaire dès la validation transactionnelle de la demande. Le navigateur peut disparaître avant même de recevoir l’accusé. Un processus de traitement indépendant de la connexion produit la réponse et enregistre les résultats. Zéro, un ou plusieurs lecteurs peuvent suivre le même tour. Stop vise le tour, y compris après rechargement. Un redémarrage du processus ne garantit pas la continuation d’un appel déjà parti.

Premier périmètre vérifiable après revue, en local uniquement, avec une application fictive « Carnet » et deux fichiers texte fixes. Un seul tour demandé, sans outil, commande, compte, sous-agent, modèle, réseau externe, publication ou démarrage d’espace. Les parcours explicites, qualification, tâches planifiées et déploiements restent indépendants. Aucune modification des autorisations, plafonds ou configurations. Ne pas activer le parcours réel dans ce lot.

## Points d’ancrage vérifiés à cette révision

| Source et interface | Usage et limite |
| --- | --- |
| `app/routes/api.chat.ts` lignes 433–446, 657, 733, 1115–1159, 2160–2202 et `app/lib/.server/persistance-reponse.ts` | Conserver le message utilisateur identifié par clientMessageId, l’identifiant stable de réponse, le reçu terminal et les compteurs cumulés. Générer l’identifiant assistant une fois à l’admission. L’upsert de message seul ne protège ni l’appel ni le coût. |
| `app/lib/chat/rattrapage-reprise.ts`, `app/lib/runtime/stream-terminal.ts` | Réutiliser la lecture de conversation et le verdict persistant pour restaurer l’affichage. Pour un tour durable, neutraliser les effets du rejeu côté éditeur. |
| `services/api/src/deploy-queue.ts` lignes 98–114, `services/worker/src/index.ts` lignes 525–625 | BullMQ fournit déjà un producteur avec jobId stable et des consommateurs séparés. Les trois essais de deploy.build et la concurrence de déploiement par défaut de quatre sont spécifiques à ce métier. Aucun routage de chat dans ces files. |
| `services/api/src/scheduled-tasks-repository.ts` lignes 113–121 et 202, `database-restore-work-admission.ts` du même répertoire lignes 24–48 et 150–159 | PostgresScheduledTaskRepository.claimTick illustre la prise conditionnelle. PrismaRestoreWorkAdmission illustre le verrouillage transactionnel et le ticket. Réutiliser les principes. Les types WORKFLOW et DEPLOYMENT et les tickets de restauration gardent leur sens actuel. |
| `services/ai-gateway/src/agent-run-persistence.ts` lignes 5–78 et `app.ts` du même répertoire lignes 33–69, 364–434 | AgentRunPersistence.recordRun conserve les résultats spécialisés. La limite par défaut de 30 demandes par minute par clé concerne ces routes. Ce stockage et ce débit ne constituent ni une file de chat ni un plafond de tours simultanés. |
| `services/api/src/app.ts` lignes 5143–5164, 25768 et `bolt-file-actions.ts` | boltFileActionsFromContent extrait les propositions. Quand fileAuthority vaut workspace, le manifeste ne se déduit pas du chat. Respecter cette séparation. |

## Un seul support durable pour le premier lot

Proposer une table PostgreSQL de tours servant aussi de file, avec consommation par un processus dédié dans le cadre du worker existant. Une transaction suffit pour rendre un tour visible. Pas de double écriture base puis Redis. Si BullMQ devient utile, n’y envoyer qu’un identifiant depuis une boîte d’envoi transactionnelle, avec le même contrôle de prise en base. Le traitement du chat doit être extrait de la route via des interfaces étroites. Ne jamais sérialiser Request, cookie, jeton, clé, fonction ou client fournisseur.

1. **Admettre.** Sous les contrôles actuels de session, projet, organisation et conversation, dériver le périmètre côté serveur. Exiger un clientMessageId stable conservé avant envoi. Clé unique (organisation, projet, conversation, auteur, clientMessageId). Comparer l’empreinte canonique de la demande, des options et de la révision de départ. Même clé et contenu identique renvoient le même tour même terminal. Contenu différent donne un conflit. Ne pas inclure les paramètres recalculés au moment de la reprise dans l’empreinte. Écrire ensemble message, référence d’entrée immuable, tour, identifiant assistant et événement initial. En cas de réponse perdue, retrouver le tour par la clé ou la conversation autorisée. Un échec avant validation ne promet aucun travail.
2. **Prendre.** Champs proposés en plus des identifiants et de l’empreinte : état, version, propriétaire du bail, génération du bail, expiration, échéance absolue, dernier numéro, instant de Stop, phase de l’appel, réservation, usage et référence de résultat. Prise courte par verrou avec SKIP LOCKED et transition conditionnelle. Aucun verrou maintenu pendant la génération. Le consommateur renouvelle le bail selon l’horloge de la base. Chaque mutation vérifie propriétaire, génération, validité du bail, état et échéance. À perte du bail, couper le producteur local. Un ancien propriétaire ne peut plus écrire.
3. **Exécuter.** Vérifier de nouveau les droits applicables, la révision, les quotas et la capacité avant tout effet. Utiliser le contexte serveur autorisé existant. Si aucun chemin équivalent sans session stockée n’est disponible, rester au simulateur. Persister l’intention avant l’appel puis le résultat avant toute finalisation. Une reprise peut reprendre une entrée sans intention ou finaliser un résultat complet. Une intention sans résultat certain passe en rapprochement sans nouvel appel. Conserver les compteurs, l’échéance et les identifiants sur toute reprise.
4. **Terminer.** Une transaction conditionnelle publie le résultat validé, le reçu du message assistant et l’unique événement terminal avec l’état correspondant. Si ces écritures traversent plusieurs services, attendre les reçus durables et rejouer seulement les opérations munies d’une clé idempotente. Ne jamais annoncer un succès sur une simple fin de flux.

### Transitions et arbitrage

| Origine | Action atomique | Suite |
| --- | --- | --- |
| queued | Prise valide | running |
| queued | Stop avant prise | cancelled sans appel |
| running | Résultat complet enregistré | finalizing |
| running ou finalizing | Stop avant publication | cancel_requested, publication interdite |
| cancel_requested | Arrêt confirmé ou bail révoqué et effets rapprochés | cancelled |
| finalizing | Publication validée si Stop absent | succeeded |
| actif | Délai dépassé ou erreur certaine | arrêt du producteur puis timed_out ou failed |
| actif | Appel ou écriture d’issue inconnue | reconciliation_required, aucun redémarrage automatique |

Les états terminaux sont immuables. Le rapprochement ne permet que la résolution sur preuve durable, en respectant tout Stop mémorisé. Lors d’une course, le premier commit entre Stop et publication fait foi. Un Stop tardif renvoie l’état acquis. Stop répété ne duplique ni événement ni règlement. Aucun effacement du travail déjà consommé.

### Transport

Prévoir trois opérations applicatives authentifiées, soumettre, suivre depuis un curseur et arrêter par identifiant. La fermeture HTTP libère uniquement lecteur, temporisateurs et abonnement. Le bouton Stop envoie une requête distincte, attend la confirmation durable et peut la répéter après perte d’accusé. En cas de réseau absent, afficher « arrêt non confirmé ». Le worker observe le marqueur persistant au renouvellement et avant chaque étape, avec notification facultative pour accélérer. Son AbortController privé combine Stop, expiration, perte du bail et échéance. Tester une latence maximale d’un intervalle de surveillance plus le délai d’acquittement du simulateur.

Conserver le contrat de relecture existant. Garantir une séquence strictement croissante par tour avec unicité (tour, séquence), écriture avant diffusion, fragments regroupés et bornés. Lire par pages après le dernier événement appliqué, puis relire la même source à chaque réveil ou interrogation périodique. Une notification perdue ne crée aucun trou. Ignorer les doublons et reprendre au dernier numéro contigu en cas de saut. Si le curseur est purgé, fournir l’instantané cohérent et son numéro avant les événements suivants. Retour après fin : rendre le reçu et la révision sans relancer le producteur. Conserver les politiques de rétention et de visibilité existantes.

### Fichiers et preuve de livraison

Dans le banc local, seul un adaptateur mémoire accepte les deux chemins texte prévus, après validation du lot complet. La clé (tour, révision de base, empreinte du lot) protège la publication atomique. Même clé déjà appliquée renvoie le reçu existant. Une modification concurrente bloque tout écrasement. Les fragments incomplets et les actions autres que fichier ne sont jamais exécutés. Le lecteur affiche le manifeste confirmé et recharge la révision, sans déclencher les actions du parseur sur le rejeu.

Pour une intégration ultérieure, exiger la même autorité d’écriture, les mêmes validations de chemins, verrous, imports du lot et droits que le parcours normal. Sans publication conditionnelle et reçu vérifiable de l’espace, conserver « réponse prête, fichiers en attente » et interdire le statut livré. Ne pas déduire une écriture d’un texte généré. Aucun lancement de commande pour compenser.

## Coût et concurrence à préserver

- `app/lib/.server/llm/constants.ts` lignes 6, 75 et 95 et `api.chat.ts` lignes 468, 683, 733, 847–871, 1971 définissent MAX_TOKENS à 128000, au plus huit continuations après le premier segment, un garde-fou de chaîne de 9 × 240 s soit 36 minutes et un réglage de 1 à 50 étapes pour le chemin ordinaire. Les bornes plus restrictives du modèle ou du plan restent applicables. Aucun compteur remis à zéro par reconnexion. Le garde-fou de chaîne ne garantit pas neuf appels ni un temps de réponse.
- `services/api/src/app.ts` lignes 31435–31579 contrôle ai.messages, ai.inputTokens, les limites effectives du plan et les dérogations, ainsi que le plafond utilisateur et la réservation conditionnés par BILLING_CREDITS_ENABLED. Conserver aussi la politique BYOK. Vérifier une seule fois les effets d’admission par clé, y compris face à deux consommateurs. Distinguer validation sans effet et réservation. Ne pas rappeler aveuglément check-quota pour une reprise.
- `services/api/src/store.ts` lignes 2776–2789 et `prisma-store.ts` lignes 5975–6062 exposent reserveCredits, releaseCreditReservation, settleCreditReservation et releaseExpiredCreditReservations. Lier la prise de réservation au tour dans une opération atomique ou idempotente. À annulation avant dépense, libérer une seule fois. Après dépense, comptabiliser l’usage cumulé connu même si Stop intervient. Usage incertain : rapprocher sans refacturer ni présumer un coût nul.
- **Condition avant usage réel.** L’API renvoie reservationId, mais `app/lib/.server/ai-usage.ts` ne le transporte pas dans ce chemin. `services/api/src/app.ts` lignes 32170–32194 enregistre le coût avant le règlement conditionnel. Le règlement unique ne déduplique donc pas automatiquement le coût. Exiger une clé de comptabilisation unique par tour et poste, commune au grand livre et aux compteurs, avec preuve de règlement. La réservation expire en 15 minutes (ligne 4225), avant la borne de chaîne. Ne pas prolonger ce délai ni créer une nouvelle réservation à la reprise. Tester l’expiration, suspendre toute nouvelle dépense sans couverture et soumettre la politique des tours longs à revue. De même, un contrôle de quota indisponible peut laisser passer le chat actuel (`api.chat.ts` lignes 960–963). Ne pas en déduire une autorisation de travail différé.
- Aucun plafond global chiffré de concurrence du chat ordinaire établi par ces interfaces. Conserver les contrôles existants, y compris l’admission d’espace si applicable. La prise exclusive par tour ne protège pas de plusieurs tours distincts. Avant activation, démontrer le partage de capacité avec le chemin interactif et l’absence de double admission interprocessus. À défaut rester local. Simuler une capacité d’une place pour tester la contention, sans en faire une limite produit.

## Plan de mise en œuvre après accord

1. Définir les contrats de dépôt de tours, générateur injectable, journal, horloge, usage et publication. Écrire les tests de transitions avant tout branchement. Vérifier les invariants sur dépôt mémoire puis sur PostgreSQL local isolé avec deux connexions et données fictives.
2. Relier admission, prise, bail, arrêt et finalisation au faux générateur uniquement. Examiner les transactions de réservation et de clôture. Refuser dans le banc toute sortie réseau, tout lancement de processus et tout fournisseur réel.
3. Relier le lecteur de test à la conversation et au reçu. Vérifier la reprise à froid et l’affichage des fichiers sans effets du parseur. Comparer à une exécution continue avec la même entrée.
4. Revue séparée avant tout branchement réel, portant sur autorité d’écriture, droits sans session persistée, capacité partagée, expiration et règlement. Exiger tests ciblés, typage, lint et build du périmètre modifié. Aucun changement d’exploitation proposé.

### Matrice déterministe à exécuter après revue

Horloge virtuelle, identifiants fixes, deux consommateurs pilotés par barrières, générateur inerte émettant deux fragments puis un résultat fixe et un compteur fictif. Injecter les pannes avant et après chaque commit. Aucune attente en temps réel. Observer les prises, appels, séquences, écritures, reçus, réservations et règlements.

| Scénario | Preuve attendue |
| --- | --- |
| Perte de réponse après admission, double envoi simultané puis contenu divergent | Un tour, une réponse stable, une prise, un appel au plus et conflit sur divergence |
| Départ après le premier fragment, aucun lecteur jusqu’à la fin | Même résultat, même empreinte des deux fichiers et même usage que le témoin continu |
| Deux lecteurs, doublon, événement manquant, réveil perdu, curseur purgé | Suite contiguë ou instantané cohérent, un terminal, zéro écriture client |
| Stop avant prise, en cours depuis un autre lecteur, puis répétition après perte d’accusé | Respectivement zéro appel ou signal reçu, aucune publication après Stop, un seul acquittement logique |
| Stop et publication dans les deux ordres | Un seul verdict selon le commit gagnant, aucun retour arrière |
| Panne avant intention, après intention, après résultat, puis retour du propriétaire périmé | Reprise sûre, rapprochement ou finalisation seule selon la phase, aucune mutation obsolète |
| Quota refusé, capacité occupée, droits retirés, révision changée, fichier invalide | Aucun effet interdit, aucune publication partielle, conservation des fichiers existants |
| Horloge à 15 min puis à 36 min, neuvième continuation sollicitée, double règlement | Aucune dépense nouvelle sans couverture, aucun dépassement de chaîne, au plus une écriture comptable par poste |
| Lecture ou Stop hors périmètre avec identités synthétiques | Refus selon les contrôles existants, pas de fuite ni mutation |

**Livrable actuel** — conception seule, sans code, migration ni exécution de cette matrice. La revue doit décider si le premier lot local avec publication simulée et arrêt conservateur sur issue inconnue est acceptable.
