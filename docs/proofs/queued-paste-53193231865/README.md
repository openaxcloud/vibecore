# Collage après Stop et échec du suivi

[Base exacte](https://github.com/openaxcloud/vibecore/commit/02dd8295f8e3f48e5ae2a6d2938774a9c2fe06f8) · [Tranche 3](https://github.com/openaxcloud/vibecore/actions/runs/53193231865/job/164723404246) · archive Playwright 18424345139, queued-prompt-auth-reopen, écritures autorisées.

## Ce que montre la trace

Dans les trois instantanés d’échec, le champ actif contient deux exemplaires concaténés. La copie du presse-papiers est correcte. La première reprise permet de dater l’ordre des opérations. Les temps sont arrondis en millisecondes depuis la touche Entrée du suivi.

| Temps | Observation |
| --- | --- |
| 0 | Envoi du suivi après Stop et rechargement |
| +52 | Début du seul POST chat du suivi, réponse 401 fictive |
| +191 | PUT transcript comprenant uniquement la demande précédente, réponse 200 |
| +472 | Clic sur Copy prompt |
| +651 | Le champ contient encore exactement le suivi |
| +652 | Raccourci de collage sans sélection préalable |
| +689 | Le champ contient deux copies |
| +2 039 | Premier PUT transcript comprenant aussi le suivi, réponse 200 environ 14 ms après |

Le scénario vérifie la valeur du presse-papiers, puis colle avant que la sauvegarde du suivi soit confirmée. Le premier accusé ne contient pas son identifiant. Le collage ajoute donc le texte à la saisie encore présente. Il modifie sa révision. Quand l’accusé pertinent arrive, le garde de Chat.client.tsx:1285–1306 protège cette nouvelle saisie. Voir aussi prompt-receipt.ts et Chat.client.tsx:2613–2629, 2712–2716. Le test vérifie le statut de sauvegarde seulement après l’assertion de collage, déjà bloquée ligne 215.

La trace compte deux POST chat en tout, le premier interrompu et un seul suivi. Les PUT de transcription ne sont pas des envois au modèle. Le 412 de métadonnées précède Stop et sa reprise aboutit avant ce parcours. La duplication constatée résulte du moment choisi pour coller. Aucune preuve d’un double envoi ou d’une duplication spontanée du champ.

## Contrôle Chromium hors ligne

```sh
node_modules/.bin/playwright test -c docs/proofs/queued-paste-53193231865/playwright.config.ts
```

Exécuter à la racine avec les dépendances du dépôt. Définir CHROMIUM_PATH si le binaire se trouve ailleurs que dans /usr/bin/chromium. Deux essais réussis. Le montage utilise ChatBox, LLMApiAlert et acceptPromptReceipt du commit, la touche Entrée, le bouton de copie et le collage natif. Les outils annexes sont neutralisés. Le parent React minimal simule la soumission, la garde de révision et les deux réponses. Le compteur mesure les appels du gestionnaire d’envoi du suivi. Le parcours Stop initial, la persistance complète et la réouverture proviennent uniquement des observations disponibles dans la trace officielle.

| Ordre | Texte après confirmation et collage | Envois de suivi |
| --- | --- | --- |
| Coller avant la confirmation du suivi | Deux copies | 1 |
| Attendre la confirmation et le champ vide, puis coller | Une copie | 1 |

Pour stabiliser le scénario, attendre la confirmation du suivi et vérifier que le champ est vide avant de coller. Conserver les contrôles de copie, d’unicité du texte, du nombre d’envois avant et après rechargement et du message unique dans l’historique. Aucun effacement forcé ni remplacement de sélection. Ce lot documente le diagnostic sans modifier le test officiel, le produit ou la persistance.
