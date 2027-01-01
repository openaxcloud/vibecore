---
id: BUG-AGENT-NETWORK-NOTICE-001
section: "Agent et messages"
---

## Bug

**L’Agent annonce deux fois la perte réseau et les réglages ouverts repoussent la saisie en paysage.** Sur la base `2d0fc0d8`, la pastille hors ligne et la notification de reconnexion se superposent. Une nouvelle coupure peut laisser « Reconnecté » affiché. À 667 × 320, ouvrir les réglages de l’agent rogne le champ et repousse la barre d’outils.

## 📤 Dispatché

☑ Qualification locale FR et EN sur données fictives.

## 💻 Codé

☐ Correctif local uniquement. Aucun changement de persistance, de réessai ou de vérification des clés.

## ✅ Testé live

☐ Aucun accès à la production.

## Reproduction locale

Après `npm run build`, démarrer dans deux terminaux la fixture et le serveur protégé du dépôt. Utiliser un environnement local sans clés.

```sh
node docs/bugs/ui-agent-evidence-2026-10-27/harness/fixture.cjs
HOST=127.0.0.1 PORT=18201 API_BASE_URL=http://127.0.0.1:8199 SAAS_API_URL=http://127.0.0.1:8199 node --require ./docs/bugs/ui-agent-evidence-2026-10-27/harness/network-guard.cjs node_modules/@react-router/serve/bin.js build/server/index.js
```

Dans un troisième terminal, lancer la matrice Chromium. Les captures sont conservées dans le répertoire privé de sortie Playwright.

```sh
CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium SYNTHETIC_AGENT=1 node_modules/.bin/playwright test -c playwright.agent-network-local.config.ts
```
