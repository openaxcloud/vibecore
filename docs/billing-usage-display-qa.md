# Vérifier les coûts affichés dans Billing et Usage

Sur des données synthétiques, ouvrir les routes en français puis en anglais, sur mobile, tablette et ordinateur.

- Dans Usage, vérifier que le montant concerne l’organisation. La réponse de `GET /orgs/:orgId/usage/breakdown` ne fournit ni ventilation par projet ni état de paiement. La période affichée va du début fourni à la date de lecture en UTC. Une date invalide ou le début de secours à l’époque Unix doivent apparaître comme indisponibles.
- Avec `shadow=true` ou `creditsEnabled=false`, vérifier le libellé de projection non facturée. Sinon, vérifier la mention du statut indéterminé. Ces libellés concernent la ventilation affichée et ne permettent pas de conclure sur une opération passée.
- Vérifier une période entièrement vide, puis un total manquant. Le premier cas donne un état vide. Le second doit proposer une nouvelle lecture sans afficher zéro.
- Dans Billing, refuser la lecture du forfait. Vérifier que le prix, le nombre d’événements et l’absence d’abonnement ne sont pas déduits des valeurs de secours. La lecture des crédits est indépendante.
- Avec plafond, vérifier que le compteur affiche 0 % pour une dépense explicite de zéro sur une période connue. Omettre la dépense ou la date de début pour vérifier le message d’indisponibilité sans barre de progression.
- Une écriture dans l’historique des crédits confirme son enregistrement. Elle ne suffit pas à établir un paiement. Les montants en EUR reprennent le format existant sans conversion. Les réponses crédits et ventilation ne certifient pas la devise des centimes transmis.

Exécuter `node_modules/.bin/vitest run app/routes/{billing,usage,cost-display} app/lib/i18n/catalogs/billing --maxWorkers=2` depuis la racine avec Bash. Les tests de rendu injectent les réponses dans React Router sans compte externe.

## Fractions, limites de lecture et historique

- Vérifier deux tranches de stockage objet de 1/30 Gio-mois et une tranche de base de 1/30 Gio-mois en simulation. La ventilation arrondit une fois par ressource sur la période selon `packages/billing/src/compute-pricing.ts`. Elle estime 1 centime par catégorie, 2 au total. Les quantités entières du compteur restent intactes. La précision est conservée dans `metadata.gibMonths` pour les nouvelles écritures. Une ancienne quantité arrondie ne permet pas de déduire la fraction initiale.
- La ventilation demande une ligne de plus que les bornes de lecture. À 500 points de contrôle et 2 000 événements, le total peut être affiché. Au-delà de l’une des bornes, ou si une mesure de stockage manque, vérifier `partial: true`, `totalCents: null` et la mention de données partielles. Cette règle reste prudente même si des lignes plus anciennes sont hors période. Ne pas présenter ces cas comme une période vide.
- Dans Facturation, vérifier ensemble le compteur et les huit dernières lignes de la période. Une date est incluse à partir du début UTC et exclue à partir de la fin UTC. Comparer les instants avec leur décalage horaire. Une borne absente rend la période indisponible. Avec plus de 500 événements ou une ligne sans date fiable, les lignes connues restent consultables et le compteur est indisponible.
- Dans l’historique, distinguer stockage objet, stockage de base et heures actives en français et en anglais. Les données historiques sans mesure précise signalent l’arrondi du compteur. Les tarifs de stockage sont documentés en cents de dollar, mais les réponses de ventilation et de crédits ne certifient aucune devise commune. L’affichage EUR reste explicitement sans conversion et ne constitue pas une preuve de paiement.

Exécuter également `node_modules/.bin/vitest run app/lib/billing-history.spec.ts`, puis depuis `services/api` exécuter `../../node_modules/.bin/vitest run --config vitest.config.ts src/tests/usage-breakdown-routes.spec.ts`. Depuis la racine, vérifier `pnpm run i18n:check`.
