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

Le tableau JSON HTTP non compressé est limité à 2 Mio (2 097 152 octets UTF-8), soit la taille nominale maximale d'un fichier de l'espace de travail. Le serveur arrête le parcours avant le premier résultat qui dépasserait ce budget, en comptant aussi les chemins, les échappements et les séparateurs. Il renvoie uniquement les résultats complets dans le format existant, sans indicateur de troncature. Le repli WebContainer applique par défaut la même limite de 500 résultats que l'API et l'IDE.
