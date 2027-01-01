# Réglages Agent — HOLD sur 6df4b33

Candidat sauvegardé sur `HOLD/agent-settings-6df4b33`. Produit testé
`2ba6f6a4ddf8372c9c5fac1dacac887275e52d02`. Seuls le rapport et les tests ont changé depuis.

## Traçabilité

- Source récupérée par Git — `1d8cff2c132af029cc87f5af0c90c12cea7dbd10`. Son ancien rapport est exclu du report.
- #1231 — `5a71e3b75932c6a2473a1a491cdc072688da59ee`, parent de #1232.
- Base main #1232 — `6df4b33fd6401d8c69c2075796896edd19d70133`, parent direct du premier correctif.
- Libellés — `8ce9abe8a6025463e42633aba29c81fce7d280a2` → `ebecc802d0c18a8b7ea1a504dfc70a08beb1014f`.
- Préférences — `3a166125f8e723e77ddc4b4020c18ac475958582` → `2ba6f6a4ddf8372c9c5fac1dacac887275e52d02`.

Report sans conflit. Les deux paires sont identiques selon git range-diff.
Les sept fichiers modifiés sont identiques à ceux du produit source.
git diff --check est passé.

## Essais locaux sur fixtures fictives

Vitest et jsdom, 5 réussites, 18 tests hors sélection. Aucun envoi de message.
Le test bilingue reprend les props et doublures de ChatBox.toolbar.spec.tsx.
Pour chaque langue, I18nextProvider utilise createI18nInstance avec fr ou en.
Chaque cas ouvre les réglages, choisit Lite, démonte ChatBox puis le remonte
avec le même stockage jsdom. fetch est simulé. Un seul PATCH est observé
avec agentMode comme unique clé dans preferences.

| Réponse simulée | Français | Anglais |
| --- | --- | --- |
| 200 | Lite coché, aucun avertissement | Lite coché, aucun avertissement |
| 503 | Lite coché, un avertissement FR | Lite coché, un avertissement EN |

Le cinquième cas existant « keeps one notice » vérifie la conservation du choix
après 503, une erreur réseau simulée puis la disparition de l’avertissement
après confirmation simulée. Ce cas utilise les textes anglais par défaut
avec avertissement NO_I18NEXT_INSTANCE. Les quatre cas bilingues ont chacun
une instance explicite.

## Reproduction

Les quatre cas bilingues sont versionnés dans
`app/components/chat/AgentPreferences6df.spec.tsx` au commit
`c42e41018f32eeb5425a301ce27347bf6e9abcd6`. Le fichier est identique à la copie
temporaire initiale, avec l’empreinte SHA-256
`06f30d3bb534ee125ce93918782fb6cf5d08b255c3c88ca2a6a36fdbac990203`.

Depuis la racine du dépôt avec les dépendances installées, la commande suivante
rejoue ces quatre cas et le cas existant de reprise.

```sh
node_modules/.bin/vitest run app/components/chat/AgentPreferences6df.spec.tsx app/components/chat/ChatBox.toolbar.spec.tsx -t 'fixture preferences|keeps one notice' --reporter=verbose
```

Relecture du résultat après restauration du fichier à cet emplacement — deux
fichiers réussis, cinq tests réussis, dix-huit exclus par le filtre, code de sortie 0.

## Limites

Banc incomplet. Le remontage vérifie la relecture locale. Aucun rechargement
Chromium, essai API ou contrôle de persistance serveur sur ce SHA. Les résultats
du précédent rapport ne sont pas reconduits. Build, lint et typecheck globaux
hors périmètre. Aucune modification des dépendances. Aucun compte réel,
droit, tarif, quota, modèle, service applicatif externe ou environnement de
production sollicité. Aucune PR, fusion ou mise en production.
