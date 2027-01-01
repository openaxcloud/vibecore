# Notification de l’accueil avant connexion

Base vérifiée `6df4b33fd6401d8c69c2075796896edd19d70133`.

Après conservation de l’idée, l’accueil émettait « Préparation de votre projet… » ou « Setting up your project… » avant la navigation. La page de destination pouvait encore demander une connexion. Les quatre scénarios locaux FR/EN ont reproduit cette annonce prématurée.

Le premier changement de texte laissait une notification sans action utile. Le correctif cumulatif supprime la notification de réussite et ses libellés. L’avertissement de stockage et l’alerte de transfert non confirmé restent disponibles. Aucun changement de la navigation, de la conservation de l’idée ou des contrôles d’accès.

## Vérification locale

Le test jsdom utilise une idée fictive et simule le passage de `/test/home` à `/test/login`. Il intercepte la navigation, les appels réseau et les notifications. Aucun compte ni navigateur réel.

- En français et en anglais, pour une application et un prototype, le transfert réussi reste silencieux. Le test vérifie aussi la présence de l’idée, du mode et de l’intention de création.
- Une écriture refusée déclenche toujours un avertissement indiquant de ressaisir la description dans les deux langues.
- Cinq cas de transfert non confirmé conservent le brouillon et permettent un nouvel essai. La réussite après cet essai reste silencieuse.

Sur le premier correctif, les neuf assertions de silence échouaient et les deux cas d’avertissement passaient. Après suppression de la notification, les 25 tests ciblés passent et ESLint valide les trois fichiers TypeScript modifiés.

```sh
node_modules/.bin/vitest run LandingOptimized.relay.spec.tsx marketing-exact-landing-forum.spec.tsx ecode-homepage-hero.spec.ts
```
