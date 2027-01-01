---
id: BUG-PREVIEW-STALE-SERVING-001
section: "Agent et messages"
---

# Un aperçu reste sur une réponse 502 après le retour du serveur

## 📤 Dispatché

Reproduit sous Chromium sur 10aa27f09 et 57847cb8c. La sonde passe de 502 à 200. L’iframe reste sur 502 après 22,5 s.

## 💻 Codé

Correctif local. Un événement de chargement reçu avant la disponibilité du port reste provisoire. Le passage à ready peut relancer une fois le cadre courant, sauf si son contenu a été signalé visible ou si une erreur applicative est présente.

## ✅ Testé live

☐ Pas de validation en production. Essais HTTP sur deux origines locales dans Chromium.

## Reproduction

Exécuter `node preview-port-proof.mjs stale fr-FR 390` puis répéter en anglais (en-US) et à 1440 px. Le serveur local renvoie une réponse 502 avec serving conservé à true, puis répond 200 à la sonde. Attendre deux navigations, 502 puis 200, et aucun succès déclaré dans le journal. Remplacer stale par cold pour serving initialement faux, stable pour un 200 disponible dès l’ouverture, visible pour une page qui signale son contenu avant ready, down pour une panne persistante et project pour réutiliser l’URL sur un autre projet. Sans argument, vérifier les changements de port.

Un cadre d’une autre origine sans signal de contenu ne permet pas de distinguer son statut HTTP depuis l’IDE. Dans le cas ambigu où ready est initialement faux, un document sain sans ce signal peut donc lui aussi subir une relance unique.
