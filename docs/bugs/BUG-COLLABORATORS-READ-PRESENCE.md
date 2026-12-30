---
id: BUG-COLLABORATORS-READ-PRESENCE
---

## Bug

Une lecture en erreur affiche une liste vide. Une réponse HTTP tardive peut effacer l’état de connexion du panneau Collaborateurs.

## 📤 Dispatché

☑ Reproduction locale sur 2806bd4f avec réponses synthétiques et client simulé.

## 💻 Codé

☐ Correctif local uniquement. Le panneau attend une lecture réussie et lit l’état de connexion directement sur le client.

## ✅ Testé live

☐ Aucune connexion réelle. La cause de la capture reste inconnue.

## Vérification

Dans panel-retry-recovery.spec.tsx, le groupe « collaborators lifecycle » couvre le GET, les erreurs HTTP et applicatives, la reprise manuelle, la relecture périodique et les libellés de présence. Le message localisé de l’action peut provenir d’une erreur 404 indépendamment du GET.
