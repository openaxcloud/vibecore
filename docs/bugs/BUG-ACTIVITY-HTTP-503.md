---
id: BUG-ACTIVITY-HTTP-503
---

## Bug

Après HTTP 503, Activity affiche trois zéros et attribue à tort l’absence de résultats aux filtres.

## 📤 Dispatché

☑ Audit local sur 6585064.

## 💻 Codé

☐ Correctif local uniquement.

## ✅ Testé live

☐ Aucun accès production.

## Vérification locale

Dans le panneau Activity isolé sous Chromium, en français à 320 et 390 px et en anglais à 1440 px, la réponse synthétique HTTP 503 reproduit les trois zéros et le message de filtrage sur 6585064. Après correction, seule l’alerte avec reprise reste visible dans le contenu. Réessayer avec une liste vide restitue les trois zéros. Un rafraîchissement avec une sauvegarde IDE donne 1 événement, 0 important, 1 sauvegarde.

Le test de récupération couvre aussi une réponse incomplète et le retour automatique après une erreur. WebKit indisponible localement. Aucun test sur données réelles.
