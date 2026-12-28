# Recette locale des panneaux avancés

Base `3ba6fa81d8a06d764970f85dce78a15add1e61e7`. Les requêtes ont traversé le serveur API local et Prisma sur PostgreSQL 17.9 avec pgvector. Trois sessions synthétiques couvrent propriétaire, lecteur et utilisateur d'une autre organisation. Les résultats concernent le backend. Aucun navigateur, déploiement, compte fournisseur ou service distant n'a servi de preuve.

## Workflows

1. La route serveur du panneau crée le workflow `1798454849644389` (200). L'action `set-schedule` échoue (500) car la colonne PostgreSQL est un entier 32 bits. Le test de persistance passe pour 1001 et échoue pour l'identifiant du panneau et la borne supérieure de Number.isSafeInteger.
2. Après migration, la suppression du workflow `1798454910771971` renvoie 200 et laisse une planification active. La mise à jour fondée sur un état périmé renvoie également 200.
3. Après correction, création, planification répétée, suspension, réactivation et suppression du workflow `1798455090258073` renvoient 200. Relecture d'une seule tâche après répétition, enabled à false après suspension, puis aucune tâche correspondante après suppression. Une écriture périmée ou invalide renvoie 409. Deux suppressions identiques concurrentes du même état renvoient 200 chacune et la tâche indépendante subsiste après redémarrage.

### Qualification complémentaire sur PostgreSQL 16.16

Le cluster local natif utilise pgvector 0.8.1. Sur une base vide, Prisma applique les 108 migrations. Sur une deuxième base, les 107 migrations de la base Git se terminent par 0096. L'API initiale ajoute ensuite deux planifications actives, dont une sans workflow correspondant. Seule 0097 s'applique ensuite. Les deux lignes complètes sont identiques avant et après migration. Un second `prisma migrate deploy` ne trouve aucune opération en attente. L'idempotence dépend du journal Prisma. Le SQL brut n'est pas destiné à être rejoué à la main.

| Vérification | Observation |
| --- | --- |
| Compatibilité en déploiement progressif | L'essai initial en BIGINT sur une copie provoque un GET 500 avec l'ancienne API, car le sérialiseur JSON refuse BigInt. La version retenue utilise DOUBLE PRECISION avec contrôle SQL des entiers dans l'intervalle exact de JavaScript. Les deux API lisent les lignes existantes en 200. L'ancienne API crée les identifiants 1798454910771972 et 9007199254740991 en 201. Les deux API les relisent, suspendent et réactivent sans altération. La nouvelle API lit également le schéma 0096 pour les anciens identifiants. |
| Intégrité et retour arrière | Un verrou concurrent provoque 55P03 avec un délai de test de 100 ms. Le type et les données restent intacts. Un ROLLBACK de la migration rétablit les deux lignes en int4. Prisma applique ensuite 0097 sur la copie. La contrainte rejette une fraction, NaN, Infinity et les deux dépassements de borne avec 23514. Une conversion inverse n'est possible que si toutes les valeurs tiennent dans int4. Après écriture d'un grand identifiant, PostgreSQL la refuse avec 22003. |
| Route serveur et planificateur | Sur le workflow 1798456260879777, création, deux armements, suspension, réactivation et suppression renvoient 200. Une seule tâche avant suppression, aucune après. Sur un autre workflow, un appel HTTP manuel puis une échéance forcée dans le passé produisent exactement deux exécutions réussies. Deux appels concurrents à tick se partagent une seule échéance, avec un gagnant. Un nouveau tick, la suspension et la suppression ne déclenchent aucune exécution supplémentaire. L'appel manuel après suppression et celui d'une autre organisation renvoient 404. |
| Concurrence | Deux créations concurrentes renvoyaient 201 et 500. Elles renvoient désormais 201 et 409. Une création fondée sur l'état supprimé renvoie 409. Une création simultanée à la suppression ne laisse aucune ligne orpheline. Une planification d'un autre type survit à la suppression du workflow. |
| Portées | Un état preview ajouté avant production entraînait l'exécution du mauvais workflow dans le test. Le résolveur et le panneau sélectionnent désormais la même portée production. |

