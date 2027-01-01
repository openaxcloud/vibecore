---
id: BUG-PREVIEW-THUMBNAIL-AUTO-001
section: "Preview et vignettes"
---

# Notifications de capture automatique dans l’aperçu

## Constat

**Une miniature automatique non confirmée ou en échec déclenche une alerte pendant l’utilisation de l’Agent.**

## 📤 Dispatché

☑ Signalement d’Avi reproduit sur le composant Preview en français et en anglais.

## 💻 Codé

☐ Correctif testé localement sur la base de37826, sans intégration sur main.

## ✅ Testé live

☐ Vérification en production non effectuée.

## Vérification

Dans Preview.load-evidence.spec.tsx, charger le cadre et laisser passer trois tentatives en échec ou en attente. Aucun bandeau automatique ne doit apparaître. Un échec après clic sur la caméra doit encore afficher l’erreur traduite.

## Contrôle ciblé sur 6df4b33

La correction #1194 est présente dans cette révision. Preview appelle useAutomaticThumbnail sans lui transmettre de fonction de notification. La traduction de la capture non confirmée existe encore dans le catalogue.

| Réponses fictives successives | État final du hook | Notification automatique |
| --- | --- | --- |
| stored | stored | Aucune |
| failed puis stored | stored | Aucune |
| pending trois fois | unknown | Aucune |
| failed trois fois | failed | Aucune |

Les états persistants restent internes. Preview ne les affiche pas et ne prétend pas que la miniature est enregistrée. Un clic explicite sur la caméra suivi d’un échec affiche toujours une seule erreur traduite. Aucun changement applicatif proposé.

Dix tests ciblés réussis avec Vitest et jsdom, horloge simulée, mémoire fictive, requêtes et capture manuelle simulées. Le contrôle porte sur Preview et son hook. Il ne permet pas de déterminer la version déployée ni de vérifier une conversation en production.

```sh
node_modules/.bin/vitest run app/components/workbench/Preview.load-evidence.spec.tsx app/components/workbench/useAutomaticThumbnail.spec.tsx -t 'keeps automatic thumbnails quiet|retries a failed capture|reports pending as unknown|reports a known failure|does not claim legacy'
```
