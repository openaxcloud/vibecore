---
id: BUG-IDE-MOBILE-SECRETS-INITIAL-001
section: "Navigation de l’IDE"
---

## Bug

**Sur mobile, une ouverture directe de Secrets peut enregistrer Éditeur comme onglet actif.**
Dans un espace vierge, ouvrir directement `/projects/:id/ide?panel=secrets` sans passer par le menu. La surface affiche Secrets tandis que le premier enregistrement de disposition indique `ui.activeWorkspacePanel = "editor"`. Le cas se produit dès l’ouverture, sans coupure réseau.

## 📤 Dispatché

☐ Constat distinct de la reprise réseau, documenté pour suivi.

## 💻 Codé

☐ Disposition initiale inchangée.

## ✅ Testé live

☐ Constat local sur données synthétiques uniquement.
