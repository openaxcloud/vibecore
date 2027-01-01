---
id: BUG-UX-TOUR-MFA-001
---

# Le guide masque la confirmation du mot de passe sur petit écran

## 📤 Dispatché

Reproduit sur la présentation locale de /mfa-setup en français et en anglais à 375 × 667.

## 💻 Codé

AppShell réserve le guide à une demande explicite depuis l’aide sur /mfa-setup et isole sa visibilité de /projects/new.

## ✅ Testé live

Production non testée. Fixtures Chromium hors ligne FR et EN à 375 × 667, 390 × 844 et 1280 × 720. Après correction, aucun guide automatique sur la confirmation ni à la reprise de création. L’aide ouvre le guide et le tableau de bord conserve son ouverture automatique. Aucun parcours d’authentification exécuté.
