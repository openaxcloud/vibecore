# Collaborateurs — ajout direct d’un compte existant

Candidat local `a8c961d8740055c459062fc858afd6a5a4ad1e45` sur `fb570ecb3b215d89090c3c261ee4d3f62528b21f`, base `5a71e3b75932c6a2473a1a491cdc072688da59ee`. L’objet Git `a12c84dc2dda79ae9859d4eaec5066a6d815abdd` est absent de cette copie. La preuve ci-dessous repose sur les tests locaux du candidat.

L’aide précise que l’accès est immédiat et l’envoi d’invitations indisponible. La barre de l’IDE, son libellé accessible, son infobulle, le conseil de l’aperçu et le bouton du formulaire parlent d’ajout. Seul le message après confirmation de l’action par défaut du panneau change dans le gestionnaire. Les contrôles, rôles, soumissions et autres actions restent identiques.

## Reproduction locale

Avec les exécutables du projet dans le PATH et Chromium 154, la suite autonome utilise la boucle locale, une session fictive et des réponses interceptées. Le lien local vers la dépendance déclarée `qrcode-generator@1.5.2` a été rétabli depuis le répertoire pnpm existant.

```sh
vitest --run app/components/chat/CollaborationDraftForm.spec.tsx
CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium playwright test -c playwright.collaboration-local.config.ts --output=/tmp/add-repeat
```

Les 24 tests du formulaire passent. Ils couvrent notamment les refus, les réponses tronquées et l’absence de nouvelle soumission automatique. ESLint passe sur les huit fichiers modifiés et `git diff --check` ne signale aucun écart.

| Réponse fictive | Résultat attendu dans les deux langues |
| --- | --- |
| 503 | Erreur visible, adresse et rôle Lecteur / Viewer conservés, aucune confirmation. |
| 200 avec `{}` | « Résultat non confirmé » / « Result unconfirmed », mêmes valeurs conservées. |
| 200 avec `{"ok":true}` | « Collaborateur ajouté au projet. » / « Collaborator added to the project. », champ vidé et rôle par défaut rétabli. La liste fictive affiche Bob QA comme lecteur. |

Premier passage avec deux processus, 2/4 réussis. Les deux scénarios à 1440 × 900 passent. À 390 × 900, après rechargement, le badge hors ligne n’a pas été trouvé dans les 20 secondes en FR et EN, avant les essais de soumission.

Relance à délais et critères identiques, 4/4 réussis en 2,9 minutes. Les captures d’erreur et de réussite relues dans les deux langues montrent les bandeaux et le bouton visibles ensemble. À 390 × 900, le rôle reste visible sous le bandeau. À 1440 × 900, Bob QA apparaît avec le rôle choisi, Alice QA reste membre. Le premier échec limite la reproductibilité à froid.

Ces essais de présentation ne vérifient aucune écriture réelle, réception, persistance ou synchronisation entre comptes. La suite avec création de compte n’a pas été exécutée. Aucun build ni contrôle de types global.
