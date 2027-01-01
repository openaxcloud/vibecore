# Extensions | Revue hors ligne FR et EN

Candidat local `355fd3c90c5fde3a4f934f7538f262730751390f`, parent `5a71e3b75932c6a2473a1a491cdc072688da59ee`. Les lignes renvoient à `app/components/chat/BaseChat.tsx`. Constats sur cet état, sans attribution à la dernière modification.

## Défauts reproductibles

1. **Action réactivée avant confirmation**. Après réponse positive simulée à la soumission, retenir la relecture. Le test instrumenté trouve encore `data-attempt="old"`, `data-busy="false"` et le bouton témoin actif. La relecture silencieuse démarre sans attente (12973), ne prend pas l’état occupé (12496–12498) et le bloc final le libère (13005). Avec ces mêmes propriétés et une entrée sans installation, le rendu isolé propose à nouveau Installer / Install (22164–22187). Risque de deuxième soumission. Aucune seconde écriture tentée. Maintenir l’action indisponible jusqu’à confirmation ou proposer une nouvelle lecture en cas d’échec.
2. **Invitation sans action possible**. Avec deux listes vides et busy faux, aucun formulaire. Le même écran dit « Installez-en une depuis la place de marché ci-dessous. » et « Le catalogue de la place de marché MCP est vide ou indisponible. » En anglais, « Install one from the marketplace below. » et « The MCP marketplace catalog is empty or unavailable. » (22039, 22060, 22142–22146, 22194–22201). Réserver l’invitation aux entrées disponibles. Ce cas de réponse vide est distinct d’une lecture en échec.
3. **Nombre**. Avec installCount égal à 1, le pied de carte affiche « 1 installations » et « 1 installs ». Deux configurations donnent « 2 installé » en français (22067–22068 et 22180, catalogues chat.ts 1584, 2072, 3256). Prévoir « 1 installation », « 1 install » et « 2 extensions installées ».

## Contrôles et limites

- Une entrée disponible propose Installer / Install. Une configuration simulée désactivée reste marquée Installé / Installed au catalogue, réinstallation bloquée, et propose Activer / Enable dans la liste. Activé / Enabled propose Désactiver / Disable. Les deux permettent Supprimer / Remove.
- Pendant busy, actions désactivées, formulaire d’installation marqué invisible, résumé à zéro et invitation initiale masqués. Ancienne entrée en lecture seule sans formulaire. Le rendu statique extrait le composant, utilise les catalogues et remplace les contrôles par des éléments simples. Aucun test visuel du défilement, du CSS ou du focus.
- 20 tests existants réussis (17 domaines, 2 échecs simulés HTTP 503 et enveloppe erreur sous HTTP 200 avec reprise, 1 relecture). 43 autres cas exclus. Une variante supplémentaire confirme le défaut 1 sur le conteneur avec bouton témoin. Le succès des reproductions signifie que les observations sont présentes.
- Aucune extension exécutée, installation, connexion ou requête réelle. Aucune validation globale du produit.

## Reproduction depuis la racine avec les dépendances présentes

Utiliser Node 24 et Vitest 3.2.6. Les sélecteurs limitent les tests aux cas en mémoire. Sur le candidat sans le dossier de preuve, affecter à P le chemin du dossier de preuve dans l’autre arbre Git.

```sh
P=docs/proof/extensions
node "$P/replay.cjs"
node_modules/.bin/vitest run --config "$P/vitest.config.mjs" app/components/project-ide/extension-domain-label.spec.ts app/components/chat/panel-retry-recovery.spec.tsx -t 'extensionDomainLabel|Extensions panel availability|Extensions readback'
DELAY_READBACK=1 node_modules/.bin/vitest run --config "$P/vitest.config.mjs" app/components/chat/panel-retry-recovery.spec.tsx -t 'Extensions readback'
```
