---
id: BUG-SKILLS-CATALOG-LOCALE
---

## Bug

Dans Compétences, la catégorie Productivity apparaît en anglais dans la communauté française. La recherche ne reconnaît pas le libellé traduit. Le journal affiche les codes bruts des actions et verdicts. Sur mobile à 390 px, la fin de l’indication de recherche est coupée.

## 📤 Dispatché

☑ Reproduit sur ef9d937e dans Chromium avec une base locale jetable et un projet fictif.

## 💻 Codé

☑ Correction locale des libellés FR/EN, de la recherche par catégorie et du champ de recherche. Les codes d’origine restent recherchables.

## ✅ Testé live

☐ Production non sollicitée. Test local dédié dans tests/e2e/skills-local.spec.ts avec SKILLS_LOCAL_PROOF=1 et le serveur web local au port 22001.
