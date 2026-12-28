---
id: BUG-IDE-SEARCH-RUNTIME-WAIT
---

## Bug

**Search peut attendre indéfiniment avant le départ du POST.** La seule observation de « Recherche… » à 12 s sur le banc captif ne suffit pas à identifier la cause. Le délai de 30 s du transport distant commence après la résolution du jeton. En bloquant cette résolution dans l’adaptateur distant, le test constate zéro POST et un indicateur encore actif à 30 s sur 6585064. Une réponse valide à 12,1 s reste acceptable.

## 📤 Dispatché

Recette des 31 panneaux, investigation locale de Search sur 6585064.

## 💻 Codé

☐ main. Correctif local du panneau, avec un délai de 30 s par tentative après les 300 ms de temporisation de saisie, puis l’erreur traduite et le bouton Réessayer. La borne couvre le démarrage et le transport. Le contrat de recherche ne permet pas d’annuler l’opération sous-jacente. Une réponse tardive ne peut plus modifier le panneau. La reprise dépend du retour du runtime.

## ✅ Testé live

☐ Aucun service réel. Reproduction ciblée sous jsdom avec horloge simulée, adaptateur distant et transport injecté en mémoire. Relancer avec `node_modules/.bin/vitest run app/components/workbench/Search.lifecycle.spec.tsx`. Vérifier la reprise à requête identique, le POST et le résultat exact, la réponse tardive ignorée, le 503 et le véritable tableau vide.

Chromium hors ligne, panneau isolé, horloge simulée, largeurs 390, 768 et 1440 px en français et anglais. Ces six variantes de contrôle ne reconstituent pas toute la recette initiale. Avant correction, les six restent en attente après 120 s sans POST lorsque le jeton reste bloqué. Après correction, les six affichent une erreur à 30 s sans faux vide. Une fois le jeton disponible, Réessayer envoie une seule requête « Needle » et affiche `const Needle = 1` (src/Test.ts, ligne 7).
