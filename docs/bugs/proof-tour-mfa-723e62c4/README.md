# Revue indépendante de la visite guidée

**GO pour la visibilité et la relance depuis Aide.** Cette revue ne valide ni les dimensions d'écran ni un déploiement.

Candidat `723e62c493bdea13b658ba30b6d8b4f6dc727f9a`, parent unique `6df4b33fd6401d8c69c2075796896edd19d70133`. La branche de preuve ajoute seulement ce rapport et [le script JSDOM](./tour.cjs).

## Reproduction

Depuis la racine de la branche de preuve avec les dépendances du dépôt déjà présentes. Environnement observé : Node 24.19.0, Vitest 3.2.6, JSDOM 26.1.0, esbuild 0.27.7.

```sh
candidate=723e62c493bdea13b658ba30b6d8b4f6dc727f9a
git show -s --format='%H %P' "$candidate"
git diff --check "$candidate^" "$candidate"
git diff "$candidate^" "$candidate"
node_modules/.bin/vitest run app/components/dashboard/ProductTour.spec.tsx app/components/dashboard/ProductTour.i18n.spec.tsx app/components/dashboard/SaaSLayout.spec.ts
node docs/bugs/proof-tour-mfa-723e62c4/tour.cjs
```

## Résultats

- Diff propre. Seul fichier exécutable modifié dans le candidat, `app/components/dashboard/SaaSLayout.tsx` (1147–1150, 1235–1240). Les deux autres changements documentent le bug. Aucune modification des contrôles MFA, d'accès ou d'authentification, des protections ou de la reprise du prompt. Constat statique uniquement.
- Vitest réussit 33/33 tests (ProductTour 10, traduction 3, SaaSLayout 20). Avertissement i18next NO_I18NEXT_INSTANCE dans la suite ProductTour sans incidence sur les assertions.
- JSDOM réussit 6/6 transitions. Chaque langue démarre sur /dashboard avec visite automatique. À chaque navigation la visite précédente est ouverte. Elle disparaît sur la destination, puis le clic sur Aide et sur « Lancer la visite guidée » ou « Open guided tour » affiche le titre attendu.

| Destination dans l'ordre du test | FR | EN |
| --- | --- | --- |
| /mfa-setup?returnTo=test | PASS | PASS |
| /projects/new | PASS | PASS |
| /mfa-setup/ | PASS | PASS |

Titres vérifiés : « Parcourez votre espace de travail » et « Navigate your workspace ». Le changement de clé selon le chemin remonte ProductTour. Son jeton initial reprend la valeur courante, ce qui évite de rejouer le clic précédent. La nouvelle demande depuis Aide incrémente ce jeton.

## Limites

Le script vérifie le blob du layout avant d'en extraire les lignes du composant TopBarHelp et du câblage de ProductTour. Il utilise le vrai ProductTour et les catalogues du dépôt dans un MemoryRouter avec données fictives et synchronisation serveur inactive. Il vérifie la présence du dialogue dans le DOM après de courtes attentes. Les formulaires, le chargement des routes, les contrôles serveur et l'application complète ne sont pas exécutés. L'état d'erreur de création avec barre masquée reste hors périmètre.

Chromium a interrompu son lancement car son assistant d'isolation SUID était mal configuré. Aucune relance ni modification des protections. Les mesures visuelles de la fiche BUG-UX-TOUR-MFA-001 restent non vérifiées indépendamment. Aucun compte réel, modèle, service applicatif externe ou environnement de production utilisé.
