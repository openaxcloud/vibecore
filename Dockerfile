# syntax=docker/dockerfile:1.7
#
# Web (Remix + Vite SSR) production image.
#
# Two build modes:
#   - Cloud Build: pass --build-arg DEPS_IMAGE=<artifact-registry deps tag>.
#     The shared deps base (built once per pipeline) already has
#     node_modules + workspace metadata, so this build skips `pnpm install`
#     and goes straight to `pnpm build`.
#   - Local docker / docker-compose: omit DEPS_IMAGE. The `local-deps`
#     stage below is selected by default and bootstraps pnpm + installs
#     dependencies in-tree.

ARG DEPS_IMAGE=local-deps

# ---- local fallback deps stage ----
# Only built when DEPS_IMAGE is left at its default (i.e. no shared deps
# image is supplied). Cloud Build skips this stage entirely.
FROM node:22-bookworm-slim AS local-deps
WORKDIR /app

ENV HUSKY=0
ENV CI=true

RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
RUN apt-get update && apt-get install -y --no-install-recommends \
        git openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml* ./
RUN pnpm fetch

# ---- build stage ----
FROM ${DEPS_IMAGE} AS build
WORKDIR /app

# CI-friendly env. Also set in the shared deps base; repeated here so the
# Dockerfile is intelligible when read in isolation.
ENV HUSKY=0
ENV CI=true

# Accept (optional) build-time public URL for Remix/Vite.
ARG VITE_PUBLIC_APP_URL
ENV VITE_PUBLIC_APP_URL=${VITE_PUBLIC_APP_URL}

# Runtime mode is resolved in the browser from `import.meta.env.VITE_RUNTIME_MODE`
# (see app/lib/runtime/RuntimeAdapterProvider.ts `getRuntimeMode`). Vite inlines
# VITE_* values at *build* time, so it MUST be a build arg here — setting it only
# in the Helm configmap is a no-op for the client bundle, which then silently
# falls back to WebContainer and never routes through workspace-manager /
# preview-proxy. Left empty by default so a bare `docker build` keeps the
# WebContainer dev default; the prod web Cloud Build (single-web.yaml) passes
# remote-kubernetes. The API base URL defaults to the same-origin `/api/runtime`
# when unset (RuntimeAdapterProvider), so it only needs overriding off-origin.
ARG VITE_RUNTIME_MODE
ENV VITE_RUNTIME_MODE=${VITE_RUNTIME_MODE}
ARG VITE_RUNTIME_API_BASE_URL
ENV VITE_RUNTIME_API_BASE_URL=${VITE_RUNTIME_API_BASE_URL}

# Managed (Replit-parity) mode: the platform admin provides the AI provider
# keys, so the IDE composer must NOT prompt end users for their own per-provider
# API key. `VITE_BYOK_DISABLED` gates that key-entry block (ChatBox.tsx), and
# like every VITE_* value it is inlined by Vite at *build* time — setting it only
# in the Helm configmap is a no-op for the client bundle. So it MUST be a build
# arg here. Left empty by default so a bare `docker build` (dev / self-host)
# keeps BYOK key entry working; the prod web Cloud Build (single-web.yaml)
# passes "true".
ARG VITE_BYOK_DISABLED
ENV VITE_BYOK_DISABLED=${VITE_BYOK_DISABLED}

# Source overlay. When DEPS_IMAGE is the shared deps base, node_modules
# is already populated and this COPY only adds source. When DEPS_IMAGE
# is local-deps, node_modules is absent and we run the install below.
COPY . .

# Install only if the base didn't already provide a linked dependency tree.
# `pnpm fetch` creates node_modules/.pnpm without root .bin links, so checking
# only for node_modules would skip the offline install and leave the framework
# CLI absent. RR7's root .bin is `react-router` (was `remix` pre-migration).
RUN if [ ! -x /app/node_modules/.bin/react-router ]; then \
      pnpm install --offline --frozen-lockfile; \
    fi

# Build the Remix app (SSR + client). Cap V8 well above the runtime
# limit since Vite + Remix peak past 4 GiB while rendering chunks on the
# current bundle (8k+ modules). The E2_HIGHCPU_8 builder has 8 GiB RAM, so
# 6 GiB leaves headroom for Node/OS overhead while clearing the OOM ceiling.
RUN NODE_OPTIONS=--max-old-space-size=6144 pnpm run build

# ---- production dependencies stage ----
FROM build AS prod-deps
RUN pnpm prune --prod --ignore-scripts

# Native TypeScript is an optional tooling peer of Prisma/Valibot, not a web
# runtime requirement. Remove its compiler and platform payloads only after
# rejecting required consumers; keep the positive server boot check below.
RUN node scripts/retirer-compilateur-natif-web.mjs /app --supprimer

