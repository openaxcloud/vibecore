# Reprise du chat projet après suspension

Incident Avi du 29 décembre à 08 h 47, Safari sur iPhone. Le test local reproduit le toast et le signal d’annulation par suspension simulée. Les traces de l’appareil et de la requête de production ne sont pas disponibles.

## Règles

- Tant que la page est cachée, entre pagehide et pageshow, ou entre offline et online, le délai d’inactivité du chat ne provoque aucun arrêt. Une fois toutes les conditions levées, le navigateur laisse de nouveau 50 secondes au flux. Le contrôle a lieu toutes les 10 secondes. Une réception progressive garde le même lecteur et la même requête.
- Stop conserve le chemin d’annulation explicite, efface la marque locale et invalide la récupération. Le signal terminal de fin conserve sa grâce de trois secondes. Une erreur rendue par le fournisseur suit le traitement des erreurs du serveur.
- En cas de perte réseau ou de silence actif, le chat projet tente de relire la conversation par GET. Le premier essai est immédiat quand la page est disponible, puis toutes les quatre secondes sur une fenêtre bornée à quinze minutes, y compris le temps masqué. Le rendu React ne doit pas repousser ce minuteur. Un GET déjà en cours reste exclusif. Les gardes projet, conversation, tour et reçu terminal restent inchangées.
- Une réponse partielle plus longue peut compléter un préfixe. Seul un reçu terminal valide clôt la récupération sur résultat. La marque locale par projet reste soumise aux règles existantes. Elle ne constitue ni un verrou entre onglets ni une preuve de facturation.

## Limite et migration

Dans app/routes/api.chat.ts, la chaîne utilise request.signal. Dans app/lib/.server/llm/chaine-de-generation.ts, AbortSignal.any combine cet abandon et la borne serveur. Dans services/ai-gateway/src/app.ts, la fermeture prématurée du client annule aussi les voies fournisseur. Supprimer ce signal casserait Stop. Le registre local des tours permet un arrêt gracieux du processus. Dans tours-partages.server.ts, Redis mémorise l’activité du projet avec expiration. Dans agent-run-persistence.ts, recordRun écrit des résultats après exécution. Aucun de ces mécanismes ne fournit un abonnement à un flux durable par curseur. Le resumeToken des cartes de connecteurs ne rattache pas le lecteur du chat.

Pour assurer la continuité indépendamment de la connexion, qualifier séparément les étapes suivantes.

1. Authentifier et autoriser le projet et la conversation à chaque opération. Réserver le budget et enregistrer le tour avec clé unique organisation, projet, conversation et identifiant du message, empreinte du contenu et publication transactionnelle vers la file.
2. Confier le tour à un worker avec bail exclusif et contrôle de version. Enregistrer événements séquencés, instantanés, reçu et règlement unique. Si l’issue d’un appel payant est inconnue, réconcilier avec le fournisseur avant toute nouvelle tentative.
3. Dissocier abonnement et annulation. Relire l’état et les événements après le dernier curseur confirmé, dédupliquer par tour et séquence, reconstituer les trous. Stop authentifié et idempotent doit interrompre le worker et le fournisseur, même depuis un autre onglet. Conserver les bornes serveur et le contrôle des écritures de fichiers.
4. Avant activation, vérifier sur environnement isolé la mort du navigateur et du worker, le changement de compte, les accès croisés, deux onglets concurrents, la course arrêt et fin, le budget épuisé, le fournisseur interrompu et le rapprochement comptable. Exiger une seule exécution et une seule écriture de facturation par tour réussi. Tester ensuite sur iPhone réel. Aucun mode expérimental activé ici.
