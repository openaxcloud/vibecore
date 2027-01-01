# Données, Notifications, Réglages et Workflows

Source 05243b1b76d5f1a26efc60799f7e5ae992dcb679

Base #1232 6df4b33fd6401d8c69c2075796896edd19d70133, parent #1231 5a71e3b75932c6a2473a1a491cdc072688da59ee

Candidate codex/port-05243b1b-on-6df4b33f à 85cc591a0a79674e965e7a46a765f369af13ea93

## Comparaison Git

Les 11 chemins sont identiques à la source, avec 126 ajouts et 20 retraits par rapport à la base. Aucun fichier du lot Intégrations, Facturation et Ressources. git diff --check passe.

Les 20 fichiers de #1231 et les 3 de #1232 restent identiques à la base. Les deux commits restent ancêtres. Le seul écart entre source et candidate est le patch de #1232.

SHA-256 des sorties git diff --binary, puis correspondance des commits et liste des chemins.

~~~
6df4b33fd6401d8c69c2075796896edd19d70133^ 05243b1b76d5f1a26efc60799f7e5ae992dcb679
e9d3a863d9197e9c72abe479d378e9b5321ec46781562dfdd873f1c8bd341fe7  -
6df4b33fd6401d8c69c2075796896edd19d70133 85cc591a0a79674e965e7a46a765f369af13ea93
e9d3a863d9197e9c72abe479d378e9b5321ec46781562dfdd873f1c8bd341fe7  -
6df4b33fd6401d8c69c2075796896edd19d70133^ 6df4b33fd6401d8c69c2075796896edd19d70133
7c1ee1fdc9188a1915ace9f83ef436c89f15c42cb742695b8e5c92b207d049eb  -
05243b1b76d5f1a26efc60799f7e5ae992dcb679 85cc591a0a79674e965e7a46a765f369af13ea93
7c1ee1fdc9188a1915ace9f83ef436c89f15c42cb742695b8e5c92b207d049eb  -
1:  520e32bd4 = 1:  f1c1a3c74 fix(database): keep the active table mounted across list revalidation
2:  9f7b3ec41 = 2:  8a13c1dbf fix(notifications): clear obsolete read errors after confirmed recovery
3:  e543a743a = 3:  43794d1c5 Confirm project metadata saves in French and English after reload
4:  05243b1b7 = 4:  85cc591a0 fix(ide): distinguish failed workflow and log reads from empty results and wrap log messages
13	6	app/components/chat/BaseChat.tsx
3	3	app/components/chat/panel-retry-recovery.spec.tsx
14	0	app/components/database/DatabaseWorkbench.initial-data.spec.tsx
7	0	app/components/database/DatabaseWorkbench.tsx
2	0	app/lib/i18n/catalogs/project-settings.ts
6	4	app/routes/notifications.async-actions.spec.tsx
2	2	app/routes/notifications.tsx
38	2	app/routes/projects.$projectId.settings.i18n.spec.tsx
28	1	app/routes/projects.$projectId.settings.tsx
7	0	app/styles/ide-mobile-panels.spec.ts
6	2	app/styles/index.scss
~~~

## Présentation et contrats FR/EN

30 tests réussis sur 9 fichiers, 135 cas hors sélection. Les erreurs HTTP 503 et les enveloppes en erreur sous HTTP 200 sont simulées. Les panneaux Workflows et Journaux sont testés sur le composant extrait avec transport fictif. La parité des catalogues complète ces tests sans démontrer chaque interaction dans les deux langues. Le contrôle CSS est statique.

HOLD pour la qualification complète. Aucun parcours réel, build, lint, contrôle global des types ou essai visuel multi-écrans. Aucune action métier réelle.

~~~sh
node_modules/.bin/vitest run app/components/chat/panel-retry-recovery.spec.tsx app/components/database/DatabaseWorkbench.initial-data.spec.tsx app/routes/notifications.async-actions.spec.tsx 'app/routes/projects.$projectId.settings.i18n.spec.tsx' app/styles/ide-mobile-panels.spec.ts -t '(workflows|logs) panel availability|DatabaseWorkbench initial parent response|recovers from failed mark|renders the notification matrix in professional French|confirms a metadata retry|keeps the complete English catalog|renders every project setting|laisse la place au niveau traduit' --reporter=verbose
node_modules/.bin/vitest run app/components/database/DatabaseWorkbench.i18n.spec.tsx app/lib/i18n/catalogs/notifications.spec.ts app/lib/i18n/catalogs/base-chat-ast.spec.ts app/lib/i18n/catalogs/chat.spec.ts -t 'DatabaseWorkbench i18n|notification catalogs|keeps complete typed EN/FR resources|keeps complete key and interpolation parity' --reporter=verbose
~~~

