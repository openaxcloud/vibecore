# Import GitHub — vérification locale sur #1231

Le blocage initial lié à l’absence du candidat est levé après une récupération Git ciblée de HOLD/import-github-04e4f68 dans openaxcloud/vibecore. Le report est compatible dans le périmètre testé. HOLD pour toute qualification GitHub réelle.

## Identité du report

- Source `ca04226e178823a3092ca6b286d31843a9b7ea04` sur `04e4f68fa9aaed98cff0f4cd1b03d6e84599f1eb`.
- Report `1a290544021e1ab1763436cd47f45e6b44d003bd` sur le parent direct `5a71e3b75932c6a2473a1a491cdc072688da59ee` (#1231). Branche HOLD/import-github-5a71e3b.
- Cherry-pick sans conflit. Même résultat de `git patch-id --stable` pour les deux diffs, `7fce927a4ec9bfc81d106229bf8938dde902cc70`. Les trois fichiers du report sont identiques à la source. ESLint ciblé et `git diff --check` passent.

## Compatibilité sémantique

Le changement distingue dans /import-github une liste vide, une vérification indisponible et une liste de comptes. Le choix public reste disponible par défaut. Le loader conserve le renvoi des redirections de réauthentification et des réponses 401. L’action d’import, les réservations et la destination IDE restent inchangées.

La reprise de l’idée d’accueil de #1231 cible /projects/new. Le report ne touche ni cet état, ni la vérification d’identité, ni la configuration MFA, ni la restitution du premier message. Dans services/api/src/app.ts, le changement de #1231 concerne la restitution de sa mise en page. Les deux parcours n’écrivent pas le même état. Aucun conflit fonctionnel relevé dans ces contrôles.

## Contrôles locaux

Vitest 3.2.6 a validé 72 tests existants répartis sur huit suites.

| Suites | Tests réussis |
| --- | ---: |
| import-github.action, import-github.endpoint, import-routes.i18n | 13 + 3 + 9 |
| mfa-setup, idee-relayee, first-idea-layout | 17 + 10 + 6 |
| projects.new, projects.new.model-i18n | 8 + 6 |

**Interface simulée — 8/8.** Reprise temporaire du banc jsdom de app/routes/import-routes.i18n.spec.tsx. Pour chaque langue FR et EN, vérification de quatre cas avec acme/app, branche main et nom Banc.

| État | Observation |
| --- | --- |
| Liste vide | Message d’absence, sans sélecteur, import public |
| Vérification indisponible | Message avec consigne de rechargement, sans sélecteur, import public |
| Compte disponible, choix initial | Option publique sélectionnée, aucune réservation |
| Compte fictif Banc choisi | Réservation simulée puis transmission de son identifiant à l’import |

Formulaire valide, bouton désactivé et progression pendant la soumission simulée. Les données du formulaire ont été transmises à l’action réelle avec API simulée. Corps des appels vérifiés et redirection vers /@acme/app dans les huit cas. Le routeur était simulé, sans navigation navigateur de bout en bout.

**API locale — 1/1.** Extrait temporaire du banc services/api/src/tests/api.spec.ts avec app.inject, TestApiStore, TestGitProvider et MemoryProjectStorage. Après inscription fictive locale, le POST d’import public de la fixture acme/app sur main a renvoyé 201. Le GET des fichiers du nouveau projet a renvoyé 200 avec README.md et package.json. Le contenu du README en mémoire correspondait à la fixture. Le fournisseur de test fabrique ces fichiers. L’API et la lecture du projet ont été exercées séparément du formulaire, sans clone Git ni persistance démontrée après arrêt.

Les neuf contrôles complémentaires ont utilisé les fixtures existantes dans des fichiers temporaires retirés après exécution. Seuls le report et ce rapport sont conservés dans la branche.

## Limites

Aucun OAuth réel, aucun accès à un dépôt tiers ou privé pour les tests, aucune preuve d’import GitHub réel. Pas de validation visuelle en navigateur, de build, de typecheck global ni de suite complète. Aucun changement de contrôle d’accès, de secret ou de permission. Aucune PR, fusion ou mise en production.
