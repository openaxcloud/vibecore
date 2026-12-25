# Qualification Anthropic sur le gateway partagé

## Composition locale

Base de revue : 56995f6edc8b4d96f855199c456404ad46300529. Le serveur déployé ne construit pas ce parcours. La recette utilise le SDK et le protocole de streaming de l'IDE avec transport captif. Elle ouvre puis édite un fichier synthétique. La migration 001 est réservée à la base de qualification et ne figure pas dans les migrations Prisma de lancement.

1. Sur un banc isolé, appliquer une fois `001-enrollment.sql` avant toute inscription. Vérifier que les deux tables sont vides, que le triplet est unique et qu'une enveloppe de triplet divergent est refusée. Appliquer uniquement au primaire dédié ; une erreur de migration interdit l'inscription. Séparer les droits d'administration du registre, de réservation et de consommation. Aucun rôle runtime ne doit pouvoir supprimer l'inscription ou remettre le compteur à zéro.
2. Avant ouverture du compte, un émetteur d'identité de confiance doit fournir une audience explicite indépendante du registre de budget, avec le compte authentifié. Résoudre projet et organisation via l'API autorisée. Exclure les anciennes sessions ordinaires pour ce compte, y compris pendant la transition d'inscription. Ne jamais tirer l'audience ou l'identité d'un paramètre client. L'émetteur de session actuel n'a pas été raccordé : la recette injecte un contexte de test.
3. Placer `routeQualificationSpend` avant la sélection de réplique sur **chaque entrée de dépense**. Un appel ordinaire exige une audience ordinaire explicite et aucune correspondance dans le registre. Une audience dédiée sans ligne, une correspondance partielle ou une audience absente bloque. L'indisponibilité du primaire suspend aussi le trafic non classifiable sur cette entrée. Ce coût de disponibilité doit être approuvé. Une requête dédiée ne peut viser que l'entrée interne de qualification. HTTP 404, refus, timeout ou perte de configuration terminent la tentative. Aucune reprise via le chat ordinaire.
4. Le web réserve sur le primaire avant chaque requête physique, y compris les continuations. L'enveloppe fixe un montant et un nombre d'appels indépendants (un par défaut, dix-sept au maximum). Le client de service envoie les octets exacts au endpoint interne. Le gateway consomme le ticket sous authentification de service, puis transmet ces octets une seule fois. Aucun retry HTTP, fallback modèle ou dispatch parallèle dans l'adaptateur à fournir. Après résultat inconnu, laisser la réservation ouverte. Ne jamais remettre une enveloppe incertaine en service après un restore du registre : geler l'identité en amont et réconcilier avec une preuve indépendante de consommation fournisseur.
5. Avant tout essai payant : vérifier les digests et routes de toutes les répliques Web/API/gateway et leur comportement avec perte de configuration et rollback ; vérifier également les endpoints de sous-agents, connecteurs et les appels en arrière-plan. Le gateway historique ne peut pas appliquer une règle qu'il ne connaît pas. Le verrou d'entrée doit survivre au rollback des applications et les anciennes routes doivent être inaccessibles à cette identité. Bloquer l'essai si une route ou une autorité indépendante reste inconnue.
6. Pour le workspace dédié, contrôler les noms des secrets projet, envFrom, montages, mutations d'admission, sorties du pod et du navigateur. Le test suit le manifeste jusqu'à l'environnement du terminal et de Vite avec données synthétiques. Le filtre du terminal préserve les variables utilisateur : il ne protège pas d'une clé fournisseur injectée par erreur dans le pod. Aucune lecture de valeur réelle n'est requise.
7. Avant comparaison avec #1114 et le futur patch runtime, conserver les règles du refus HTTP 402 et du maximum de 50 étapes de fallback du lot runtime séparé. Refaire ses tests propres sur l'arbre combiné ; ce patch ne contient pas ces corrections. Vérifier le gel externe et les requêtes déjà en vol avant rollback. Maintenir l'inscription durable même si les enveloppes sont retirées. Aucun montant réel autorisé par cette recette.

## Rejouer sans fournisseur

Depuis la racine avec les dépendances du lockfile :

    pnpm exec vitest run anthropic-qualification.integration.spec.ts app/routes/qualification-egress.spec.ts packages/k8s-client/src/index.spec.ts
    (cd services/api && pnpm exec vitest run src/tests/ai-gateway-routes.spec.ts)
    (cd services/ai-gateway && pnpm exec vitest run src/app.spec.ts src/qualification-gateway.spec.ts)
    (cd services/workspace-agent && pnpm exec vitest run src/qualification-child-env.spec.ts)
    node --test scripts/qa/anthropic-qualification/*.test.mjs
    pnpm typecheck
    pnpm run i18n:check

PGlite exécute la migration et le registre par défaut. Le mode optionnel `VIBECORE_QUALIFICATION_LOCAL_PG16=1` exige PostgreSQL 16 installé localement et démarre uniquement le cluster jetable de la fixture sur socket privé. Il ne lit aucun DSN existant. L'absence de PostgreSQL doit arrêter ce mode. L'exercice captif ne mesure ni facturation réelle, ni egress déployé, ni RPO/RTO. En l'absence de frontière complète, demander un plafond fournisseur indépendant vérifiable couvrant les appels en vol ; aucune valeur de plafond fournisseur n'est attestée ici.
