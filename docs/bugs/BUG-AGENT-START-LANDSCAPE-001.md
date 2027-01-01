---
id: BUG-AGENT-START-LANDSCAPE-001
section: "Agent et messages"
---

# En paysage, la navigation masque Envoyer dans un projet vide

## 📤 Dispatché

Reproduit sur main 99e768936 dans Chromium mobile, depuis le panneau Agent d’un projet vide.

## Constat

À 844 × 390 avec une marge de sécurité basse de 21 px, la navigation commence à 297 px et recouvre Envoyer (298–342 px). À 667 × 375, elle masque également le bas du champ. La carte et les suggestions imposent leur hauteur minimale.

Sur la première version de la branche (1a3648785), dix lignes de texte ne laissaient aux suggestions que 0 px à 667 × 375, 14 px à 844 × 390 et 7 px à 667 × 180. Maj+Tab pouvait atteindre un bouton invisible.

Sur 3939c5547, la rotation directe de 390 × 362 à 667 × 180 perdait la référence de hauteur du clavier. À 568 × 180, les 140 px de réduction ne suffisaient pas. Les onglets recouvraient alors Envoyer. À 481 × 320 avec 47 px de marge de chaque côté, les commandes de gauche empiétaient sur celles de droite.

## 💻 Codé

Correction sur branche. En paysage court, les suggestions défilent à côté du champ. En portrait, le panneau réserve une ligne de commandes et décompte l’encoche une seule fois. Le fil vide libère ses marges. Le paysage court conserve l’état du clavier en rotation et accepte une réduction de 100 px ou plus si la hauteur visible ne dépasse pas 230 px. La barre compacte garde six cibles de 44 px. La régression est couverte dans clavier-ios-hauteur-de-repos.spec.ts.

## ✅ Testé live

☐ À vérifier sur appareil avec clavier natif. Ouvrir un projet vide, saisir dix lignes, pivoter en paysage, ouvrir et refermer le clavier, faire défiler les suggestions jusqu’à la dernière, puis la cibler par Maj+Tab depuis le champ. Vérifier son accessibilité, le retour au champ par Tab, le texte et le bouton Envoyer.