# `pnpm prune --prod` ne suffit PAS dans un espace de travail : `node_modules/.pnpm`
# est le magasin PARTAGÉ des 36 projets, et élaguer les liens du projet racine n'y
# ramasse rien. Mesuré le 2026-10-07 dans l'image servie, marche des liens réparée :
# 1 554 entrées dans `.pnpm`, **1 398 atteignables**, 156 mortes — dont
# `@capacitor/android` 8.3.1 (CVE-2026-103922, CRITIQUE), qui vient de `apps/mobile`
# et n'a aucun lien dans l'image web. La porte de vulnérabilité refusait donc le
# déploiement sur du code qu'aucune résolution ne peut charger.
#
# ⚠️ La première mesure annonçait « 154 atteignables » : la marche s'arrêtait au
# premier niveau et déclarait mortes 1 244 entrées VIVANTES. Elle a tué le crochet
# `prisma-migrate` sur `Cannot find module '@prisma/engines'`, et Helm a reverti seul.
#
# Une entrée qu'aucun lien ne résout ne peut pas être requise : la supprimer ne
# change pas ce que le programme charge. Épinglé par
# `tests/guards/elagage-magasin-pnpm.spec.ts`, dont un cas tient précisément la
# marche transitive.
RUN node scripts/elaguer-magasin-pnpm.mjs /app --supprimer

# LE CONTRÔLE POSITIF QUI MANQUAIT : APRÈS ÉLAGAGE, L'IMAGE DOIT DÉMARRER.
#
# Les quatre garde-fous du script vérifiaient la cohérence INTERNE de sa propre
# mesure — un plancher d'atteignables, et `restantes == atteintes`. Les deux
# étaient vrais d'un marquage FAUX. Résultat, trois trous successifs du même
# marcheur découverts en PRODUCTION et non à la construction :
#
#   1. la marche transitive descendait dans `<paquet>/node_modules`, inexistant
#      chez pnpm → crochet `prisma-migrate` mort sur `@prisma/engines` (07/10) ;
#   2. un lien d'entrée venant de `.bin/` désigne un FICHIER, donc ses
#      dépendances n'étaient jamais parcourues (même cause, même correctif) ;
#   3. `.pnpm/node_modules/`, le répertoire HOISTÉ que la résolution CJS
#      traverse, était ignoré → serveur web mort sur
#      `@smithy/util-config-provider`, pod bloqué 10 min, rollback Helm (08/10).
#
# Un garde qui mesure la mesure ne suffit pas. Celui-ci mesure le RÉSULTAT : on
# démarre le serveur réellement livré et on exige une réponse de `/health`.
#
# Viabilité prouvée avant d'écrire cette étape : sondé le 2026-10-08 dans l'image
# web servie, `node ./server.mjs` sans AUCUNE variable d'environnement répond
# `/health` en **14 s**. Le démarrage ne dépend donc pas de la base de données,
# et ce contrôle ne peut pas rougir pour cette raison.
#
# `fetch` global de Node 22 est utilisé plutôt que `curl`, absent de cet étage.
RUN set -e; \
    NODE_ENV=production PORT=3100 HOST=127.0.0.1 node ./server.mjs & srv=$!; \
    ok=0; \
    for i in $(seq 1 40); do \
      if node -e "fetch('http://127.0.0.1:3100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then ok=1; break; fi; \
      sleep 1; \
    done; \
    kill "$srv" 2>/dev/null || true; \
    if [ "$ok" != 1 ]; then \
      echo "ERREUR: apres elagage, le serveur ne repond plus sur /health."; \
      echo "        Une entree encore requise a ete supprimee. NE PAS deployer cette image."; \
      exit 1; \
    fi; \
    echo "OK: le serveur demarre et repond sur /health apres elagage."

# ---- production stage ----
FROM node:22-bookworm-slim AS bolt-ai-production
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
# Cap V8 heap to fit a 512Mi Helm limit with headroom for native allocations.
ENV NODE_OPTIONS="--max-old-space-size=384"

ARG VITE_LOG_LEVEL=debug
ARG DEFAULT_NUM_CTX

ENV VITE_LOG_LEVEL=${VITE_LOG_LEVEL} \
    DEFAULT_NUM_CTX=${DEFAULT_NUM_CTX} \
    RUNNING_IN_DOCKER=true

