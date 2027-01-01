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

## Contre-vérification de la PR 1200

Point de départ vérifié sur la branche et la référence de PR avant modification, `ce9d5e174aca07815a8c71fb008590051f87e06b`.

Le composeur utilise désormais une seule liste de paires fichier et URL de données. Chaque retrait vise l’entrée affichée. L’envoi construit les deux représentations à partir de la même sélection, sans rouvrir les fichiers. Une remise à zéro invalide les opérations en cours, y compris un sélecteur ouvert avant la remise à zéro. Remplacer le texte par un message de l’historique abandonne les images du brouillon précédent. La confirmation qui ajoute du texte à un brouillon existant reste une opération d’ajout.

### Essais locaux

Chromium 154, français et anglais, clavier 1440 × 844 et tactile émulé 390 × 844. Les quatre passages utilisent le composant ChatBox, SendButton, le sélecteur et FilePreview. Le banc compile les fonctions de BaseChat et Chat.client directement depuis les fichiers modifiés, notamment `handleSendMessage`, `sendMessage`, le traitement de `vibecore:edit-message` et le rappel `resetChat`. Il remplace les panneaux annexes, la mémoire de projet, la sélection du modèle de projet, le formatage de la consigne et les transports par des doubles locaux. Les appels à `envoyer` et `reload` sont capturés en mémoire. Les données sont des chaînes factices et des PNG de 2 × 2 pixels.

| Action | Résultat vérifié |
| --- | --- |
| Envoi par Entrée ou bouton avec quota refusé | Avertissement, zéro envoi, texte inchangé, aucun appel d’effacement du brouillon |
| Lecture suspendue avec texte saisi | Bouton désactivé, Entrée sans effet, refus également vérifié en appelant directement l’enveloppe, zéro effacement |
| Quota refusé et lecture en cours simultanément | L’enveloppe affiche le refus de quota avant de quitter |
| Remise à zéro dans le même projet puis libération d’une lecture tardive | Aucun retour de l’image prête ou tardive |
| Remplacement depuis l’historique puis libération d’une lecture tardive | Le texte historique est envoyé une fois, sans pièce jointe |
| Première lecture en échec | Le texte et l’image prête restent présents, aucune soumission supplémentaire |
| Toute nouvelle lecture forcée en échec après l’aperçu | L’envoi autorisé réussit sans relire le fichier. Les octets de la partie image et de la pièce jointe concordent |
| Premier tour simple et premier tour avec modèle de projet différé | L’envoi reprend uniquement la sélection initiale. Le texte et l’image ajoutés pendant l’attente restent dans le composeur |
| Remise à zéro avant réponse du sélecteur de modèle | Aucun rechargement tardif |
| Annulation puis dépôt de cinq images et retrait | Aucune image annulée, compteur limité à 4/4, trois aperçus après retrait |

Le test Vitest de retrait termine la lecture B et retire A dans le même lot React, avec le gestionnaire issu du rendu antérieur. Il vérifie le nom et les octets de B. Le test de câblage du quota vérifie séparément le retour dans chacun des deux gardes et leur ordre avant l’envoi et l’effacement du brouillon.

Le banc ne monte pas tout l’IDE. Il ne teste ni l’accès réel à l’écran, ni un dialogue natif, ni le backend, ni la persistance distante, ni le rendu CSS complet. Le navigateur fonctionne hors ligne.

```bash
node_modules/.bin/vitest run app/lib/runtime/ecritures-en-attente-cablage.spec.ts app/components/chat/{ChatBox.toolbar.spec.tsx,ChatBox.i18n.spec.tsx,composer-uniformization.spec.tsx,image-attachments.spec.ts,useImageReads.spec.tsx,late-stored-transcript.spec.ts,fin-de-tour-cablage.spec.ts,FilePreview.spec.tsx,Messages.parsed-projection.spec.tsx,composer-draft.spec.ts} app/components/workbench/ScreenshotSelector.i18n.spec.tsx --maxWorkers=2 --minWorkers=1
```

Résultat local de la contre-vérification — 118 tests réussis dans 12 suites, ESLint sans erreur sur les 11 fichiers TypeScript modifiés, contrôle web `tsc --project tsconfig.web.json --noEmit` et `git diff --check` réussis.

## Création de conversation suspendue avant append

Sur `af2c8de486485b6725577b9b13c205b75031e329`, le test a reproduit deux fois le défaut. Avec un historique local, sans identifiant serveur, envoyer le texte synthétique `old` et `a.png`, suspendre la création, appeler le rappel de confirmation d’effacement du même projet, puis libérer la création. La capture d’append contenait encore `old` et `a.png` en français et en anglais.

La contre-épreuve reprend les fonctions de Chat.client depuis le fichier modifié, y compris la création partagée, l’enveloppe d’envoi, l’arrêt et la remise à zéro. Le montage Chromium hors ligne utilise le composeur ChatBox, un PNG synthétique et des doubles locaux pour les appels réseau, le stockage et append. Le test appelle directement les rappels d’arrêt et d’effacement. Il ne teste pas les dialogues de confirmation de l’IDE ni la persistance distante.

Chaque ligne a été vérifiée en français tactile émulé et en anglais au clavier. Chaque scénario déclenche une seule création simulée.

| Pendant l’attente | Appels à append | Sauvegardes du fil vide |
| --- | ---: | ---: |
| Effacement puis saisie d’un nouveau brouillon | 0 | 1 |
| Arrêt puis saisie d’un nouveau brouillon | 0 | 0 |
| Envoi autorisé sans interruption | 1, avec a.png | 0 |
| Effacement et nouvel envoi avec b.png avant libération | 1, avec b.png uniquement | 0 |
| Deux effacements successifs | 0 | 1 |

Les nouveaux brouillons restent saisis. Lors du nouvel envoi, la lecture tardive de la mémoire destinée à l’archive ne déclenche aucun effacement du nouveau fil.

Les 12 suites précédentes et les suites `active-conversation.spec.ts`, `creation-partagee.spec.ts` et `rattrapage-cablage.spec.ts` totalisent 136 tests réussis. TypeScript web et ESLint sur les fichiers modifiés passent. Les deux commandes de `i18n:check` ont été exécutées directement. `node scripts/i18n/validate-catalogs.mjs` relève 19 293 clés concordantes et `node scripts/i18n/scan-source.mjs --check` valide la référence inchangée. Le lecteur d’images utilise le message localisé fourni par l’appelant pour le rejet de données invalides.
