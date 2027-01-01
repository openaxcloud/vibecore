# Qualification locale du panneau Notifications

Base 5a71e3b75932c6a2473a1a491cdc072688da59ee
Candidat local 38a4743c411d16488264f1b97f3904bb44d9f36f
Le bundle Git incrémental requiert la base. Le patch contient les mêmes changements. Seuls les tests changent.

## Résultats et limites

- Vitest, jsdom et fetch simulé, 15 tests du fichier du panneau. Les quatre nouveaux cas couvrent boîte vide, indisponibilité avec commande de reprise, liste mixte avec corps et lien local, marquage individuel confirmé et sauvegarde du réglage de facturation dans l’application. Le remontage reçoit la matrice de la fixture. Le contrôle des courriels de sécurité reste verrouillé.
- Vitest, Fastify inject, Prisma et PGlite local sur disque, un test. Compte et session fictifs. Boîte initialement vide, deux notifications créées en fixture, une marquée lue. Après deux PATCH puis fermeture et réouverture de l’API et du client Prisma, les GET restituent le compteur à 1, la non lue en premier, une date de lecture sur l’autre, le thème sombre et la matrice exacte. Le moteur de base reste ouvert. Le script reprend scripts/skills-proof-database.mjs avec un port dédié et les mêmes exclusions AgentMemory sans rapport avec les tables testées.
- La première tentative de reconnexion immédiate a échoué. Le test laisse 200 ms au socket unique PGlite pour se libérer. Les deux exécutions suivantes sont passées. api-final.log correspond au candidat.
- Le panneau et le contrat API de cette base proposent le marquage individuel ou collectif comme lu. Aucune commande pour remettre en non lu. Aucun ajout de fonctionnalité. Aucun envoi, compte réel, suppression, changement de contrôle ou de quota.
- Pas de parcours navigateur bout en bout, de redémarrage du moteur de base, de build global, de PR, de fusion ni de déploiement.

## Extraits des journaux de qualification

Le contrôle ESLint ciblé et les contrôles TypeScript de l’API et du panneau ont renvoyé le code 0. Le contrôle TypeScript web global a renvoyé le code 2. Les quatre diagnostics hors périmètre figurent ci-dessous. Ces résultats proviennent des essais déjà exécutés sur le candidat.

```text

 RUN  v3.2.6 /workspace/vibecore

 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > renders the notification matrix in professional French 245ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > reverts a failed preference save and retries the intended matrix 129ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > keeps the inbox visible and retries a failed mark-all request 76ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > restores an unread row and offers retry when mark-read fails 52ms
 ✓ app/routes/notifications.async-actions.spec.tsx > keeps unread state until confirmation and ignores stale Mark read 36ms
 ✓ app/routes/notifications.async-actions.spec.tsx > keeps unread state until confirmation and ignores stale Mark all as read 39ms
 ✓ app/routes/notifications.async-actions.spec.tsx > refreshes the bell immediately after individual and bulk inbox reads 192ms
 ✓ app/routes/notifications.async-actions.spec.tsx > refreshes the bell once when the inbox recovers after a retry 40ms
 ✓ app/routes/notifications.async-actions.spec.tsx > inflects the French bell label for 1 unread 20ms
 ✓ app/routes/notifications.async-actions.spec.tsx > inflects the French bell label for 2 unread 17ms
 ✓ app/routes/notifications.async-actions.spec.tsx > inflects the French bell label for 1000000 unread 37ms
 ✓ app/routes/notifications.async-actions.spec.tsx > distinguishes an empty inbox from an outage (unavailable=false) 15ms
 ✓ app/routes/notifications.async-actions.spec.tsx > distinguishes an empty inbox from an outage (unavailable=true) 12ms
 ✓ app/routes/notifications.async-actions.spec.tsx > displays both states and retains the body after confirming a single read 43ms
 ✓ app/routes/notifications.async-actions.spec.tsx > saves only the selected in-app change and displays the returned fixture on remount 129ms

 Test Files  1 passed (1)
      Tests  15 passed (15)
   Start at  19:09:51
   Duration  11.56s (transform 5.55s, setup 60ms, collect 3.05s, tests 1.08s, environment 602ms, prepare 188ms)


 RUN  v3.2.6 /workspace/vibecore/services/api

 ✓ src/tests/notifications-persistence.integration.spec.ts > retains read state and ordinary notification preferences across API and Prisma reopen 17416ms

 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  19:09:47
   Duration  19.18s (transform 9.44s, setup 0ms, collect 233ms, tests 17.42s, environment 0ms, prepare 376ms)

app/components/deploy/DeploymentOverview.tsx(2,20): error TS2307: Cannot find module 'qrcode-generator' or its corresponding type declarations.
app/lib/.server/llm/anthropic-qualification.ts(6,32): error TS2307: Cannot find module '@vibecore/security/src/qualification-stream.mjs' or its corresponding type declarations.
app/lib/.server/llm/anthropic-qualification.ts(296,46): error TS7006: Parameter 'input' implicitly has an 'any' type.
app/lib/.server/llm/anthropic-qualification.ts(296,53): error TS7006: Parameter 'output' implicitly has an 'any' type.
2

```

## Empreintes SHA-256 des journaux sources

```text
5b4fceca0613c7913eda5112600d24d94d6806aa6f2eaf04751e294f478217a1  ui.log
f0de13a0558a5906321a5456379368c19199e1061acfeb19e0380bd2ca756e7f  api-final.log
c14f8cf354a6592a714c151cc4d15a90ea8cd9bf53154797ef224ffa23bbcadf  types-web.log
9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa  lint.log
9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa  types-ui.log
9a271f2a916b0b6ee6cecb2426f0b3206ef074578be55d9bc94f6f3fe3ab86aa  types-api-final.log
```
