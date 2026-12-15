# Diagnostic GKE sans session humaine

Proposition à valider une fois par le responsable IAM du projet cible, le
gestionnaire de la fédération et le responsable des protections GitHub. Le
responsable facturation valide séparément toute diffusion de coûts. Le job
de déploiement utilise déjà une fédération et un compte Artifact Writer
([workflow](../.github/workflows/deploy-main.yml)). Réserver cette identité au déploiement.

## Contrat à approuver

Consigner les IDs numériques GitHub du dépôt et de son propriétaire, le chemin du
workflow dédié proposé (.github/workflows/gcp-diagnostic.yml), la branche
protégée main, le projet GKE, la localisation et le nom du cluster. Pour
l’authentification, fournir comme variables le nom complet du fournisseur
(projects/NUMERO/locations/global/workloadIdentityPools/POOL/providers/PROVIDER)
et l’adresse du compte de service dédié. Aucune clé à conserver.

Choisir un pool dédié afin qu’un autre fournisseur du même pool ne puisse
présenter le même principal. Utiliser l’émetteur GitHub Actions
https://token.actions.githubusercontent.com et l’audience canonique du fournisseur.
Mapper google.subject à assertion.sub et attribute.repository_id à
assertion.repository_id. Pour un workflow direct, vérifier les deux IDs dans
la condition d’admission suivante et vérifier les protections effectives de main
et la revue obligatoire du fichier par ses propriétaires avant autorisation.

```cel
assertion.repository_id == '1229478470' &&
assertion.repository_owner_id == '206718829' &&
assertion.ref == 'refs/heads/main' &&
assertion.workflow_ref == 'openaxcloud/vibecore/.github/workflows/gcp-diagnostic.yml@refs/heads/main' &&
assertion.event_name == 'workflow_dispatch'
```

L’administrateur doit pouvoir gérer le fournisseur, la politique du compte
dédié et l’attribution de rôle sur le projet GKE. Faire vérifier la liaison
roles/iam.workloadIdentityUser sur ce seul compte au principalSet du pool
terminant par /attribute.repository_id/1229478470. Accorder au compte un rôle
personnalisé limité à container.clusters.get dans le projet convenu. Cette
portée IAM couvre les métadonnées des clusters du projet. Le test cible un
seul cluster. Si l’autorisation porte sur un seul cluster et que la restriction
effective à cette ressource reste incertaine, suspendre la mise en service.

## Premier contrôle après approbation

Prévoir un job manuel sur main avec id-token: write au seul job de lecture.
Épingler l’action d’authentification à un SHA revu, utiliser les variables
dédiées et des jetons courts. Le job exécute une commande fixe, sans entrée
libre, sur un runner disposant du SDK. Éviter toute journalisation des jetons
et de la réponse complète.

```sh
gcloud container clusters describe "$CLUSTER" --project="$PROJECT_ID" \
  --location="$LOCATION" --format='value(name,location,status)'
```

Exiger le code zéro, le nom et la localisation attendus. Conserver SHA du
workflow, ID de run, cible et résultat. Un refus ou une API indisponible arrête
le test. Cette lecture du plan de gestion ne valide pas l’accès Kubernetes
aux pods. Pour révoquer l’accès futur, le responsable IAM retire la liaison
du compte dédié et tient compte de la durée de vie des jetons déjà émis.

## Coûts du projet

Demander au responsable Cloud Billing un rapport de coûts d’usage des
30 derniers jours complets, filtré par ID de projet et ventilé par service,
avec devise, coûts bruts, crédits et coûts nets. Ventiler production et tests
par projets ou labels documentés et isoler les montants non attribués.
La lecture des métadonnées GKE et l’API de catalogue des prix ne fournissent
pas ces montants. Pour ce premier contrôle, utiliser un rapport fourni par le
responsable, sans donner de droit de facturation au compte GKE.

Pour un accès automatique ultérieur, vérifier d’abord l’existence et la période
couverte d’un export Cloud Billing BigQuery et d’une vue autorisée filtrée
au projet. Utiliser une identité de coûts distincte avec lecture de la vue
(roles/bigquery.dataViewer) et création de jobs sur le projet de requête
(roles/bigquery.jobUser). Une requête peut être facturée. Sans vue disponible
et budget déjà approuvé, conserver le rapport fourni par le responsable.

[Configuration WIF](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) ·
[Permission de lecture du cluster](https://cloud.google.com/kubernetes-engine/docs/reference/rest/v1/projects.locations.clusters/get) ·
[Export Cloud Billing](https://cloud.google.com/billing/docs/how-to/export-data-bigquery).

Configurer un environnement GitHub dédié gcp-diagnostic avec approbation et
restriction à main. Y définir DIAGNOSTIC_PROVIDER. Après validation de la
politique WIF, de la séparation du pool et du compte dédié et de la portée
de lecture, définir la variable dépôt GKE_DIAGNOSTIC_APPROVED à true.
Le workflow fixe le compte vibecore-gke-diagnostic dans le projet vibecore-495216.
Avant validation, vérifier aussi que le fournisseur de déploiement refuse les
jetons de ce nouveau workflow. Suspendre si ces conditions restent incertaines.
La région europe-west9 est documentée dans RUNTIME_COLDSTART_AND_DB_PLAN.md.
Le banc historique en europe-west9-a reste hors du premier contrôle.

À réception du rapport, rapprocher le total net du périmètre facturé, classer
les SKU par coût net et évolution, puis confronter les premiers postes aux
métriques de capacité et aux engagements. Chiffrer chaque économie proposée
avec son hypothèse, son impact service et son critère de retour arrière avant
toute décision indépendante de changement.
