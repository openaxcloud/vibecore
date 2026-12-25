---
id: BUG-IDE-MOBILE-AGENT-START
---

## Bug

Sur la carte de départ de l’Agent, « Aperçu disponible » s’affiche sans contrôle du rendu. « Exécuter l’aperçu » envoie une demande à l’agent. Les icônes du bas sont le seul accès direct aux panneaux Aperçu et Publier sur cet écran.

## 📤 Dispatché

☑ Parcours du premier projet, téléphone et tablette.

## 💻 Codé

☐ main. La branche propose des boutons Fichiers, Aperçu et Publier utilisant la navigation existante. Le bouton Publier ouvre les réglages. Aucune mise en ligne à cette étape.

## ✅ Testé live

☐ Production et Safari sur appareil à vérifier.

## Recette locale

Sur une pile isolée, exécuter les cas « Agent start card » de tests/e2e/first-manual-prompt.spec.ts. Ouvrir un projet sans messages, vérifier l’absence d’annonce de disponibilité, ouvrir chaque panneau depuis la carte puis revenir à l’Agent. Vérifier la destination, la taille des boutons et l’absence d’appel au chat. Distinguer la suggestion envoyée à l’agent du bouton de lancement direct.

Le bouton de lancement perdait aussi son carré d’arrêt en cours de démarrage. La feuille compilée ne contenait pas la classe sélectionnée dynamiquement. Même une fois ce masque généré, la règle générale des boutons occupés mettait son opacité à zéro. Vérifier à la fois le masque et l’opacité dans le navigateur après compilation. La suggestion liée au fichier doit aussi conserver le contraste de son icône, que la règle des blocs de code rendait blanche sur fond clair.

## Suite de la recette

1. Vérifier la persistance avec les correctifs de #1097. Sur le banc local sans environnement d’exécution connecté, le marqueur ajouté dans README.md était absent après retour au tableau de bord et réouverture, avec Ctrl+S comme avec Enregistrer. Aucun accusé d’écriture reçu.
2. Sur iPhone réel, contrôler le clavier, les retours depuis chaque panneau et la visibilité de l’arrêt en cours de démarrage.
3. Vérifier la reprise après rejet d’une modification, avec un projet synthétique et un environnement d’exécution disponible. Distinguer écriture, compilation et premier rendu.
4. Vérifier la publication sur une cible de test autorisée, ouvrir l’URL hors session et contrôler le fonctionnement des formulaires.
