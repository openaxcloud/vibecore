# Publication affichée sur les cartes

Déployer l’API avant le web. Si le champ `hasPublishedDeployment` manque, le web affiche « Brouillon » et « Publier ». La fiche par identifiant, la résolution par slug et la liste doivent fournir le même booléen.

Le badge décrit le projet. Une production READY encore valide suffit, même si une révision ultérieure échoue. L’expiration suit la règle du forfait actif. L’archivage reste prioritaire. Ce signal ne constitue pas un test HTTP du site.

Le compteur `deploymentCount` inclut toutes les tentatives et reste utilisé pour confirmer la suppression. L’image provient de la dernière capture disponible, qui peut représenter une autre révision. Elle ne prouve aucune publication. « Ouvrir l’IDE » cible le projet et le bouton Publier ou Republier ouvre le panneau des déploiements.

## Vérification locale

- Dans Dashboard et Projets, contrôler le brouillon sans tentative, une prévisualisation seule, un échec seul et une production valide suivie d'un échec.
- Filtrer les projets déployés puis recharger. Les brouillons ne doivent pas réapparaître. Contrôler aussi la vue liste.
- Vérifier en français et en anglais que l’ouverture de l’IDE conserve le projet et que le lien de publication ajoute `panel=deployments`.
- Tester la projection et les routes avec `npm test -- project-publication.spec.ts` dans `services/api`.
