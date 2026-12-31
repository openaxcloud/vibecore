# Pièces jointes du chat Agent

Base publique vérifiée `99e768936965b21f4461ff811df088a48402d6c4`.

## Reproduction

Dans Chromium 154 hors ligne, monter le sélecteur de BaseChat, les contrôles de ChatBox et FilePreview. Intercepter localement l’appel à `envoyer` de la branche d’ajout de message. Utiliser un PNG synthétique de 2 × 2 pixels et un fichier texte de quatre octets. Retarder le premier `FileReader.readAsDataURL` du sélecteur avec une barrière contrôlée par le test. Libérer la lecture après la première tentative d’envoi.

Avant correction, la capture donnait M1 sans image puis M2 avec `pending.png`. Un dépôt séparé de cinq images affichait `5/4`.

## Observations après correction

| Langue | Fenêtre | Sélecteur, refus du texte et retrait | Lecture lente et annulation | Dépôt de cinq images et dépôt pendant une sélection |
| --- | --- | --- | --- | --- |
| FR | 1440 × 844, clavier | OK | OK | OK |
| EN | 1440 × 844, clavier | OK | OK | OK |
| FR | 390 × 844, tactile émulé | OK | OK | OK |
| EN | 390 × 844, tactile émulé | OK | OK | OK |

- Annuler le sélecteur avec une liste vide conserve le premier aperçu. Retirer la première de deux images garde la seconde et rend le focus au trombone.
- Pendant la lecture, Entrée conserve le texte et le bouton d’envoi est désactivé. Une fois l’aperçu visible, un nouvel envoi explicite produit exactement une pièce jointe PNG pour M1. Le nom, le type et les octets de l’URL de données correspondent au fichier synthétique.
- Annuler la lecture suivante puis la libérer laisse M2 sans pièce jointe. La capture de M2 ne contient que la partie texte.
- Une sélection en attente laisse trois places. Déposer cinq images à ce moment refuse les deux dernières. Après libération, la capture contient quatre pièces jointes. Déposer cinq images sur un brouillon vide en conserve quatre et affiche le refus localisé.

## Portée

Montage local des extraits du composeur et du chemin d’envoi, avec capture en mémoire. Le test exclut le transport, le modèle, le premier tour avec sélection de projet, le dialogue natif du système et le rendu complet de l’IDE. Les tests Vitest du hook et de la barre d’outils couvrent séparément les réservations, l’annulation, le changement de contexte et la protection du texte.

Commande de régression locale sous Bash

```bash
node_modules/.bin/vitest run app/components/chat/{ChatBox.toolbar.spec.tsx,ChatBox.i18n.spec.tsx,composer-uniformization.spec.tsx,image-attachments.spec.ts,useImageReads.spec.tsx} --maxWorkers=2 --minWorkers=1
```

## Résultat dans l’environnement enregistré

Les 63 tests des cinq suites passent. ESLint sur les huit fichiers TypeScript, la compilation isolée des modules modifiés, la vérification du diff et le contrôle web `tsc --project tsconfig.web.json --noEmit` passent également.

Deux liens absents dans `node_modules` ont été rétablis vers les dépendances locales prévues par le verrouillage pnpm, `qrcode-generator@1.5.2` et `packages/security`. Le contrôle TypeScript et les cinq suites ont été relancés après cette réparation locale. Aucun manifeste ni fichier de verrouillage n’a changé.
