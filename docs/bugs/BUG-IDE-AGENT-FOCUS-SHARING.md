---
id: BUG-IDE-AGENT-FOCUS-SHARING
---

## Bug

Sur la base locale `99e768936`, à 390 px, les six tabulations suivant le dernier bouton de l’en-tête de Paquets, Git ou Collaborateurs atteignent des boutons de l’Agent recouverts par le panneau actif. Les deux listes de partage de Collaborateurs n’ont aucun nom accessible en français ni en anglais.

## 📤 Dispatché

☑ Reproduction sur données synthétiques locales. Aucun compte créé.

## 💻 Codé

☐ Correctif local uniquement. L’Agent monté en arrière-plan reçoit l’attribut HTML `inert` sur la disposition compacte. Les listes du lien et du partage IA ont des noms localisés distincts. Leurs options et les contrôles des droits restent inchangés.

## ✅ Testé live

☐ Aucune validation en production.

## Recette locale

- À 390 et 768 px, parcourir chaque panneau avec Tab après le bouton d’options de l’en-tête. Ouvrir ensuite Agent avec Entrée depuis la barre d’onglets, parcourir ses boutons et revenir au panneau initial.
- À 1440 px, vérifier que l’Agent et le panneau de travail restent accessibles ensemble.
- Dans Collaborateurs, vérifier les noms des deux listes en français et en anglais, leurs options, leurs valeurs initiales et le retour du focus avec Maj+Tab puis Tab. Ne soumettre aucun formulaire.
- Vérifier les noms des boutons de synchronisation Git et de saisie de l’Agent dans la barre d’état.

## Suivi distinct des cibles tactiles Git

À 390 et 768 px, sans dépôt distant, le badge de synchronisation mesure 24 × 44 px, le sélecteur de branche 33 × 44 px et le lien d’import en français 242 × 17 px. La cible interne est de 44 × 44 px. Aucune modification de géométrie dans ce correctif.

## Résultats locaux

Chromium 154 sur la compilation locale, avec session synthétique et API en lecture seule. Les requêtes vers les fournisseurs et les connexions WebSocket sont bloquées. Les droits serveur ne sont donc pas exercés.

| Largeur | FR sombre et EN clair | Résultat |
| --- | --- | --- |
| 390 et 768 px | Paquets, Git, Collaborateurs | Les six premiers Tab après les options évitent l’Agent. Les 12 allers-retours au clavier conservent le focus visible sur l’onglet choisi. Le premier Tab après les options de l’Agent atteint son contenu actif. |
| 1440 px | Mêmes panneaux | Le champ de l’Agent et ses commandes restent accessibles. Les deux libellés de la barre d’état sont localisés. |
| Trois largeurs | Collaborateurs | Les deux listes sont nommées et accessibles par Maj+Tab puis Tab. Les valeurs initiales restent `viewer` et `comment`. Les options restent identiques. |

Le test `app/components/chat/ide-panel-accessibility.spec.tsx` couvre également le maintien d’un mode IA existant en lecture seule.
