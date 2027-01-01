# Revue indépendante de Billing et Usage

Candidat `c257a801b3577ad5fda6c49068e24d4a6cff7de8`. Correction limitée à la présentation de Billing.

## Total disponible

Avant correction, remplacer uniquement `totalAvailableCents: 2147` par `null` faisait apparaître « 0,00 € » ou « €0.00 » avec les mêmes soldes fictifs de 1 713 et 434 centimes. La division par 100 dans le formatage convertissait null en zéro. Cet essai hors contrat ne démontre pas qu’une telle réponse arrive en exploitation.

Les deux tests « false zero » ont échoué sur le candidat puis réussi après correction. La carte et le récapitulatif mobile utilisent désormais « Indisponible » ou « Unavailable » si le total n’est pas un nombre fini. Les deux soldes restent lisibles. Deux témoins supplémentaires vérifient que le zéro explicite reste visible aux deux emplacements. Aucun recalcul du total.

## Période

- **Filtre de période non vérifiable.** Les deux pages affichent les bornes reçues en UTC. Aucun contrôle de sélection de période trouvé dans les composants de route ou leurs rendus de test. Les lectures des routes ne transmettent pas de filtre explicite (app/routes/usage.tsx, lignes 70–83 et app/routes/billing.tsx, lignes 203–212). Le cadre de navigation est remplacé pour les tests. Aucune conclusion sur un éventuel filtre externe.

## Résultats FR et EN

- Les titres, montants, libellés et bornes testés correspondent aux fixtures. Deux décalages de fuseau font passer les dates locales du 1 et du 13 mai au 2 et au 12 mai 2031 UTC. Usage signale les dates invalides ou de secours comme indisponibles. Le total volontairement distinct de la catégorie reste 937 centimes pour une ligne de 432. Billing conserve notamment le plafond de 999 999 999 999 centimes.
- Les dépenses, quotas, membres, événements et points de contrôle vides ont chacun un message localisé. Le registre de crédits vide est omis (billing.tsx, section credits.ledger).
- Les erreurs de lecture simulées masquent les montants en échec. Les erreurs de formulaire injectées montrent le message localisé sans succès correspondant. Les totaux Usage partiels, absents ou associés à une catégorie invalide restent masqués.

## Reproduction

Depuis la racine du dépôt avec les dépendances présentes, Node 24.19.0 et Vitest 3.2.6.

```sh
node_modules/.bin/eslint app/routes/billing.tsx tests/proof/billing-usage.spec.tsx
node_modules/.bin/vitest run tests/proof/billing-usage.spec.tsx app/routes/cost-display.spec.tsx --maxWorkers=2
```

52 tests passés, dont 22 nouveaux et 30 existants. Rendu React en mémoire sous jsdom, données fictives injectées et aucun appel fetch dans la nouvelle suite. Aucune action, aucun chargeur applicatif exécuté. Pas de vérification visuelle, de compilation globale ni de validation du serveur.