~~~
 ✓ app/styles/ide-mobile-panels.spec.ts > 3. panneau Journaux sur téléphone > laisse la place au niveau traduit et replie les messages longs 2ms
 ✓ app/routes/projects.$projectId.settings.i18n.spec.tsx > project settings i18n > renders every project setting and destructive control in French 233ms
 ✓ app/routes/projects.$projectId.settings.i18n.spec.tsx > project settings i18n > confirms a metadata retry only after the project reloads in fr 72ms
 ✓ app/routes/projects.$projectId.settings.i18n.spec.tsx > project settings i18n > confirms a metadata retry only after the project reloads in en 114ms
 ✓ app/routes/projects.$projectId.settings.i18n.spec.tsx > project settings i18n > keeps the complete English catalog available 24ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > renders the notification matrix in professional French 156ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > recovers from failed mark-all via Try again 104ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > recovers from failed mark-all via Mark read 42ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > recovers from failed mark-read via Try again 64ms
 ✓ app/routes/notifications.async-actions.spec.tsx > notification async action recovery > recovers from failed mark-read via Mark all as read 39ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > renders the real connection immediately without fetching the same list again 39ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > keeps a real empty response empty without fetching or inventing connections 5ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > loads once when mounted independently without a parent response 13ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > refreshes explicitly, preserves real data while pending, then renders the response 62ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > keeps the selected database during automatic revalidation after a manual refresh 29ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > does not hide a failed refresh behind the initial response and retains retry 18ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > accepts later parent updates after onboarding instead of retaining the child response 18ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > reloads once after provisioning even with an initial response 6ms
 ✓ app/components/database/DatabaseWorkbench.initial-data.spec.tsx > DatabaseWorkbench initial parent response > discards selection and previous fetcher responses when the project changes 14ms
 ✓ app/components/chat/panel-retry-recovery.spec.tsx > workflows panel availability > keeps failed data out of the panel until Retry succeeds (HTTP 503) 2029ms
 ✓ app/components/chat/panel-retry-recovery.spec.tsx > workflows panel availability > keeps failed data out of the panel until Retry succeeds (HTTP 200) 34ms
 ✓ app/components/chat/panel-retry-recovery.spec.tsx > logs panel availability > keeps failed data out of the panel until Retry succeeds (HTTP 503) 2003ms
 ✓ app/components/chat/panel-retry-recovery.spec.tsx > logs panel availability > keeps failed data out of the panel until Retry succeeds (HTTP 200) 35ms
 Test Files  5 passed (5)
      Tests  23 passed | 126 skipped (149)
 ✓ app/lib/i18n/catalogs/notifications.spec.ts > notification catalogs > keeps exact English and French key parity 3ms
 ✓ app/lib/i18n/catalogs/notifications.spec.ts > notification catalogs > uses the approved French terminology and plural forms 0ms
 ✓ app/lib/i18n/catalogs/base-chat-ast.spec.ts > BaseChat strengthened-AST catalog > keeps complete typed EN/FR resources with matching interpolation tokens 90ms
 ✓ app/lib/i18n/catalogs/chat.spec.ts > BaseChat EN/FR catalog > keeps complete key and interpolation parity without raw-key aliases 230ms
 ✓ app/components/database/DatabaseWorkbench.i18n.spec.tsx > DatabaseWorkbench i18n > renders the complete French empty state and preserves the Postgres product name 136ms
 ✓ app/components/database/DatabaseWorkbench.i18n.spec.tsx > DatabaseWorkbench i18n > masks raw list and provisioning errors with localized recovery copy 19ms
 ✓ app/components/database/DatabaseWorkbench.i18n.spec.tsx > DatabaseWorkbench i18n > keeps English as the fallback locale 20ms
 Test Files  4 passed (4)
      Tests  7 passed | 9 skipped (16)
~~~
