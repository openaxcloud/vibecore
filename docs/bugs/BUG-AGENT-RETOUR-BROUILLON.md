---
id: BUG-AGENT-RETOUR-BROUILLON
---

# Agent — reprise tardive du brouillon après un aller-retour entre projets

## 📤 Dispatché

Reproduit sur 3cf0c7b6. Une réponse IDE 412 reçue après le retour laisse le bouton absent et la consigne confirmée dans la copie locale.

## 💻 Codé

Branche de sauvegarde uniquement. Suivi du conflit dans le document actif, actualisation du bouton et retrait de la copie vide. Aucune livraison sur main.

## ✅ Testé live

Non vérifié en production. Banc local avec identités fictives et réponses métier simulées.

## Reprise du composeur par conversation

Sur la base 04e4f68fa avec le candidat 059e3cd5, le texte saisi dans A apparaissait à la réouverture de B. Saisir ensuite dans B remplaçait le brouillon de A. Le composeur conserve désormais une copie par onglet, projet, membre et conversation. Le fil sans identifiant dispose de sa propre entrée. Les anciennes entrées sans fil restent intactes. La saisie transmise pendant le chargement reste prioritaire.

À vérifier dans le même onglet en français et anglais, sur mobile et ordinateur. Saisir dans A, rouvrir A, ouvrir B, saisir dans B puis revenir dans A. Vérifier ensuite que le reçu confirmé retire uniquement la révision soumise et que la saisie reste récupérable après une erreur de sauvegarde.