# ⚠️ `apt-get upgrade` AVANT l'installation, et ce n'est pas du zèle.
#
# Mesuré le 2026-10-06 : la porte de vulnérabilité a refusé le déploiement sur
# `perl-base` 5.36.0-7+deb12u3 (CVE-2026-13221, CRITIQUE), un paquet SYSTÈME
# venu de l'image de base. Sondé dans l'image elle-même :
#
#   * installé                   : 5.36.0-7+deb12u3
#   * publié dans bookworm-security : 5.36.0-7+deb12u4  (index Debian, vérifié)
#   * `bookworm-security` EST déjà dans les sources apt de l'image
#
# Le correctif était donc à portée et n'arrivait pas, pour une raison simple :
# `apt-get install curl` n'installe que `curl`. Il ne met PAS à jour les paquets
# déjà présents. Tout ce que l'image de base embarque reste donc figé à la
# version qu'elle avait au moment de sa publication, failles comprises.
#
# `--only-upgrade perl-base` aurait suffi aujourd'hui et aurait garanti de
# recommencer au prochain CVE système. `upgrade` prend l'ensemble des correctifs
# de sécurité disponibles, ce qui est précisément ce que « image de base à
# jour » veut dire.
#
# Épinglé par `tests/guards/image-de-base-a-jour.spec.ts`.
# curl for the Kubernetes /health probe + Docker HEALTHCHECK.
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*

# `public/` is bundled into `build/client/` by Vite, so it's not copied separately.
COPY --from=prod-deps --chown=node:node /app/build /app/build
COPY --from=prod-deps --chown=node:node /app/node_modules /app/node_modules
COPY --from=prod-deps --chown=node:node /app/package.json /app/package.json
# `server.mjs` est le point d'entree : sans cette ligne l'image se construit et le
# conteneur meurt au demarrage sur ERR_MODULE_NOT_FOUND. Les trois COPY ci-dessus
# etaient suffisants tant que le lanceur vivait dans node_modules.
COPY --from=prod-deps --chown=node:node /app/server.mjs /app/server.mjs
COPY --from=prod-deps --chown=node:node /app/packages/security/src/qualification-attestation.mjs /app/packages/security/src/qualification-attestation.mjs
COPY --from=prod-deps --chown=node:node /app/app/lib/.server/qualification-listener.mjs /app/app/lib/.server/qualification-listener.mjs
COPY --from=prod-deps --chown=node:node /app/legacy-marketing-entry.mjs /app/legacy-marketing-entry.mjs

# CVE-2026-59873 — `tar` CRITIQUE (bombe gzip) dans le node-tar EMBARQUÉ PAR npm.
#
# Mesuré le 2026-09-03 dans l'image réellement servie :
#   7.5.11  /usr/local/lib/node_modules/npm/node_modules/tar/package.json
#   7.5.15  /app/node_modules/.pnpm/tar@.../node_modules/tar/package.json
#
# La seconde est la nôtre et se corrige par un `override` pnpm. La PREMIÈRE non :
# elle appartient à l'image de base `node:22-bookworm-slim`, ce n'est pas une
# dépendance résolue. Elle a bloqué les 7 images à la porte de vulnérabilités et
# figé toutes les livraisons.
#
# npm et corepack ne servent JAMAIS à l'exécution — le conteneur lance `node`
# directement. Les retirer est un correctif réel, pas un contournement : la
# vulnérabilité disparaît ET la surface d'attaque diminue. Préféré à une entrée
# `.trivyignore`, qui aurait affaibli une porte de sécurité pour un outil qui ne
# s'exécute pas.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

# Run as non-root to satisfy podSecurity `runAsNonRoot: true`.
USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD curl -fsS http://localhost:3000/health || exit 1

# `server.mjs` REMPLACE `@react-router/serve`, dont il est le miroir fidele.
#
# Pourquoi remplacer : `GET /api/health` repondait 200, posait un cookie de
# session et n'avait AUCUN `cache-control`. Les routes `/api/*` sont des routes
# de ressource : elles ne passent pas par `entry.server.tsx`. Sur 174 fichiers
# `api.*.ts` il n'existe aucun point de passage commun (114 en `json(`, 20 en
# `Response.json`) — le serveur est le seul endroit qui les couvre toutes, y
# compris celles qui n'existent pas encore.
#
# Le risque de ce remplacement : c'est `@react-router/serve` qui pose le
# `immutable` des assets. Un remplacement qui l'oublie DEMARRE PARFAITEMENT et
# transforme chaque visite en premiere visite. Verifie le 2026-09-07 en lancant
# les DEUX serveurs sur la MEME construction : 1 398 assets, 0 ecart d'en-tete,
# 0 asset sans `immutable` (`scripts/parite-serveur-assets.mjs`), et tenu au
# quotidien par `scripts/serveur-parite-statique.spec.mjs`.
CMD ["node", "./server.mjs"]


# ---- development stage ----
FROM build AS development

ARG VITE_LOG_LEVEL=debug
ARG DEFAULT_NUM_CTX

ENV VITE_LOG_LEVEL=${VITE_LOG_LEVEL} \
    DEFAULT_NUM_CTX=${DEFAULT_NUM_CTX} \
    RUNNING_IN_DOCKER=true

RUN mkdir -p /app/run
CMD ["pnpm", "run", "dev", "--host"]
