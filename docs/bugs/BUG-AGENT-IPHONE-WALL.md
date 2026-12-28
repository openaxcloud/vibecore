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
