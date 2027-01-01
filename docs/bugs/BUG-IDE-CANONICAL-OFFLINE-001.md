---
id: BUG-IDE-CANONICAL-OFFLINE-001
section: "Navigation de l’IDE"
---

## Bug

**Une coupure réseau peut faire disparaître l’IDE lors d’un changement de panneau sur /@compte/projet.**
Ouvrir Secrets depuis le menu, couper le réseau, choisir Variables puis rétablir la connexion après les échecs de lecture et de sauvegarde. Une requête de revalidation de la racine échoue hors ligne. Après reconnexion, la lecture du panneau et la sauvegarde réussissent mais le panneau reste absent.

## 📤 Dispatché

☑ Reprise de l’IDE déjà ouvert sur l’adresse canonique.

## 💻 Codé

☐ Correctif local en attente d’intégration.

Quand seul le paramètre `panel` change, la navigation conserve la racine de l’IDE comme sur `/projects/:id/ide`. La lecture du panneau suit le circuit habituel de reprise à la reconnexion. Les soumissions, changements de projet, de langue ou d’espace de travail et les revalidations explicites conservent la décision du routeur.

## ✅ Testé live

☐ Aucune vérification en production. En local, vérifier que la valeur modifiée pendant la coupure apparaît après le nouveau GET et que le dernier panneau est sauvegardé une seule fois.
