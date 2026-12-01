---
id: BUG-EDITOR-PEER-SNAPSHOT-REFRESH
---

# Un fichier ouvert dans un deuxième onglet reste périmé après restauration

## 📤 Dispatché

Sur 7428dd56, deux onglets du même espace de travail affichent index.html. Après la sauvegarde de Draft-A, l’un restaure le point Restore-A. L’autre affiche encore Draft-A au retour sur l’onglet. Rouvrir le fichier révèle le contenu restauré.

## 💻 Codé

La restauration synchronisée signale sa réussite sur le canal du projet et de l’espace de travail. L’éditeur distant relit son fichier sélectionné avec les protections existantes contre les saisies concurrentes.

## ✅ Testé live

Vérification en production en attente.
