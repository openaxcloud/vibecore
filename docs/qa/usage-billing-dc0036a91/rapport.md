# Qualification locale des lectures de consommation et de facturation

Base Git `5a71e3b75932c6a2473a1a491cdc072688da59ee`  
Candidat local `dc0036a9125235a9fae8d8206957d8c57c494e27` sur `qa/usage-billing-read-5a71e3b`

Seul le fichier `services/api/src/tests/ai-usage-organization-scope.spec.ts` change. Deux cas ajoutés avec la fixture existante et TestApiStore. Les écritures de préparation restent en mémoire. Les routes sont appelées par GET avec Fastify inject. Le test d'indisponibilité fait échouer temporairement la méthode de lecture de cette fixture et la restaure ensuite.

## Résultats observés

- Les deux passages sur `/ai/usage` et `/orgs/:orgId/ai/cost-summary` avec le même filtre d'organisation et de dates retrouvent les trois identifiants attendus une fois chacun dans le détail. Le registre reste identique à sa copie initiale après chaque passage. Les lignes des 9 et 14 janvier sont exclues de la fenêtre du 10 au 13 janvier 2025 UTC.
- Les deux lignes distinctes à 125 centimes et celle à 100 donnent 350 centimes fictifs, 24 jetons d'entrée et 11 de sortie. Le récapitulatif indique 225 centimes le 11 et 125 le 12. Aucun doublon observé en relecture. Cette vérification ne couvre pas la déduplication à l'ingestion.
- La fenêtre vide renvoie HTTP 200, une liste vide et des totaux nuls. Avec le registre indisponible, les deux routes renvoient HTTP 500 sans liste ni total de substitution. Sans client de facturation, la liste des factures est vide (HTTP 200).
- Le test existant de ventilation des ressources retrouve 65 centimes fictifs (42 + 2 + 15 + 6) et vérifie séparément la période vide. Aucun défaut de restitution constaté dans ces cas.

## Contrôles

Depuis `services/api`, environnement de test limité à PATH, HOME=/tmp et NODE_ENV=test, dépendances déjà présentes. Vitest 3.2.6 a réussi les 9 tests des 2 fichiers. Le fichier vitest.txt reproduit la sortie hors journaux JSON de requêtes.

```sh
../../node_modules/.bin/vitest run --config vitest.config.ts src/tests/ai-usage-organization-scope.spec.ts src/tests/usage-breakdown-routes.spec.ts --reporter=verbose
```

ESLint ciblé échoue sur l'import inchangé de ../app.js en ligne 2 (no-restricted-imports). Sur la base, le même contrôle signalait cette erreur et trois espacements corrigés depuis. Aucune règle désactivée. Le contrôle git diff --check passe. Le bundle Git incrémental a été vérifié et requiert la base indiquée.

Le typecheck API (`tsc --noEmit -p tsconfig.json`) et la compilation TypeScript de l'API (commande build du paquet avec sortie dans /tmp/usage-api-dist) ont renvoyé le code 0.

## Limites

La simulation ne valide ni l'interface ni une base persistante, des factures réelles ou un service externe. Aucune clé de fournisseur, aucun compte réel, appel à un modèle, paiement, abonnement, changement de quota ou déploiement. Les tarifs, droits et fichiers applicatifs restent inchangés. Aucun envoi distant, aucune PR ou fusion.
