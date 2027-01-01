# Notification de l’accueil avant connexion

Base vérifiée `6df4b33fd6401d8c69c2075796896edd19d70133`.

Sur l’accueil, après conservation de l’idée, le composant émet « Préparation de votre projet… » ou « Setting up your project… » avant de demander la navigation. À ce stade, la page de destination peut encore demander une connexion. L’annonce peut donc laisser croire que la création a démarré.

Le test jsdom saisit une idée fictive dans le composant et intercepte la notification et la navigation. Il simule le passage de `/test/home` à `/test/login`. Les quatre cas vérifient le message et son ordre d’émission pour une application ou un prototype en français et en anglais. Ils échouent sur les anciens textes et passent après correction. Ce test ne mesure ni la durée de visibilité sur la page suivante ni le comportement d’une session réelle.

Seuls les six textes de la notification informative changent dans l’application. Ils indiquent que l’idée est conservée pour la suite et évoquent la connexion au conditionnel. Aucun changement du parcours, du stockage ou des contrôles d’accès.

Vérification locale avec les dépendances présentes, sans connexion réelle, 22 tests réussis.

```sh
node_modules/.bin/vitest run LandingOptimized.relay.spec.tsx marketing-exact-landing-forum.spec.tsx
```
