# HOLD — statut des journaux de l’aperçu

Candidat exact `62ba408c61a3a978fa0d837db7d77a909cf94b83`, parent `6df4b33fd6401d8c69c2075796896edd19d70133`. Le diff retire l’affectation de staticReady dans Preview.tsx et ajoute un test de découverte du HTML. Le cas initial est corrigé. Le changement de projet sur le même composant conserve un chemin vers « prêt » avant le signal du nouveau document.

## Reproduction

Depuis la racine de cette branche avec les dépendances présentes (Node v24.19.0, Vitest 3.2.6 sous Linux), exécuter

```sh
git diff 62ba408c61a3a978fa0d837db7d77a909cf94b83 HEAD -- app
git show 62ba408c61a3a978fa0d837db7d77a909cf94b83 -- app/components/workbench
bash docs/proof/preview-62ba408c/run.sh
```

Le premier diff doit être vide. Le script assemble temporairement la spec du candidat et les cas joints à côté de Preview.tsx pour conserver les imports et doubles existants. Il supprime sa copie à la sortie. Filtre explicite de tests, aucun serveur lancé. fetch est remplacé en mémoire et rejette les appels, dont les demandes automatiques de vignette. Aucun accès applicatif réseau, compte, port ouvert ou navigateur. Le port 5173 est une donnée fictive du store.

## Résultat attendu sur ce candidat

Sortie 1, 8 succès, 4 échecs, 40 cas ignorés. Les six tests existants sélectionnés passent, dont la découverte du HTML, la priorité des erreurs et l’isolation des anciens diagnostics.

| Cas supplémentaires QA62 | Avant load du nouveau document | Résultat |
|---|---|---|
| static-html, runtime-url (même origine, chemin différent) | loadingWebview | 2 succès |
| static-project, runtime-project | ready | 2 échecs |
| static-project-running, runtime-project-running | ready | 2 échecs |

Monter A, ouvrir les journaux, vérifier le chargement, injecter load puis PREVIEW_ERROR. Réafficher le même composant avec B à contenu ou URL identique. Le nœud et la fenêtre changent. Les variantes running conservent un workspace fictif en cours, les autres laissent le workspace indéfini. Avant tout load de B, puis après load et error sur le nœud détaché et message de l’ancienne fenêtre, la région contient

```text
idePanels.preview.logStatus{"status":"idePanels.preview.ready"}
```

La clé attendue est idePanels.preview.loadingWebview. Les assertions souples permettent de poursuivre. Les événements tardifs ne réintroduisent ni erreur ni statut rendered. Le load courant affiche rendered, un ancien message reste ignoré, une erreur courante s’affiche et résiste à un autre load.

Dans app/components/workbench/Preview.tsx, l’effet d’identité établit loadingWebview (1164–1186), puis celui du changement de projet efface le statut (1452–1466). Le journal utilise alors ready (3864), traduit par « prêt ». Ce chemin est hors du bloc modifié (1849–1854). Le défaut se produit avant les événements tardifs.

Portée limitée à React et jsdom avec événements synthétiques. Le signal load indique uniquement la réception de cet événement. Aucun rendu réel, échec réseau réel, intégration de navigation du parent, build ou déploiement qualifié.
