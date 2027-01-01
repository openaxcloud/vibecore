---
id: BUG-AGENT-START-LANDSCAPE-001
section: "Agent et messages"
---

# En paysage, la navigation masque Envoyer dans un projet vide

## 📤 Dispatché

Reproduit sur main 99e768936 dans Chromium mobile, depuis le panneau Agent d’un projet vide.

## Constat

À 844 × 390 avec une marge de sécurité basse de 21 px, la navigation commence à 297 px et recouvre Envoyer (298–342 px). À 667 × 375, elle masque également le bas du champ. La carte et les suggestions imposent leur hauteur minimale.

## 💻 Codé

Correction sur branche. Les suggestions défilent dans la place restante. Le clavier ouvert, le fil vide libère ses marges. La régression est couverte dans clavier-ios-hauteur-de-repos.spec.ts.

## ✅ Testé live

☐ À vérifier sur appareil avec clavier natif. Ouvrir un projet vide, saisir du texte, pivoter en paysage, ouvrir et refermer le clavier et vérifier que le champ et Envoyer restent accessibles.
