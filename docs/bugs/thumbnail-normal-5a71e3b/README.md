# Miniature automatique — scénario nominal isolé

Base exacte `5a71e3b75932c6a2473a1a491cdc072688da59ee`. Défaut de confirmation non reproduit dans ce périmètre. Aucun changement applicatif. Aucun verdict sur les bandeaux ni sur un environnement client.

Le scénario dérive de `services/screenshotter/src/automatic-thumbnail.real.spec.ts`. Seuls la page HTML statique locale (200) et le parcours du propriétaire fictif sont utilisés. Le nom en .test et la résolution simulée viennent du banc. Le proxy de test sert le document sur 127.0.0.1. Aucune navigation externe demandée.

Le hook React tourne dans JSDOM avec ready et frameRendered fournis à true. La requête relative est transmise en mémoire à l’action BFF avec la session synthétique. La réponse de l’action est sérialisée par le banc. Le routeur web complet et la détection du rendu de l’iframe ne sont donc pas validés. L’API HTTP locale, le capturer, le screenshotter HTTP et Chromium exécutent le vrai traitement. TestApiStore simule les données. L’adaptateur de stockage du banc écrit effectivement sur disque, puis relit le fichier temporaire. Ce répertoire est nettoyé en fin de test. Seule la copie de preuve reste conservée. Aucune persistance durable dans le stockage objet du produit n’est établie.

## Résultats relus

- Vitest 3.2.6, 1 test réussi sur 1. Un document servi, première tentative, aucun rappel d’échec ou d’incertitude.
- POST API HTTP 200 `{"status":"stored","enabled":true}`. Action BFF `{"ok":true,"enabled":true,"status":"stored"}`. Hook `{"status":"stored","attempts":1,"finished":true}`.
- GET propriétaire 200, téléchargement local 200 image/png identique octet par octet au fichier relu. PNG décodé et contrôlé visuellement après le test, 1280 × 800, 12 449 octets. Titre blanc « Synthetic public preview ready » sur fond #142b41.
- SHA-256 du fichier relu et de la copie archivée `398137f590c165b5ba94491d59c22a77d98b0f578b7cdfed11630ae12fdd44d4`.

## Relecture du banc

Les deux fichiers .txt archivent les sources exactes du test ponctuel hors des suites automatiques. Dans la copie isolée de cette base située dans /tmp/thumb-nominal avec les dépendances déjà installées, les emplacements au lancement étaient services/screenshotter/src/nominal.spec.ts et services/screenshotter/nominal.config.ts. Le test écrit la copie de preuve dans /tmp/nominal-proof.png. Commande depuis services/screenshotter dans cette copie dédiée uniquement :

```sh
env -i PATH="$PATH" HOME=/tmp/thumb-nominal SCREENSHOTTER_PROOF_EXECUTABLE=/usr/bin/chromium node_modules/.bin/vitest run --config nominal.config.ts src/nominal.spec.ts
```
