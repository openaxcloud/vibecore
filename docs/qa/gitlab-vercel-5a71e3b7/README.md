# GitLab et Vercel dans les réglages du compte

Base `5a71e3b75932c6a2473a1a491cdc072688da59ee`, candidat de test `da5769fbe892a230ff52b4b9eead96ba27c27a2d`.
La référence antérieure `0404fd108c1251ba6d86d15ca12e56e8c8bc27dc` est absente des objets locaux. La qualification repose sur les sources de la base et le test de liens déjà présent. Aucun défaut de lien ou de libellé reproduit.

## Résultats et limites

- Les fiches projet en français et anglais proposent le lien commun `/settings/connections`. Le composant ConnectionsTab rendu en français cible `/settings/gitlab` et `/settings/vercel`. Les deux alias existent. La sélection des onglets a été relue dans `app/routes/settings.$tab.tsx` et `ControlPanel.tsx` (235–242). Les onglets complets et la navigation navigateur ne sont pas exécutés.
- GitLabTab (201) monte GitLabOauthConnectButton sans projet. Le clic traverse l’action locale POST `/api/integrations/oauth/gitlab/connect` avec un objet vide. Le test fournit au relais l’URL construite par le connecteur GitLab à partir d’une configuration fictive. Il contrôle les paramètres, l’appel intercepté à window.open et l’attente. Aucun navigateur ouvert, aucun retour OAuth ou échange de code.
- VercelTab (848) monte ConnectorApiKeyConnectButton pour Vercel sans projet. Le formulaire masqué transmet la valeur fictive sans espaces périphériques via l’action POST `/api/integrations/api-key/vercel/configure`. Le test s’arrête en validation avec le service en attente. Séparément, testApiKey lit une réponse utilisateur injectée en mémoire. Aucun compte créé, aucune écriture ni validation fournisseur.
- Les gestionnaires serveur existent dans `services/api/src/app.ts` (13319 et 13560). Leur lecture confirme les deux modes d’authentification. Les tests remplacent apiRequest à la frontière du service. Les contrôles serveur, la persistance et les anciens formulaires de jeton restent hors essai.
- Aucune vérification personnelle équivalente à GitHub dans ces deux fiches projet. Voir `app/components/chat/BaseChat.tsx` (23032–23105) et `app/routes/api.projects.$projectId.ide-panel.$panel.ts` (1099, 3026–3071). Le formulaire générique peut enregistrer une configuration avec connected=false et status=unverified. La synchronisation est indisponible. Aucun formulaire projet soumis.

## Reproduction locale

Node 24.19.0, Vitest 3.2.6, dépendances présentes. Six contrôles réussis, dix-huit cas écartés par le filtre. Extrait Vitest sans codes couleur dans results.txt. ESLint et TypeScript ciblés réussis. Aucun build ni test global.

```sh
env -i PATH="$PATH" HOME=/tmp CI=true node_modules/.bin/vitest run app/components/@settings/shared/connectors/gitlab-vercel.local.spec.tsx app/components/chat/integration-sync-honesty.spec.tsx -t 'local connectors|links only supported' --reporter=verbose
node_modules/.bin/eslint app/components/@settings/shared/connectors/gitlab-vercel.local.spec.tsx
cat >/tmp/qual-ts.json <<'JSON'
{"extends":"/workspace/vibecore/tsconfig.json","compilerOptions":{"typeRoots":["/workspace/vibecore/node_modules/@types","/workspace/vibecore/node_modules"]},"include":["/workspace/vibecore/worker-configuration.d.ts","/workspace/vibecore/app/components/@settings/shared/connectors/gitlab-vercel.local.spec.tsx","/workspace/vibecore/app/**/*.d.ts"]}
JSON
node_modules/.bin/tsc -p /tmp/qual-ts.json
```
