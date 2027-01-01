---
id: BUG-IDE-SEARCH-OCCURRENCES
---

## Bug

Sur une ligne contenant `foo foo foo`, la recherche distante et le repli WebContainer ne renvoient que le premier résultat, même avec une limite de deux.

## 📤 Dispatché

☑ Recherche par ligne dans le runtime distant et le repli par lecture des fichiers.

## 💻 Codé

☐ Correctif local, sans intégration sur main.

## ✅ Testé live

☐ Tests synthétiques locaux uniquement.

## Validation locale

Les deux chemins parcourent les occurrences non chevauchantes et s'arrêtent dès la limite atteinte, même au milieu d'une ligne. Les colonnes restent en base 1 pour HTTP et en base 0 pour le repli. Une requête vide ne produit aucun résultat. Une regex non vide qui accepte la chaîne vide avance après chaque correspondance vide.
