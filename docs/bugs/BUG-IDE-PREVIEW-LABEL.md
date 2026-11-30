---
id: BUG-IDE-PREVIEW-LABEL
---

# Libellé de l’onglet d’aperçu

## 📤 Dispatché

Sur main 74b6d585, Chromium affiche « Webview » dans la navigation de l’IDE en français et en anglais à 390 et 1 440 px.

## 💻 Codé

La navigation et la recherche d’outils affichent « Aperçu » en français et « Preview » en anglais. Le panneau conserve son identifiant `preview`.

## ✅ Testé live

Sur le banc local, Chromium a confirmé les noms accessibles, la sélection par clic, la recherche par Ctrl+K et le retour au fichier dans les deux langues à 390 et 1 440 px. Les commandes « Publier » et « Publish » restent distinctes. Vérification en production en attente.
