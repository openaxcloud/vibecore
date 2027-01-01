---
id: BUG-CHAT-SAVE-NOTICE-001
section: "Agent et messages"
---

# Alerte de sauvegarde partiellement masquée dans le chat mobile

## 📤 Dispatché

Reproduit sur 0f21ce3 avec le raccourci d’aperçu visible et une sauvegarde non confirmée.

## 💻 Codé

Le chat regroupe le titre et la consigne dans un paragraphe à côté du bouton de fermeture de 44 px. L’alerte reste accessible en cours de réponse et au repos. Le panneau d’aperçu conserve son propre diagnostic.

## ✅ Testé live

Non. Banc local fictif uniquement, en français et en anglais. Vérifier que la fin du message et la fermeture restent visibles à 360 × 740 et 390 × 844, avec et sans réponse en cours. Contrôler aussi le panneau de chat sur ordinateur.