Le gestionnaire HTTP de test vérifie la commande attendue et lance uniquement un processus local `/usr/bin/printf` avec arguments constants. L'API, la résolution des étapes, les revendications d'échéance et l'historique utilisent le code applicatif et PostgreSQL. Le test déclenche directement les ticks pour contrôler leur concurrence. Il ne qualifie ni le minuteur en continu, ni Kubernetes, ni le coût d'exécution réel.

**Ordre de livraison.** Prévoir une fenêtre pour le verrou exclusif et la réécriture de la table et de l'index. Appliquer 0097 avant toute écriture de grands identifiants, puis terminer le déploiement API avant de mettre le panneau à jour. En cas de retour arrière applicatif, conserver la colonne élargie et son contrôle SQL. L'ancienne API lit les valeurs mais ne fournit pas les nouvelles protections de concurrence. Ne pas effacer de lignes ou modifier l'historique Prisma pour forcer une conversion inverse.

**Limites.** Le panneau écrit toujours la configuration et l'état d'affichage en deux requêtes. La précondition protège la création contre une suppression concurrente et la suppression transactionnelle ne cible que les workflows retirés de cette version dans le même projet. Les anciens clients sans précondition restent compatibles. Aucun orphelin antérieur n'est nettoyé. La suppression intentionnelle d'une tâche entraîne celle de son historique par la clé étrangère existante.

## Autres actions via HTTP sur PostgreSQL 17.9

| Panneau | État vérifié après action | Limites et refus |
| --- | --- | --- |
| Database | Connexion locale, schéma, CREATE, ALTER, insertion structurée, SELECT, UPDATE, DELETE, copie puis restauration de table. Une ligne insérée. | Doublon 400, lecteur 403, autre organisation 404. Une requête multiple en échec renvoie une erreur générique 500. Relecture confirmant le rollback. |
| Sauvegarde de base | Copie PostgreSQL native par TEMPLATE, modification de la source puis restauration dans une autre base. Valeurs distinctes confirmées. | Les routes gérées recovery-points, snapshots et restore renvoient 404 FEATURE_NOT_ENABLED. La copie native est une preuve séparée. |
| Secrets | Création, liste sans valeur ni texte chiffré, lecture autorisée contrôlée en mémoire, remplacement, deux suppressions simultanées 200 et 404, liste vide. | Révélation et suppression lecteur 403, autre organisation 404. |
| Environment | Même clé dans development, preview et production. Modification de preview seule, relecture des trois, suppression et liste vide. | Nouvelle suppression 404, écriture lecteur 403 et autre organisation 404. |
| Snapshots projet | Import ZIP, export, snapshot 201, second import, aperçu 200, restauration 200 puis restauration du snapshot de sécurité. Octets contrôlés par export à chaque étape. | Restauration lecteur 403 et autre organisation 404, contenu inchangé. |
| Object Storage | Statut, création répétée du bucket, URL de dépôt, PUT, liste et taille, déplacement, URL de téléchargement, GET identique, suppression, liste vide et suppression du bucket. | Lecteur 403 et autre organisation 404. API et service GcsObjectStorage avec stockage de test et transport des octets en boucle locale. Signatures et droits GCS externes non testés. |
| Monitoring, Git, Deploy | Dashboard, statut Git, liste et détail de déploiement, logs et flux SSE logs/status/done sur un enregistrement local en échec. | Lectures 200, autre organisation 404, logs absents 404. Aucune écriture Git ou publication. |

## Rejouer les régressions Workflows

Après application des migrations sur une base jetable locale uniquement, définir DATABASE_URL pour cette base et lancer depuis la racine du dépôt.

```sh
(cd services/api && SCHEDULE_POSTGRES_PROOF=1 ../../node_modules/.bin/vitest run src/scheduled-task-persistence.integration.spec.ts)
node_modules/.bin/vitest run 'app/routes/api.projects.$projectId.ide-panel.workflow-lifecycle.spec.ts'
```

