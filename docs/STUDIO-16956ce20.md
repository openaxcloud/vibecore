# Studio — qualification locale en HOLD

## Report vérifié

- Source récupérée par SHA dans openaxcloud/vibecore `9cfd835a191d5f925f17f7b2daf6f9c0e9823bcb`.
- Base #1231 et parent direct du report `5a71e3b75932c6a2473a1a491cdc072688da59ee`.
- Candidat local `16956ce20cced0054c729ae0e97c639ecc3e238c`.

La source inclut déjà les libellés de son parent ea27c2bf0. Le cherry-pick seul rencontrait trois conflits dans BaseChat.tsx, chat.ts et chat.spec.ts. Les deux lignées partent de 04e4f68fa. Aucun des 20 fichiers de #1231 ne touche les cinq fichiers Studio. Les conflits ont été résolus en conservant les versions exactes de la source sur ces trois chemins. Aucun autre commit repris séparément.

Contrôles Git sur le candidat avant ajout du rapport, avec B = base et C = source. Les deux comparaisons sont vides et diff --check passe. Le delta sur B compte cinq fichiers, 140 insertions et 36 suppressions.

```sh
git diff --exit-code "$C" HEAD -- $(git diff --name-only "$B" HEAD)
git diff --exit-code "$B" HEAD -- $(git diff --name-only "$B^" "$B")
git diff --check "$B" HEAD
```

## Preuves exécutées hors ligne

ESLint sur les cinq fichiers retourne 0. Vitest retourne 82 succès sur neuf fichiers, dont quatre tests du helper, cinq du catalogue et quatre sur le consensus rejeté. Les six autres suites couvrent des parcours et composants liés à #1231.

```bash
node_modules/.bin/vitest run app/components/chat/{consensus-detail-label.spec.ts,agent-003-consensus-rejete.spec.ts,UserMessage.menu.spec.tsx} app/lib/i18n/catalogs/chat.spec.ts app/lib/chat/first-idea-layout.spec.ts app/routes/{mfa-setup,projects.new,projects.new.model-i18n}.spec.ts app/utils/idee-relayee.spec.ts
```

Contrôle Node complémentaire dans chaque langue sur les catalogues réels et consensusDetailLabel. Les 28 clés chat.copy relevées dans BaseChat.tsx aux lignes 20990–21230 et 21511–21580 sont renseignées. Les 13 codes de détail se résolvent. Les quatre champs préservent chacun les trois chaînes constructor, Nouveau-01 et chat.copy.consensusAgreement.

## Relecture des états du consensus

Les observations suivantes proviennent du code et des catalogues. Aucune interaction dans le panneau n’a été exécutée.

| Situation | Comportement attendu |
| --- | --- |
| Liste absente ou vide | Absente, compteur — et état inconnu. Vide, compteur 0 et « Aucun consensus enregistré pour ce projet » / « No consensus recorded for this project yet ». |
| Résultat | Accepté / Accepted, Rejeté / Rejected, Partiel / Partial, Abstention / Abstained. Score fini de 0 à 1 arrondi en pourcentage. Hors plage ou non fini, —. |
| Ouverture | Sans projet, état inconnu. Avec projet, « Chargement du vote… » / « Loading the vote… ». Une ouverture réussie alimente le cache de la ligne. |
| Erreur | Échec HTTP, identifiant incohérent ou tableaux manquants conduisent au message « Impossible de charger le vote. Refermez cette ligne puis rouvrez-la pour réessayer. » / « Could not load vote details. Close and reopen this row to retry. » La fermeture seule ne relance pas la demande. |
| Détail | Zéro proposition, message dédié. Sinon singularisation à 1, accord, pour, contre et abstentions. Conflits et synthèse conditionnels. Les codes inconnus sont conservés dans le texte. La classe uppercase peut modifier visuellement la casse du type. |

## Limite bloquante

`node scripts/typecheck.mjs` retourne 1 avant tsc. Le contrôle officiel signale qrcode-generator 1.5.2 et jsqr 1.4.0 absents à la racine. Le magasin pnpm configuré ne contient pas l’index verrouillé de jsqr. Aucune installation réseau, substitution ou désactivation de contrôle. Aucun build du candidat validé. Le build déjà présent ne prouve pas le rendu de ce SHA.

Le test tests/e2e/ide-mobile-chrome.spec.ts utilise un projet avec authentification locale et couvre une erreur de mémoire Studio. Il ne qualifie pas le détail du vote. Aucun projet fictif lancé. Restent à vérifier sur une installation complète hors ligne et un banc local isolé avec API et base de test, en FR et EN sur mobile et bureau, les états ci-dessus, les clics de reprise, le cache, les libellés longs, le débordement et la lisibilité. Aucun appel à un modèle, compte réel, changement de droits, publication ou déploiement.
