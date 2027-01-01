# Listes Workflows FR et EN

Candidat `85cc591a0a79674e965e7a46a765f369af13ea93`. Qualification partielle avec réserves. Depuis la racine, lancer `node_modules/.bin/tsx docs/qa/workflows-85cc591a/check.ts` avec les dépendances locales. Exécution réussie en FR et EN sous Node 24.19.0. Le contrôle TypeScript ciblé du script passe également.

## Résultats

- Trois lignes fictives. Alpha apparaît chez les agents, Beta puis Zulu dans la liste personnelle. Titres, badges, nombres de tâches, modes, libellés de recherche, de configuration, de création et d’exécution vérifiés dans les deux langues. Lien de configuration vers /docs inspecté sans navigation. Détails et formulaire de création fermés. Exécution désactivée pour Zulu et pour toutes les lignes en état occupé.
- Les fragments LpH et BeT isolent respectivement Alpha et Beta. Effacer le champ restaure les trois lignes.
- Liste vide explicite avec les deux sections et leurs messages localisés. Erreur initiale HTTP 503 simulée sans données avec identifiant de projet fictif. Alerte localisée et seul bouton Réessayer / Retry, sans liste, recherche ni formulaire. Aucune relance.

## Réserves reproduites dans les deux langues

1. Une recherche « absent » sur les trois lignes annonce « Aucun flux de travail d’agent. » et « Aucun flux de travail personnalisé. » ou « No agent workflows yet. » et « No custom workflows yet. ». Ces textes sont identiques au vide initial et peuvent laisser croire que les listes sont vierges. La section sans correspondance fait aussi cela lors d’un filtrage partiel. Voir ProjectWorkflowsPanel dans app/components/chat/BaseChat.tsx, lignes 22261–22280 et 22763–22772.
2. Les espaces de bord sont significatifs. « Beta » entouré d’un espace de chaque côté ne donne aucun résultat. Limite ergonomique, aucune exigence de normalisation présumée.
3. Le label du champ ne contient qu’une icône masquée aux aides techniques. Le seul texte indicatif est le placeholder. Les trois boutons de dépliage sont nommés mais aucun ne porte aria-expanded. Voir les lignes 22293 et 22731–22738. Aucune vérification avec lecteur d’écran.

## Portée

Le script extrait par AST le composant privé, les conditions de rendu du conteneur et son alerte. Il raccorde directement la branche de contenu au composant. Il utilise les primitives réelles et les catalogues du candidat avec un adaptateur local pour les pluriels et les paramètres. Les réserves sont imprimées comme observations et ne font pas échouer les assertions positives.

Seule la saisie de recherche produit des événements dans jsdom. Aucune création, exécution, soumission, connexion, requête applicative ou modification de droits. Aucun test du chargement réseau, de la récupération effective, du moteur i18n complet, des styles, du rendu mobile ou du produit intégré. Aucun changement produit.
