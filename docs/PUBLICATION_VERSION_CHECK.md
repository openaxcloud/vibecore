# Distinguer le brouillon du lien à partager

Le panneau de publication utilise l’environnement de la tentative et son état. Une adresse de prévisualisation peut être accessible sur Internet. La règle d’accès reste indépendante du choix entre aperçu et production. L’interface n’assimile jamais les changements récents du brouillon au contenu du lien.

## Vérifications sur données synthétiques

- [x] Sans historique, afficher le brouillon et l’absence de publication.
- [x] Avec une tentative prête, distinguer Aperçu et Production en français et en anglais. Conserver les indications d’accès propres à chaque adresse.
- [x] En cas d’échec récent, conserver l’échec visible et identifier le lien précédent.
- [x] Dans Chromium à 320 pixels, rouvrir le panneau depuis l’IDE. Pour un aperçu, vérifier le libellé et la mention du brouillon. Refuser la première copie, vérifier le champ manuel puis autoriser la seconde et comparer l’adresse exacte. Le scénario Playwright de publish-url-copy.spec.ts bloque le réseau externe et les mutations de la page.

## Contrôles restant à effectuer avant lancement

- [ ] Avec un environnement de publication autorisé, comparer le contenu du lien au déploiement attendu depuis une autre session. Tester séparément l’accès protégé et l’accès public.
- [ ] Modifier le brouillon puis vérifier la version effectivement servie avant et après republication. Refaire la copie sur Safari physique.

Les essais locaux ne publient rien. Ils ne valident ni la propagation DNS ni la disponibilité d’une adresse publique.
