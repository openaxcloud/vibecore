---
id: BUG-AGENT-SCROLL-RESERVE-001
section: "Agent et messages"
---

# Le fil perd sa dernière ligne en paysage court

## 📤 Dispatché

Revue de e0d2f88 sur #1205 et #1213, avec contrôle du clavier et du focus de #1227.

## Constat

À 568 × 320, la réserve de 52 px restait en bas sans bouton et ne laissait que 23 px au fil. À 844 × 315 avec 21 px de marge basse, le redimensionnement alternait entre 49 et 0 px.

## 💻 Codé

☐ À intégrer sur main. Sur la branche, la présence du bouton commande la marge et le fil partage la largeur avec le composeur en paysage court.

## ✅ Testé live

☐ À vérifier sur appareil avec clavier natif. Remonter le fil, revenir au dernier message et contrôler la dernière ligne avec le clavier ouvert puis fermé.
