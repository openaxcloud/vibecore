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

## Double validation et changement de conversation

La contre-épreuve sur `79b4c3f13d9189099c45a990c4c99f0ffca06ba2` a reproduit les deux défauts en français et en anglais. Une deuxième validation pendant la création envoyait le texte sans a.png. Après un premier tour réussi, remplacer l’identifiant dans les métadonnées puis envoyer « next » avec c.png ne produisait aucun deuxième append.

### Identité et préparation

La restauration depuis la mémoire ou la banque serveur dans `useChatHistory` renseigne `chatMetadata`. Le choix d’une archive dans BaseChat écrit les métadonnées du point choisi puis recharge la page. Le contrôle de création, le dernier contrôle d’envoi et la préparation de la requête lisent désormais le même identifiant dans le store. Le remplacement d’un identifiant déjà attribué invalide les préparations du fil précédent. L’attribution initiale reste autorisée.

Le premier envoi réserve la sélection avant toute attente. Le bouton d’envoi reste désactivé et une action distincte permet d’annuler. Après création, les contrôles du fil et du quota précèdent la consommation des images et l’effacement du brouillon. Si la création échoue, un message localisé invite à réessayer avec le texte et la sélection toujours visibles. Une modification de la saisie pendant l’attente protège le nouveau brouillon.

### Résultats hors ligne

Les 13 scénarios suivants ont été exécutés en français et anglais, au clavier sur bureau et en tactile émulé, soit 52 passages réussis dans Chromium 154. Le banc utilise ChatBox, SendButton, FilePreview, les hooks de réservation et de lecture et les fonctions de BaseChat et Chat.client extraites du code testé. Les doubles de création, de stockage et d’envoi ne transmettent rien à un service externe.

| Scénario | Observation |
| --- | --- |
| Validation répétée par Entrée et clic pendant la création | Un seul append avec le texte initial et a.png. La partie image et l’URL de la pièce jointe ont les mêmes octets |
| Remplacement de l’identifiant dans les métadonnées après un premier tour | Le second append utilise le nouveau fil avec « next » et c.png |
| Annulation explicite | Aucun append, texte et image conservés |
| Quota devenu bloquant avant la réponse | Avertissement, aucun effacement. Une nouvelle validation après levée du refus envoie a.png une fois |
| Nouveau texte et b.png pendant l’attente | Seul le texte initial avec a.png part. Le nouveau texte et b.png restent visibles |
| Réinitialisation | Aucun append de l’ancien fil |
| Réinitialisation puis nouvel envoi | Seul le nouveau texte avec b.png part, sans écriture vide tardive |
| Échec de création | Erreur affichée, aucun append, texte et image conservés |
| Retrait de la sélection réservée | Aucun envoi partiel, texte conservé |
| Annulation suivie d’une nouvelle tentative avant la réponse | Seule la nouvelle tentative part, avec son image |
| Premier tour sans modèle de projet | Un envoi avec la sélection |
| Premier tour avec modèle de projet différé | Un envoi avec la sélection initiale, brouillon suivant conservé |
| Annulation du premier tour différé | Aucun envoi, saisie et image conservées |

Les 18 suites ciblées totalisent 163 tests réussis. Les trois suites supplémentaires couvrent le garde d’envoi et les chemins réels de restauration de l’historique avec des doubles de stockage. Les tests de barre d’outils exercent également deux validations dans un même lot React. ESLint et TypeScript web passent. Les deux scripts de `i18n:check` exécutés directement valident 19 296 clés concordantes et la référence de source inchangée.

Le remplacement des métadonnées a été injecté dans le banc navigateur. Les tests du hook d’historique vérifient séparément son alimentation du store. La navigation complète dans l’IDE, le transport du SDK après append, les appareils physiques et la CI distante ne font pas partie de cette preuve locale.

## Persistance du fil après effacement et préparation interrompue

Sur `83c24720800b01a1e093575ddcf03d42e2394988`, le banc a reproduit le cas suivant en français sur mobile émulé. Le fil contient le texte synthétique `local`. Après confirmation de l’effacement, la création reste suspendue. On joint `b.png` au texte `next`, on valide, on libère la lecture de l’archive, puis on bloque le quota et on libère la création. Aucun append et aucune écriture vide. Le module réel de mémoire restitue `local` sous le nouvel identifiant `new`.

Le reset remplace désormais les messages actifs par une liste vide en même temps qu’il retire l’ancien identifiant. L’archivage ne touche plus aux messages actifs. La génération est marquée acceptée après les contrôles du fil, du quota et de la sélection, juste avant append. Ce point constate l’acceptation par le composeur, sans présumer du succès du transport. Le garde de l’écriture vide est revérifié à la sortie de la file puis après l’attente IndexedDB. Une préparation en cours n’empêche plus l’effacement.

### Protocole de vérification locale

Le banc temporaire Chromium utilise le vrai ChatBox et les rappels extraits des sources du composeur. Les quatre configurations combinent français et anglais, écran tactile émulé de 390 × 844 et clavier de bureau de 1440 × 844. Les fichiers sont synthétiques. Les réponses réseau, le quota et append sont simulés hors ligne.

