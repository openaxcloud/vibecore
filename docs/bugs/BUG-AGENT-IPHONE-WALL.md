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
