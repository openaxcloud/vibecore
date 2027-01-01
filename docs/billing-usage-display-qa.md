# Vérifier les coûts affichés dans Billing et Usage

Sur des données synthétiques, ouvrir les routes en français puis en anglais, sur mobile, tablette et ordinateur.

- Dans Usage, vérifier que le montant concerne l’organisation. La réponse de `GET /orgs/:orgId/usage/breakdown` ne fournit ni ventilation par projet ni état de paiement. La période affichée va du début fourni à la date de lecture en UTC. Une date invalide ou le début de secours à l’époque Unix doivent apparaître comme indisponibles.
- Avec `shadow=true` ou `creditsEnabled=false`, vérifier le libellé de projection non facturée. Sinon, vérifier la mention du statut indéterminé. Ces libellés concernent la ventilation affichée et ne permettent pas de conclure sur une opération passée.
- Vérifier une période entièrement vide, puis un total manquant. Le premier cas donne un état vide. Le second doit proposer une nouvelle lecture sans afficher zéro.
- Avec `partial=true` et sans quotas, vérifier que le message indique des données partielles et un total indisponible. Seule la section des quotas indique « Aucune donnée de quota » ou « No quota data ». Refaire ce contrôle avec un total non nul pour vérifier qu’il reste masqué.
- Dans Billing, utiliser de grands soldes et plafonds. Vérifier que les montants restent intégralement lisibles dans les quatre cartes et dans le récapitulatif mobile. Tester en FR et EN à 320, 375, 768 et 1 440 px avec un plafond fictif de 999 999 999 999 centimes. Chaque montant doit tenir sur une ligne, sans troncature ni défilement horizontal.
- Dans Billing, refuser la lecture du forfait. Vérifier que le prix, le nombre d’événements et l’absence d’abonnement ne sont pas déduits des valeurs de secours. La lecture des crédits est indépendante.
- Avec plafond, vérifier que le compteur affiche 0 % pour une dépense explicite de zéro sur une période connue. Omettre la dépense ou la date de début pour vérifier le message d’indisponibilité sans barre de progression.
- Une écriture dans l’historique des crédits confirme son enregistrement. Elle ne suffit pas à établir un paiement. Les montants en EUR reprennent le format existant sans conversion. Les réponses crédits et ventilation ne certifient pas la devise des centimes transmis.

Exécuter `node_modules/.bin/vitest run app/routes/{billing,usage,cost-display} app/lib/i18n/catalogs/billing --maxWorkers=2` depuis la racine avec Bash. Les tests de rendu injectent les réponses dans React Router sans compte externe.