Le premier test passe par HTTP et PostgreSQL. Le second isole la route serveur avec une API simulée pour vérifier la précondition et la sélection de portée. Les autres lignes de la matrice décrivent une recette ponctuelle locale.

### Proposition locale de garde pour 0097 avant sa première livraison

**HOLD.** Cette variante change le checksum de la seule migration proposée en PR. Les 107 migrations jusqu’à 0096 restent identiques. Ne pas remplacer 0097 dans un environnement où elle aurait déjà été appliquée ou tentée. Vérifier l’historique de livraison et la disponibilité d’une procédure autorisée de reprise avant publication.

PostgreSQL 16 exécute le lot Prisma dans une transaction implicite. Le premier bloc limite localement les délais en conservant les réglages plus stricts. Le second vérifie les bornes, prend le verrou exclusif avec NOWAIT, contrôle la taille sous ce verrou puis exécute l’ALTER dans la même instruction atomique. Un client qui perd les réglages entre blocs échoue si les délais ne sont plus assez stricts. Le plafond d’une seconde couvre cette instruction, y compris la réécriture et la reconstruction des index. Il ne borne ni le démarrage de Prisma, ni la synchronisation du commit, ni la durée totale du Job. Le délai de 100 ms vise chaque attente de verrou auxiliaire.

Sur une instance jetable PostgreSQL 16.16 avec pgvector, lancer depuis la racine `SCHEDULE_MIGRATION_PROOF=local-disposable node services/api/scripts/verify-schedule-migration.mjs`. Fournir DATABASE_URL sur 127.0.0.1 port 25491 avec un compte local pouvant créer les bases de test. Le script crée et retire ses propres bases. Les mesures de l’ALTER isolé se font sur des tables synthétiques, dans des transactions annulées.

| Lignes | Octets totaux | ALTER local, une passe |
|---:|---:|---:|
| 5 000 | 1 261 568 | 59 ms |
| 10 000 | 2 408 448 | 100 ms |
| 20 000 | 4 710 400 | 158 ms |
| 40 000 | 9 355 264 | 274 ms |

Le plafond de 2 Mio inclut index et TOAST. Il admet le premier cas et refuse dès le deuxième gabarit mesuré. La durée réelle dépend du stockage, de la charge et des données. Une limite de temps indépendante reste nécessaire. Avec les 107 migrations réelles sur une base non vide, Prisma applique 0097 sur 5 000 lignes et une seconde exécution ne trouve rien à appliquer.

Trois bases distinctes provoquent 54000 (4 710 400 octets), 55P03 (lecteur concurrent) et 57014 (reconstruction d’un index de test ralentie). Pour chacune, les lignes, le type int4, les fichiers de la table et des index et l’absence de nouvelle contrainte sont vérifiés après échec et après relance. Prisma sort avec le statut 1 et P3018, conserve le code SQL dans une entrée inachevée de son journal, puis refuse la relance avec P3009. Un BEGIN explicite testé séparément masquait le diagnostic pendant l’écriture du journal.

Dans deploy-main.yml, la préparation du manager appelle stage-manager-before-api.bundle.mjs. Le Job pre-upgrade utilise l’image API cible, exécute migrate deploy sous set -e et possède un seul nouvel essai (backoffLimit 1, délai global 300 s). Un échec persistant fait échouer Helm --atomic et bloque la suite du déploiement. Le rollback Helm ne restaure pas la base. Aucun outil de ce chemin ne résout automatiquement une migration échouée.

Après refus, suspendre les nouvelles livraisons. Faire vérifier par l’opérateur autorisé le journal, les données, le type int4, les index et l’absence de contrainte ajoutée. Lever la cause avant toute reprise. Seul un retour intégral confirmé permet d’envisager la procédure officielle Prisma migrate resolve --rolled-back, avec autorisation distincte. Si la taille dépasse le seuil, préparer une autre stratégie de migration. Ne jamais éditer le journal, déclarer une réussite manuellement ou supprimer des lignes pour franchir le seuil.
