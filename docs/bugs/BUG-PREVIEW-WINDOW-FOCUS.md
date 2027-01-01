---
id: BUG-PREVIEW-WINDOW-FOCUS
section: "Preview et vignettes"
---

# Focus clavier des options de fenêtre de l’aperçu

## Constat

**Sans port, Tab atteint une commande « Fenêtre » sans effet après avoir sauté « Nouvel onglet ».**

## 📤 Dispatché

☑ #1225, run 53078940496, job 164442808608, preview-desktop-toolbar.spec.ts ligne 143.

## 💻 Codé

☐ Correctif local. Sans URL de base, « Fenêtre » est désactivé et Tab atteint le réglage du cadre.

## ✅ Testé live

☐ Aucun essai en production ou avec compte. Validation locale des composants uniquement.

## Reproduction locale

Chromium 154, composants Preview et FileTree montés côte à côte avec index.html et README.md, état du workbench injecté localement, sans session IDE. Sur le srcdoc sandboxé sans port, ouvrir les options puis presser Tab. Sur 99e76893, le premier bouton « Nouvel onglet » reçoit le focus. Sur e7faf454, la même assertion Playwright expire après 5 s sur un bouton désactivé et le focus est sur « Fenêtre ». Son gestionnaire retourne immédiatement faute de baseUrl.

| Document | Cible de Tab après correction en français et en anglais |
| --- | --- |
| HTML statique sans port | Afficher le cadre de l’appareil / Show device frame |
| Document inaccessible sur un autre port, URL de base connue | Fenêtre / Window |
| Document lisible dans le périmètre de l’aperçu | Nouvel onglet / New tab |

« Fenêtre » ouvre la base du port. « Nouvel onglet » exige l’adresse courante vérifiée. Même sans commande externe, le réglage du cadre reste utilisable. Échap revient au déclencheur et Maj+Tab depuis le déclencheur revient aux journaux. Aucun débordement des commandes observé à 1 440, 1 200 et 1 920 px de large sur 900 px de haut dans ce montage isolé.

## Complément de revue sur 0e9313710

Sans port, les douze préréglages déplaçaient la coche sans ouvrir de fenêtre ni redimensionner le document. Précédent et Suivant restaient actifs malgré l’absence d’historique accessible. Ces commandes sont maintenant désactivées. Le cadre interne est initialement masqué. Son activation puis l’orientation paysage modifient les dimensions du même iframe statique.

Sur le montage Chromium local, l’ancienne assertion acceptait « Window » si « New tab » était désactivé à tort et « Show device frame » si « Window » était désactivé à tort. Le test déduit désormais la cible du document chargé et exige son activation et son focus. Vérification locale par désactivation de chaque cible, puis de tous les boutons. Les ouvertures sont interceptées, sans compte ni test en production.
