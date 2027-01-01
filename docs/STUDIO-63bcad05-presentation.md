# Studio — trois corrections de présentation

Observations reproduites dans le panneau React isolé sur `3dddf0a20702bcf75a16446f8746fc9c078fe091`, produit identique à `b6d65744de9a0697b196dfd93b3bbdd545337424`. Correction `63bcad05ff807c2bc957c38d88340f82b51e2baf`. Ce contrôle remplace les réserves correspondantes du [rapport initial](STUDIO-b6d65744-jsdom.md).

| Élément | Avant | Après, vérifié dans le DOM |
| --- | --- | --- |
| Bouton désactivé | Rafraîchissant / Refreshing | Actualisation en cours… / Refreshing |
| Carte et section mémoire sans identifiant | Chargement… et Chargement de la mémoire de l'agent… / Loading… et Loading agent memory… | Aucun projet sélectionné. / No project selected. |
| File vide | Le texte affirmait dans les deux langues que les modifications acceptées et rejetées étaient appliquées automatiquement. | Aucune modification de l’IA n’est en attente d’examen. / No AI changes are waiting for review. |

La même clé d’actualisation est utilisée à cinq endroits dans BaseChat. Seul le bouton Studio a été monté. Sans projet, le nombre de lectures mémoire fictives reste à six après les contrôles précédents. Au retour sur le projet fictif, deux lectures supplémentaires ont lieu et le message sans projet disparaît. L’effet de chargement, les appels, les droits, les contrôles et le traitement des modifications sont inchangés.

## Contrôles locaux réussis

Deux parcours React/jsdom FR et EN avec assertions de texte exact, 16 tests Vitest, ESLint et git diff --check. Les journaux exploratoires du test initial sont désormais des assertions.

```sh
node_modules/.bin/tsx --test tests/proof/studio-b6d65744.ts
node_modules/.bin/vitest run app/components/chat/consensus-detail-label.spec.ts app/lib/i18n/catalogs/chat.spec.ts app/lib/i18n/catalogs/base-chat-ast.spec.ts
node_modules/.bin/eslint app/components/chat/BaseChat.tsx app/lib/i18n/catalogs/chat.ts tests/proof/studio-b6d65744.ts
git diff --check 3dddf0a20 HEAD
```

**HOLD navigateur et intégration complète.** Fixtures en mémoire uniquement. Aucun Chromium, réseau applicatif ou modèle. Le test ne démontre pas que le panneau sans projet est accessible dans le parcours complet. Dimensions, contraste, débordement du nouveau texte et restitution par lecteur d’écran restent à vérifier. Build et typecheck globaux non exécutés pour ce correctif.
