# Aperçu PNG dans l’éditeur de projet

Le volet de bureau et l’éditeur mobile affichent le document binaire sélectionné en lecture seule. Le composant reçoit le chemin et la valeur base64 déjà présents dans le document. Il ne charge aucun fichier par chemin ou URL. Il ne crée aucune commande de sauvegarde, de téléchargement ou d’exécution.

Le lecteur accepte les PNG fixes de 4 Mio au plus, avec 4 096 pixels maximum par côté et 8 millions de pixels au total. Il contrôle l’extension, la signature, les dimensions, les limites des blocs, l’en-tête zlib et la fin du fichier. Les marqueurs d’animation sont refusés. Le navigateur décode le Blob local avec le type image/png. Il reste responsable de la validité des pixels. Cette prévisualisation ne certifie pas l’intégrité complète du fichier.

## Vérification locale

- Sélectionner un PNG synthétique à la souris ou avec Entrée dans la bibliothèque, puis au toucher en vue mobile. Vérifier le nom accessible, les dimensions naturelles, la visibilité et l’absence d’outils d’édition du texte.
- Changer de sélection pendant le décodage. L’ancienne image doit disparaître immédiatement. Vérifier la révocation de l’URL Blob au changement de contenu, de fichier et au démontage.
- Vérifier en français et en anglais les messages de chargement, de fichier illisible, de format non pris en charge et de dépassement des limites. Sur mobile, vérifier que le focus rejoint l’aperçu si le bouton de la bibliothèque a disparu.
- Exécuter les tests ciblés avec `pnpm exec vitest run app/components/editor/BinaryPreview.spec.tsx app/components/workbench/EditorPanel.i18n.spec.tsx app/components/ui/SharedUiResidual.i18n.spec.tsx app/components/chat/BaseChat.search-startup.spec.tsx`.
