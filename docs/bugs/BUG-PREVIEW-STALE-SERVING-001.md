---
id: BUG-PREVIEW-STALE-SERVING-001
section: "Agent et messages"
---

# Un aperçu reste sur une réponse 502 après le retour du serveur

## 📤 Dispatché

Reproduit sous Chromium sur 10aa27f09 et 57847cb8c. La sonde passe de 502 à 200. L’iframe reste sur 502 après 22,5 s.

Sur 0301588ad, le passage à ready efface également une saisie et le compteur d’une page saine, sur la même origine comme sur une autre.

## 💻 Codé

Correctif local uniquement. Le parent mémorise le focus du cadre même après le retour à la barre d’outils. Une relance automatique ou le délai de panne ne doit pas remplacer ce cadre. Le changement explicite de port ou de projet crée un nouveau cadre.

Quand serving reste vrai, une relance sur le passage à ready exige une réponse 502 identifiée dans Resource Timing pour la navigation courante. La relance reste limitée à une fois par cadre. Une sonde positive décrit le serveur et ne valide pas le contenu. Le chemin de démarrage avec sonde négative conserve ses tentatives bornées.

## ✅ Testé live

☐ Pas de validation en production. Essais HTTP sur deux origines locales dans Chromium.

## Reproduction

Exécuter `node preview-port-proof.mjs same fr-FR 390` et varier le scénario, la langue (en-US) et la largeur (1440).

- `same` et `cross` chargent une page saine avant ready. Vérifier le compteur à 123 et le champ à draft123 après ready puis après 22 secondes de sonde négative et le retour du serveur. Une seule navigation 200 est attendue.
- `early` laisse la réponse 502 ouverte jusqu’au retour de la sonde à 200. Sur bc866762, l’iframe reste sur 502 après 22,5 s. Vérifier une seule relance vers 200 à la fin de la réponse. Le signal ready ne vaut que pour la navigation déjà engagée dans ce cadre.
- `stale` expose le statut 502 sur la même origine. Vérifier une seule relance automatique vers 200. `focus` ajoute une prise de focus puis un retour à la barre d’outils. Seul le clic explicite doit alors relancer.
- `opaque` conserve la 502 d’une autre origine jusqu’au clic sur « Actualiser l’aperçu ». Chromium expose un statut nul pour cette réponse comme pour un 200 de cette origine. En l’absence de statut exploitable, le journal indique que le contenu reste non vérifié. Aucun accès au DOM du cadre ni changement de permissions n’est nécessaire.
- `cold` démarre avec une sonde négative, `stable` avec un 200 immédiatement disponible, `visible` avec un signal de contenu avant ready, `down` avec une panne persistante et `project` avec une URL réutilisée par un autre projet. Sans argument, vérifier les changements de port.
