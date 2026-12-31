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
