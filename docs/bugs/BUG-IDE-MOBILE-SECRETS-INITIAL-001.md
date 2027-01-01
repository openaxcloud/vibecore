---
id: BUG-IDE-MOBILE-SECRETS-INITIAL-001
section: "Navigation de l’IDE"
---

## Bug

**Sur mobile, une ouverture directe de Secrets peut enregistrer Éditeur comme onglet actif.**
Dans un espace vierge, ouvrir directement `/projects/:id/ide?panel=secrets` sans passer par le menu. La surface affiche Secrets tandis que le premier enregistrement de disposition indique `ui.activeWorkspacePanel = "editor"`. Le cas se produit dès l’ouverture, sans coupure réseau.

## 📤 Dispatché

☑ Sélection initiale du panneau mobile indiqué par l’URL.

## 💻 Codé

☐ Correctif de branche en attente d’intégration.

La synchronisation de l’URL sélectionnait le service dans la disposition uniquement lors d’un retour ou d’une avance. Elle le sélectionne aussi à l’ouverture directe sans réécrire l’URL. La sélection automatique reste provisoire pendant le chargement pour permettre la restauration des onglets existants.

## ✅ Testé live

☐ Vérification locale sur banc synthétique Chromium FR/EN, mobile et bureau.
