# Pièces jointes du composer en français et en anglais

Base étudiée `6df4b33fd6401d8c69c2075796896edd19d70133`. Les deux cas ont réussi lors de la qualification locale initiale avec Node 24.19.0, Vitest 3.2.6 et jsdom. Le fichier temporaire a ensuite été reconstitué et mis en forme pour archivage, sans nouvelle exécution.

## Portée des observations

Le sélecteur du composer accepte actuellement uniquement les images. Dans `app/components/chat/BaseChat.tsx`, `handleFileUpload` utilise `image/*` et passe le fichier à `attachImageFile`. La validation refuse les types non image. Un fichier texte ne peut donc pas servir à vérifier le nom ou le retrait sans changer les règles.

| Vérification | Français | Anglais |
| --- | --- | --- |
| Message renvoyé par `decideImageAttachment` pour `note.txt` et `sample.pdf` fictifs | Sélectionnez un fichier image. | Select an image file. |
| Nom et attribut title de l’image préchargée | pixel.png | pixel.png |
| Bouton qui fait disparaître le nom sans envoi | Retirer pixel.png | Remove pixel.png |
| Bouton qui appelle une fois le gestionnaire simulé du sélecteur | Joindre des images | Attach images |

Les tests montent `ChatBox` et `FilePreview` avec une image PNG fictive préchargée dans l’état React après vérification de son type. Ils contrôlent le retrait avant tout envoi. Le sélecteur natif, la lecture du fichier par le navigateur et l’affichage effectif de la notification restent hors de cette vérification. Aucun compte, appel de modèle ou envoi de pièce jointe n’est nécessaire.

## Reproduction locale

Depuis la racine de la branche de preuve, avec les dépendances du dépôt déjà installées, exécuter uniquement les deux cas.

```sh
node_modules/.bin/vitest run --config offline-qa.config.mjs app/components/chat/offline-qa.spec.tsx --reporter verbose
```

Les deux cas attendus sont `ordinary attachments fr` et `ordinary attachments en`.
