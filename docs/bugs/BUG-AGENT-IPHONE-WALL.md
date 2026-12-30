---
id: BUG-AGENT-IPHONE-WALL
---

# Conversation de l’agent sur iPhone

## 📤 Dispatché

Recette iPhone de 09 h 36 à 09 h 37. Rapport dupliqué, brouillon sur le texte, arrêts ambigus, cartes et espaces disproportionnés.

## 💻 Codé

Base 661b522f0. Le fil distingue les modifications dans l’éditeur des relectures pour une réponse. Le brouillon reste accessible dans le fil. La fenêtre de conflit conserve son observateur pendant la navigation. Le composeur porte la commande d’arrêt de génération.

## Vérification locale

Lancer le scénario Playwright `tests/e2e/agent-iphone-wall.spec.ts` sur une application et une API locales. Il utilise une session de test, un projet local et un flux synthétique. Vérifier aussi sur iPhone physique avec clavier logiciel et barre d’adresse mobile avant de conclure la recette.

### Détails des modifications

Sur `dca3347e`, les cibles du résumé et du diff mesuraient respectivement 20 et 30 px sous WebKit mobile. La liste de 40 échecs relus affichait 41 commandes désactivées. Le résumé replié et chaque diff offrent désormais une cible de 44 px. Chaque erreur reste associée à son chemin. Seules les modifications éligibles selon la règle existante offrent une nouvelle tentative.

Le scénario local `tests/e2e/agent-iphone-patches.spec.ts` mesure le fil à 390 × 844 en français et 320 × 700 en anglais. Il simule les réponses du modèle, les propositions en échec et une alerte de connexion. La réduction de hauteur de 280 px simule l’espace occupé par le clavier. Elle ne valide ni le clavier iOS ni la barre d’adresse de Safari.

Une demande explicite d’aperçu pouvait aussi déclencher deux raccourcis simultanés sur mobile. Le raccourci proposé d’après le texte reste disponible quand le composeur ne fournit pas déjà cette action. Le test vérifie la navigation vers `panel=preview`.

## 29 décembre, 08 h 44 — 📤 Dispatché · 💻 non poussé · live non vérifié

Ancien tableau de bord de ventes. Les erreurs de modification restaurées ouvrent une modale intrusive. Le chat cumule trois indications pendant la réponse.

### 08 h 57 — récapitulatif des écritures et aperçu

Quand le chat se masquait, le portail de confirmation reprenait place dans le corps de la page et recouvrait l’aperçu. La racine ne monte plus cette notification. Le reçu de la session et du tour courant reste consultable dans le diagnostic avancé, avec liste défilante et confirmation d’annulation. Un changement du lot invalide la confirmation. Les fichiers avec des modifications non enregistrées sont exclus du retour arrière. Une sauvegarde non confirmée garde une alerte courte avec son motif dans le diagnostic.

Les erreurs relues et nouvelles gardent les données techniques et le diff dans ce même panneau, hors du journal des messages. Un conflit actif permet de garder son fichier dans le fil. Les règles de reprise du workbench restent en place. Une dépendance devenue disponible peut débloquer une tentative éligible après contrôle des imports. Ni la relecture de l’historique ni l’ouverture du panneau ne redémarrent une écriture. Le chat du projet garde Stop et les points de frappe accessibles avant le premier texte.

### Vérification locale

Le scénario Playwright couvre 390 × 844 et 1440 × 900 en français, 320 × 700 et 1366 × 900 en anglais. Il vérifie l’historique, un fichier TypeScript invalide émis dans le flux, la relecture après actualisation et l’arrêt. Il relève le temps entre injection du fragment et image suivant son apparition, la position et le focus du champ, les doublons et le défilement. Le scénario supplémentaire avec AGENT_LOCAL_VITE_FS=1 sur Vite simule le système de fichiers WebContainer et passe par l’adaptateur de lecture et d’écriture. Il ouvre l’aperçu après 14 ou 23 écritures, diagnostic ouvert ou fermé. Le lot de 23 est aussi couvert en test de composant.

Chromium local, flux déterministe et comptes éphémères. Aucune mesure du réseau ou du modèle réel, aucun essai sur appareil iOS physique ou en production.
