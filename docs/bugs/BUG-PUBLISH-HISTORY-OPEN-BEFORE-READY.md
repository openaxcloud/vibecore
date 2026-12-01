---
id: BUG-PUBLISH-HISTORY-OPEN-BEFORE-READY
---

# Lien d’ouverture prématuré dans l’historique de publication

## 📤 Dispatché

Sur 75da10e9, la vue Gérer propose « Ouvert » lorsqu’une compilation possède déjà une URL. Un fournisseur peut retourner cette URL avant de terminer la compilation.

## 💻 Codé

L’action d’ouverture de chaque ligne de l’historique exige un statut READY et une URL. Elle reprend le libellé de la vue d’ensemble.

## ✅ Testé live

Sur banc local avec des états de fournisseur synthétiques, Chromium affiche l’action uniquement pour READY et ouvre l’artefact statique dans un contexte sans session. Avant correction, le test navigateur trouve un lien pendant BUILDING. Vérification en production en attente.
