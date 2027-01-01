# Réouverture locale du projet statique

Base vérifiée 5a71e3b75932c6a2473a1a491cdc072688da59ee. Le test services/api/src/editor-save-projection.spec.ts est déjà présent dans la base et reste inchangé. La branche ajoute services/api/src/local-project-reopen.spec.ts et les preuves synthétiques. Aucun changement applicatif.

Depuis services/api, avec les dépendances déjà installées

    ../../node_modules/.bin/vitest run --config vitest.config.ts src/local-project-reopen.spec.ts src/editor-save-projection.spec.ts

Les deux tests passent. Après inscription et création du projet fictif via Fastify inject, import de deux fichiers, vérification de l’export initial puis sauvegarde éditeur par POST /projects/:projectId/files/import/zip avec version, session et contenu précédent. Le CSS passe de red à tan à longueur constante. Version 2 puis 3.

Après fermeture de l’API, lecture directe dans un autre processus Node avant toute réhydratation puis comparaison de l’arbre via une nouvelle instance LocalProjectStorage. Nouvelle API, reconnexion et comparaison du ZIP exporté. Le CSS modifié et le HTML inchangé concordent. readback.json contient les valeurs relues extraites du journal local, exclu de la branche. Le répertoire temporaire a été nettoyé.

TestApiStore conserve en mémoire comptes, projet et manifeste. Seuls les fichiers ont été vérifiés sur le système de fichiers local. Aucune conclusion sur un redémarrage complet avec perte de mémoire, PostgreSQL, un volume distant ou la production.
