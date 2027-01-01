# Disponibilité de Publier en français et en anglais

Base contrôlée : `6df4b33fd6401d8c69c2075796896edd19d70133`. Rendu React dans jsdom, sans clic ni soumission. L’aperçu désigne ici un déploiement fictif de l’environnement `preview`. Ces composants ne reçoivent pas l’état du navigateur intégré à l’éditeur.

| Données fictives | Panneau de publication | Formulaire de publication |
| --- | --- | --- |
| Aucun déploiement | Non publiée / Not published. Publier / Publish est actif et annonce l’ouverture de l’assistant. | Hors scénario |
| BUILDING | En cours / In-progress. Republier / Republish est désactivé. Aucune annonce de création de l’aperçu. | Publication… / Publishing… est désactivé. |
| READY sans adresse | Aperçu créé / Preview created. La pastille reste « Non confirmée » / « Unconfirmed » et le texte précise qu’aucun lien n’est confirmé. Republier / Republish est actif. | Publier / Publish est actif. |

Le formulaire reçoit une détection statique terminée et aucune autre opération en cours. Sa description accessible conditionne le partage à la mise en ligne et rappelle les réglages d’accès. Dans les deux états de l’aperçu, la copie est désactivée et aucune adresse n’est rendue. Les fonctions d’action restent inutilisées.

## Reproduction locale

`node_modules/.bin/vitest run app/components/deploy/publication-preview.spec.tsx`

Deux cas réussis. ESLint et Prettier passent sur le test. Le contrôle TypeScript ciblé reste bloqué par l’import existant de `qrcode-generator` dans `DeploymentOverview.tsx`. Les chargements du routeur sont simulés en mémoire. Le test échoue si le composant d’adresse ou de QR est rendu. Aucun service applicatif, compte, lien externe ou déploiement réel. Aucun changement du produit. La compilation globale et le parcours en navigateur ne sont pas couverts.
