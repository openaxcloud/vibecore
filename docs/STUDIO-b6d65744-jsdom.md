# Studio — contrôle indépendant du panneau

Candidat `b6d65744de9a0697b196dfd93b3bbdd545337424` dans openaxcloud/vibecore. **Parcours DOM validés sur données fictives. Qualification visuelle toujours ouverte.** Deux réserves de compréhension à examiner, sans attribution à une régression.

## Ce qui a été observé

- Pendant l’actualisation, le bouton désactivé affiche « Rafraîchissant » en français et « Refreshing » en anglais. « Actualisation en cours… » serait plus clair et cohérent avec « Actualiser ».
- Au montage sans identifiant de projet, le vote ouvert affiche « Inconnu » ou « Unknown ». La mémoire affiche « Chargement de la mémoire de l'agent… » ou « Loading agent memory… ». L’effet quitte immédiatement sans requête dans ce cas. Tant que l’identifiant manque, ce chargement ne peut pas aboutir. La possibilité d’atteindre ce cas dans l’application complète reste à vérifier.
- L’état vide des modifications indique que les modifications acceptées **et rejetées** sont appliquées automatiquement dans les deux langues. La phrase prête à confusion. Aucun traitement de modification testé.
- Les erreurs d’historique et de mémoire apparaissent dans des alertes distinctes et proposent une action. En cas d'erreur du vote, le texte demande explicitement de fermer puis rouvrir la ligne. Il apparaît dans un paragraphe sans rôle d’alerte. L’annonce par lecteur d’écran reste à vérifier.

## Vérifications réussies dans les deux langues

| Cas | Résultat observé |
| --- | --- |
| Historique absent puis vide | Alerte de disponibilité partielle puis messages distincts pour consensus, mémoire, modifications et branches vides. |
| Mémoire simulée en échec | Réessayer relance les deux lectures fictives, sans rappel global. Actualiser les relance avec un rappel global. Bouton inactif pendant l’actualisation. |
| Quatre lignes fictives | Accepté, rejeté, partiel et abstention avec équivalents anglais. 0 et 100 % aux limites, tiret pour 1,1 et NaN. |
| Sélection | Ouverture et fermeture par clic, aria-expanded, attente, passage à une autre ligne et disparition du détail précédent. |
| Échecs du vote | Réponse 503, identifiant différent et tableau de conflits absent. Aucune lecture à la fermeture, une à chaque réouverture après échec, réutilisation du succès en cache. |
| Détails | Zéro, une et deux propositions. Accord à 73 %, décision, type, groupes de vote, gravité, conflit et synthèse. Code Mixte-01 conservé dans le DOM. |

## Reproduction à la racine

Node 24.19.0, React 18.3.1. Dépendances déjà présentes. Les deux parcours node:test, les 16 tests Vitest et ESLint passent. Les deux sorties console par langue documentent les réserves sans imposer leur persistance.

```sh
node_modules/.bin/tsx --test tests/proof/studio-b6d65744.ts
node_modules/.bin/vitest run app/components/chat/consensus-detail-label.spec.ts app/lib/i18n/catalogs/chat.spec.ts app/lib/i18n/catalogs/base-chat-ast.spec.ts
node_modules/.bin/eslint tests/proof/studio-b6d65744.ts
```

Le test compile des extraits délimités de BaseChat.tsx et monte ProjectAgentStudioPanel dans React/jsdom avec les primitives et catalogues du dépôt, une instance i18next isolée sans repli et des réponses fetch exclusivement en mémoire. Les stores et branches sont vides, l’historique des réparations est omis et reload est un compteur. Le test dépend des délimitations du candidat. Il ne monte ni l’application ni les panneaux voisins.

Aucune donnée utilisateur, aucun compte, modèle, réseau applicatif ou navigateur. Aucun changement produit. Pas de build ni de typecheck global dans cette vérification. Les dimensions, contrastes, retours à la ligne, transformations CSS et débordements sur mobile et bureau restent hors de portée de jsdom.
