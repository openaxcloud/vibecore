# syntax=docker/dockerfile:1.7
#
# Per-service node Dockerfile.
#
# Build args:
#   DEPS_IMAGE      — fully-qualified deps base image (`...deps:${SHORT_SHA}`)
#                     built once per Cloud Build pipeline. node_modules and
#                     pnpm workspace metadata are already present, so this
#                     stage does NOT run `pnpm install`.
#   PACKAGE_FILTER  — pnpm filter, e.g. `@vibecore/api`
#   START_CMD       — shell command the runtime stage execs as PID 1
#                     (kept in an env var so we can keep a single CMD entry).
#
# Why `FROM ${DEPS_IMAGE}`: the monorepo has ~2200 packages; installing
# them per service ran the previous pipeline at 25-50 min. Sharing one
# install across all 7 services moves that work out of the per-service
# hot path entirely, which is what lets the seven service builds fan out
# in parallel without OOM'ing on E2_HIGHCPU_8 (8 GiB).

ARG DEPS_IMAGE
FROM ${DEPS_IMAGE} AS build
WORKDIR /app

ARG PACKAGE_FILTER

# Source overlay: workspace package.json files were already pinned into
# the deps base; the source trees here add the actual code on top of
# them without disturbing node_modules.
COPY apps ./apps
COPY packages ./packages
COPY services ./services

# `app/` — la source de l'application web — est copiée parce que l'alias `~/*`
# du workspace y pointe (`tsconfig` racine : baseUrl `.`, `~/* -> app/*`), et que
# `apps/admin` s'en sert : `apps/admin/src/i18n.ts` importe
# `~/lib/i18n/catalogs/admin` et `~/lib/i18n/language`, et son `vite.config`
# alias `~` vers `../../app`.
#
# Sans cette ligne le tier `admin` était INCONSTRUCTIBLE (BUG-BUILD-002) :
# `tsc --noEmit` échouait sur deux TS2307 « Cannot find module '~/lib/i18n/…' »
# et cassait `pnpm build`. Le défaut ne se voyait pas en local — le dépôt entier
# y est présent — mais seulement dans le conteneur, dont le contexte s'arrêtait à
# apps/packages/services. Conséquence : l'image admin de production était gelée
# (ef05fea502) pendant que les autres tiers avançaient.
#
# Coût : cette copie n'existe QUE dans l'étage `build`. L'étage `runtime` ne
# reprend que `/runtime` (sortie de `pnpm deploy`), donc les images finales des
# six services construits par ce Dockerfile ne grossissent pas.
COPY app ./app

RUN pnpm --filter "${PACKAGE_FILTER}" build
RUN pnpm deploy --filter "${PACKAGE_FILTER}" --prod --prefer-offline /runtime

# `pnpm deploy --prod` rend un MANIFESTE juste — `/runtime/package.json` déclare
# 4 dépendances et 0 de développement — mais le magasin posé à côté en contient
# 1 461. Mesuré le 2026-10-07 dans l'image admin servie, marche des liens réparée :
# **1 312 atteignables sur 1 461**, 149 mortes.
#
# ⚠️ Deux corrections par rapport au 2026-10-06. La mesure annonçait « 164
# atteignables » : faux d'un facteur huit, marche arrêtée au premier niveau. Et
# `tinypool` 1.1.1 (CVE-2026-104848) n'est PAS morte ici — `vitest@3.2.6` est
# présent dans l'image et pointe vers elle. **Cette CVE ne se ferme pas par
# l'élagage** : elle se ferme en sortant `vitest` de l'image de production.
# L'élagage reste juste et utile ; il ne suffit pas pour admin.
#
# Le script est copié seul, et non via un `COPY scripts/` large : le contexte de
# cet étage est volontairement étroit (voir le commentaire de `COPY app` plus
# haut, BUG-BUILD-002). Épinglé par `tests/guards/elagage-magasin-pnpm.spec.ts`.
COPY scripts/elaguer-magasin-pnpm.mjs ./scripts/elaguer-magasin-pnpm.mjs
RUN node scripts/elaguer-magasin-pnpm.mjs /runtime --supprimer

FROM node:22-bookworm-slim AS runtime
WORKDIR /runtime

ENV NODE_ENV=production
ENV HOST=0.0.0.0
# Put workspace-local binaries (tsx, prisma, etc.) on PATH so START_CMD can
# call them by name. pnpm deploy lands them in /runtime/node_modules/.bin
# but only pnpm/npm script invocations get that on PATH by default.
ENV PATH=/runtime/node_modules/.bin:${PATH}
# Keep the 1.35 client minor; v1.35.10 is built with Go 1.26.10, fixing
# the stdlib version reported by CVE-2026-56857 without a scanner exclusion.
ARG KUBECTL_VERSION=v1.35.10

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
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends ca-certificates curl git openssh-client \
  && curl -fsSLo /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
  && curl -fsSLo /tmp/kubectl.sha256 "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl.sha256" \
  && echo "$(cat /tmp/kubectl.sha256)  /usr/local/bin/kubectl" | sha256sum -c - \
  && rm -f /tmp/kubectl.sha256 \
  && chmod 0755 /usr/local/bin/kubectl \
  && rm -rf /var/lib/apt/lists/*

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

# Keep system maintenance independent of application artifacts and launch command.
COPY --from=build /runtime /runtime
ARG START_CMD
ENV START_CMD=${START_CMD}

USER node
ARG PACKAGE_FILTER
# Exercise the deployed, pruned package as the final image user before any image push.
RUN --network=none --mount=type=bind,source=scripts/qa/check-api-entry.mjs,target=/runtime/check-api-entry.mjs \
    if [ "${PACKAGE_FILTER}" = "@vibecore/api" ]; then node --experimental-vm-modules --import tsx ./check-api-entry.mjs; fi
EXPOSE 3000

CMD ["sh", "-c", "exec $START_CMD"]
