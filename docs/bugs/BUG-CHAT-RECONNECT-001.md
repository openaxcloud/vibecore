---
id: BUG-CHAT-RECONNECT-001
section: "Agent et messages"
---

# Reconnexion annoncée alors que le projet reste inaccessible

## 📤 Dispatché

Sur f72515afc, Chromium affiche « Reconnecté » après le retour réseau même si tous les accès à l’API échouent.

## Contrôle

Dans le chat, conserver un brouillon pendant une coupure. Au retour du réseau, bloquer les GET du projet et vérifier que l’avertissement reste visible. Attendre une réponse valide du projet avant d’annoncer sa disponibilité. Ce contrôle ne valide ni la synchronisation des modifications ni la connexion WebSocket.

## 💻 Codé

Branche indépendante, intégration à main en attente.

Le navigateur autorise une nouvelle tentative quand il repasse en ligne. Le chat ne rétablit son statut qu’après confirmation de l’identifiant du projet par un GET authentifié, sans cache. La vérification est indépendante des actions et des écritures. Son délai double de 1 à 30 secondes. Une nouvelle coupure ou un démontage annule uniquement cette vérification. Le composeur qui prend la relève reprend la vérification du même projet.

Le test Chromium se lance après le build avec `pnpm exec playwright test -c tests/panel-history/playwright.config.ts -g reconnect`. Il vérifie en français et en anglais le blocage des GET, une réponse relative à un autre projet, puis le retour de la bonne réponse. L’API est locale et en lecture seule.

## ✅ Testé live

Non vérifié en production.
