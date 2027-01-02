# Brouillons du mur agent

Base [02dd8295](https://github.com/openaxcloud/vibecore/commit/02dd8295f8e3f48e5ae2a6d2938774a9c2fe06f8). La [tranche 1](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164723404121) perdait le bouton après création de la conversation dans cinq variantes du mur et deux des modifications. La copie initiale appartenait au projet sans conversation.

La fixture conserve la création par le premier envoi. Elle lit une copie de la réponse de création du projet testé et, avant le montage du nouveau fil, prépare une copie distincte pour le lecteur inscrit, le projet et la conversation retournée. Elle conserve le brouillon initial et deux témoins de portée différente. Aucun brouillon n’est recréé au rechargement. Les scénarios contrôlent le contenu du dialogue, la conservation des quatre copies et l’absence de ces textes dans les corps API observés ainsi que dans les envois simulés. Ils attendent respectivement un et deux envois sur le fil créé. Les contrôles de taille, position, clavier, arrêt, erreurs et aperçu restent en place.

## Rejouer le contrôle isolé

Depuis la racine avec les dépendances du dépôt et Chromium installé, définir CHROMIUM_PATH si le binaire se trouve ailleurs que dans /usr/bin/chromium.

```sh
node_modules/.bin/playwright test -c docs/proofs/iphone-drafts-53193231865/playwright.config.ts
```

Sept essais Chromium hors ligne. Le formulaire minimal simule la création et le remontage. Le composant ChatConflictRecovery, le calcul des clés, les libellés, le bouton et le dialogue sont réels. Le test ouvre la copie initiale, crée le fil, vérifie le texte en lecture seule, ferme puis recharge et rouvre le dialogue. Il n’envoie aucun message au modèle. Le rendu Markdown est exclu du montage.

Les sept variantes officielles ont été recensées avec Playwright --list. Aucun serveur lancé, aucune requête applicative, aucune CI relancée. La pile E2E intégrée, les envois du flux complet, la géométrie réelle de l’IDE et WebKit restent à vérifier. Ce contrôle isolé ne vaut pas validation de ces parcours.
