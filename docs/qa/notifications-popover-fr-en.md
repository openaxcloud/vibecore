# Centre de notifications de la barre supérieure — FR et EN

Base examinée `6df4b33fd6401d8c69c2075796896edd19d70133`. Qualification statique partielle.
Le démarrage de l’environnement a échoué. Aucun résultat Vitest, rendu navigateur,
lint, typage ou build ne peut être attesté.

Dans SaaSLayout.tsx, TopBarNotifications utilise le composant Popover de Radix.
La lecture du code et du catalogue user-area.ts confirme les deux séries de
16 libellés (variantes du compteur et bouton de nouvelle tentative inclus).
Aucun défaut de présentation confirmé en lecture. Les interactions et le rendu
restent à vérifier en exécution.

## Reproduction isolée

Depuis la racine avec les dépendances déjà installées, lancer uniquement

```sh
pnpm exec vitest run app/components/dashboard/TopBarNotifications.presentation.spec.tsx
```

Le routeur est en mémoire et fetch renvoie uniquement une réponse synthétique.
Les quatre scénarios suivants sont paramétrés en français et en anglais.

| Entrée et geste | Résultat attendu |
| --- | --- |
| Alpha non lue, Beta lue. Ouvrir puis appuyer sur Échap. | Badge 1, deux lignes dans cet ordre, seul Alpha porte « Non lue » / « Unread ». Le panneau disparaît. |
| Dix éléments non lus. Ouvrir. | Badge 9+, nom accessible avec 10 non lues / 10 unread, huit premières lignes. |
| Liste vide, compteur nul. Cliquer deux fois sur la cloche avec une pause après ouverture. | Aucun badge, « Vous êtes à jour. » / « You are all caught up. », puis fermeture. |
| Première réponse 503. Ouvrir. | Alerte « Impossible de charger les notifications » / « Notifications could not load », bouton « Réessayer » / « Try again », aucun message de liste vide. |

Aucun clic sur les actions de lecture, les liens ou la relance. Aucune vérification de persistance.