| Scénario après reset | Résultat vérifié à la réouverture |
| --- | --- |
| Quota refusé, annulation par bouton, arrêt ou échec de création | Aucun append, fil actif vide, saisie et b.png conservés |
| Retrait de b.png pendant la création | Aucun append, fil actif vide, texte conservé sans image |
| Acceptation directe ou nouvelle tentative après levée du refus | Un seul append avec b.png, seul le nouveau message figure dans le fil actif |
| Saisie d’un autre texte et ajout de c.png pendant la préparation | Le premier message accepté reste seul dans le fil. Le nouveau brouillon et son image restent disponibles |
| Lecture de l’archive libérée après acceptation | L’ancien message apparaît uniquement dans l’archive. Le nouveau reste actif |

- 36 essais avec lecture d’archive différée, module `projectIdeMemory` réel, vidage du cache applicatif et relecture depuis localStorage. La copie IndexedDB est simulée dans cette série.
- 32 essais avec archive en cache, file de persistance et corps de `storeMessageHistory` extraits des sources, module `db.ts` réel et IndexedDB natif Chromium. Les huit cas hors lecture différée ferment et rouvrent la base, vérifient les messages ainsi que le nouvel identifiant quand la création aboutit, et relisent aussi la mémoire du projet.
- 52 essais de régression sur les doubles validations, changements de fil, retraits, annulation, quota, brouillons et premiers tours.
- 20 suites Vitest, 220 tests. Deux cas rouvrent la mémoire du projet avec et sans acceptation. Trois cas suspendent l’écriture IndexedDB du hook réel, puis vérifient le comportement en cas de préparation, acceptation ou remplacement de génération.

Ces essais ne montent pas l’IDE complet. Ils ne vérifient ni le service de stockage distant, ni la réponse du modèle, ni les appareils physiques. La réouverture porte sur les deux stockages locaux dans le navigateur.

ESLint sur les cinq fichiers TypeScript modifiés et TypeScript web sans émission passent. Les deux commandes exactes de validation des catalogues et de contrôle des sources de `i18n:check` passent avec 19 296 clés concordantes en français et en anglais, sans changement de référence.

## Rechargement complet pendant l’ouverture du fil

Sur `e2fcdbc2587736ec3c81f2a7efc26eafe3fdcbcb`, le rechargement réel de la page après la notification de succès rétablissait le message synthétique `local` et l’identifiant `old` depuis IndexedDB. La mémoire du projet contenait déjà une liste vide. Le test avait confirmé l’effacement, suspendu la création, puis soumis `next` et `b.png` avant de recharger sans libérer la création.

La confirmation lance maintenant la transaction IndexedDB sans attendre de nouvel identifiant. La notification de succès attend la fin de cette transaction et la sauvegarde de la mémoire du projet. Une ligne vide marquée `historyCleared` interdit la recherche automatique du dernier fil serveur. Une ligne vide ordinaire conserve son mécanisme de récupération. Le prochain enregistrement non vide remplace le marqueur. Les lectures et sauvegardes parties avant la remise à zéro ne peuvent plus réintroduire l'ancien fil dans le hook. Le rafraîchissement ultérieur de l’identifiant reste soumis au contrôle de génération et d’acceptation.

### Banc hors ligne

Le banc temporaire reprend les rappels de confirmation, d’effacement, de préparation, d’envoi et de persistance extraits des sources et monte ChatBox. Il utilise le module de mémoire du projet, localStorage et IndexedDB natif. Playwright recharge le document avec `page.reload()`, puis remonte le vrai hook `useChatHistory` dans le nouveau contexte JavaScript. Le routage, les réponses réseau, la récupération serveur et append sont des doubles. Aucun modèle ni serveur réel n’est sollicité.

Les quatre configurations combinent français et anglais, écran tactile émulé de 390 × 844 et bureau de 1440 × 844. Les données proviennent uniquement du banc.

| Vérification | Résultat |
| --- | --- |
| Rechargement immédiat juste après confirmation, puis essai distinct après notification avec envoi en attente | Fil vide, aucun ancien identifiant, aucun repli sur le dernier fil serveur |
| Retrait de b.png, annulation de préparation, arrêt, quota refusé ou création en erreur | Aucun append, saisie conservée avant rechargement, ancien fil absent après rechargement |
| Acceptation, nouvelle tentative après quota ou modification du brouillon pendant l’attente | Le nouveau message seul est restauré avec le nouvel identifiant |
| Notification de fin de transaction retardée | Aucun succès anticipé. La confirmation tardive conserve le nouveau brouillon, y compris si un envoi a entre-temps été accepté |
| Transaction IndexedDB réellement annulée | Erreur visible et aucune notification de succès |

La vérification du brouillon et des images porte sur le composeur en cours d’utilisation. Elle ne garantit pas la restauration d’un fichier sélectionné après fermeture de la page. Le banc ne monte pas l’IDE entier et ne vérifie ni appareils physiques ni stockage distant.

Le bilan local compte 104 essais Chromium réussis. Les 36 cas de rechargement du composeur et les 16 vérifications de confirmation ou d’erreur incluent 48 rechargements réels et 4 annulations de transaction. Les 52 autres essais couvrent les régressions du composeur et des premiers tours. Les 21 suites Vitest totalisent 242 tests réussis. ESLint sur les cinq fichiers TypeScript et TypeScript web sans émission passent. Les scripts exacts de `i18n:check`, exécutés directement, valident 19 296 clés concordantes et le contrôle des sources sans modification des seuils.
