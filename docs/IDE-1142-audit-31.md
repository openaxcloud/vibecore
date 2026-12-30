# Audit des panneaux IDE • 28 décembre 2026

La tête de référence pour les numéros de ligne est `537fa85b4f6d2a2f035090bd4ad60c60d221f76e` de la PR 1142. Par rapport à `3c344995cfe3f281699a43c7787cef67612a5bc4`, seuls app/lib/stores/previews.ts et previews.observation-stop.spec.ts changent. Les entrées de navigation et le code de mise en page étaient identiques avant les quatre corrections. Aucune écriture sur la PR, aucun appel à un fournisseur et aucune recette en production. Voir [le registre](../app/lib/ide/panel-registry.ts), [le catalogue](../app/components/chat/project-editor-tool-catalog.ts) et [les entrées mobiles](../app/lib/mobile-ide-tabs.ts).

**Priorités.** P0 protège une configuration privée contre une perte. P1 concerne les actions qui écrivent, bloquent le travail ou peuvent induire en erreur. P2 concerne la lisibilité et les parcours de consultation. Une priorité désigne aussi une vérification à mener, elle ne suffit pas à établir un défaut.

**Portée des verdicts.** Disponible signifie qu’une fonction locale délimitée a été exercée dans le composant. Partiel signifie que des couches ou contrôles ont été vérifiés séparément ou qu’un défaut est avéré. Non testé signifie que je n’ai pas exercé le parcours métier, même si le code et la navigation ont été examinés. Aucune ligne ne certifie une parité de bout en bout. Les droits de chaque rôle réel, la persistance après déconnexion et les services externes restent à qualifier. Les actions synthétiques n’utilisent aucune donnée client.

## Ce qui change la décision

1. **Ports.** Après un GET de configuration en 503, le POST de changement de port principal faisait quand même un PUT. Reproduction FR et EN par la vraie action HTTP cliente de la route vers un serveur local. La correction refuse aussi le 403, l’état malformé et les paramètres invalides. Après rétablissement, le port 5173 est principal et le 3000 reste privé à la relecture. Aucune preuve d’exposition réseau réelle. Une course entre deux modifications concurrentes reste à tester.
2. **Palette et recherche.** Sur la tête, les expressions extraites de BaseChat renvoient zéro résultat pour item21 sur 21 fichiers et checkpoints sur la fiche Snapshots. La palette tronquait avant filtrage. La feuille mobile ne cherchait aucun fichier. Le correctif filtre avant plafond, limite l’affichage mobile aux huit premiers fichiers visibles correspondants et reconnaît les alias du registre. Le menu + du bureau garde seulement les cinq fichiers récents, la palette de fichiers reste le chemin exhaustif.
3. **Verrous.** Le retour false du store entraînait un toast positif et le retrait immédiat de la ligne. Les cases cachées par filtre entraient dans la sélection de masse. La correction compte les confirmations, garde les échecs sélectionnés et exclut les lignes invisibles de l’action. Le déverrouillage ne prouve pas à lui seul la durabilité du stockage local.
4. **Autres pièges repérés à la lecture.** Le chargement Extensions transforme trois refus en listes vides dans la route aux lignes 992–1002. Monitoring absorbe des erreurs vers des objets vides aux lignes 1032–1040. Un refus de copie du lien de partage mobile est journalisé sans explication dans B6460. Ces constats demandent des tests dédiés, aucune mutation de ces services ici.
5. Le test nommé « every panel » dans `tests/e2e/ide-panel-smoke.spec.ts` construit 26 identifiants. Il manque agent, studio, problems, skills et ports. `ide-panel-api-contract.spec.ts` liste 21 services sur 25. Ouvrir une vue ne confirme ni l'action ni sa persistance.

6. **Terminal et Journaux.** Ce banc indépendant fixe une pile de 620 px et réserve 115 px aux commandes pour reproduire une vue utile de 505 px à 1512 × 771. Il exécute le JSX de la pile et de ProjectBottomTerminal, le gestionnaire de redimensionnement et les règles SCSS de la tête, avec des contenus synthétiques. Avant T, 420 px épinglés laissent 85 px, et deux Shell sont visibles. Après T, le tiroir prend au plus 40 % de la pile. Les quatre vues Shell, Sortie, Problèmes et Debug laissent 257 px, 297 px après réduction du tiroir de 40 px, puis 505 px après fermeture. Le second Shell est masqué sur la vue Terminal et le retour à Aperçu restaure le tiroir. Résultats identiques FR/EN et préférences 420/720. Ce test ne mesure ni le contenu du vrai projet, ni l’ouverture de tous les panneaux dans le navigateur connecté.
7. **Hiérarchie.** Journaux et Sortie ouvrent déjà le même panneau. T corrige le bouton Journaux qui fermait le Shell ouvert ou ouvrait le Shell mobile. La commande étiquetée Actualiser les journaux ne faisait que sonder les ports et changeait d’onglet. Elle annonce désormais son effet réel, garde la vue et signale un échec. N reconnaît les recherches Output, Sortie et Console sans remplacer le lien historique console vers Terminal. Publication et Domaines, Agent et Studio, Base de données et Stockage sont rapprochés dans la liste mobile. La surface garde 33 lignes. La simplification à sept destinations métier reste une proposition à arbitrer.
8. **Protection mobile.** N préserve exactement ce bloc et les contrôles d’empreinte. Aucune modification du CSS global.

## Navigation mesurée et simplification

Chaque identifiant conserve `?panel=<id>`. Les 31 clés et les alias sont vérifiés par les tests de registre. Le lecteur de la route de service demande le projet à R474 avant d’appeler le service. Cela ne prouve aucun droit d’écriture. Le retour d’échec commun est traité en B12700 pour HTTP en défaut ou ok faux. Le stockage d’interface passe notamment par B3534–3586 sur mobile et B5982–6049 au bureau. La colonne État indique où chercher la preuve durable.

| Geste depuis l’IDE | Tête 1142 | Proposition locale N | Nature de la mesure |
|---|---|---|---|
| Outils mobiles | + puis outil, 2 pressions, deux sections de 3 et 30 choix | + puis outil, 2 pressions, deux sections conservées, outils apparentés côte à côte | Décompte du code. 33 boutons présents, 31 destinations cliquées dans le JSX avec vérification de la demande de navigation. |
| Fichier précis absent des 20 premiers | Recherche impossible via palette, aucune ligne fichier dans la feuille mobile | Saisir le nom puis une sélection. Sur mobile, +, saisie, touche Tab et Entrée ou toucher | Chromium sur composant isolé. La saisie et Tab puis Entrée ont renvoyé le bon chemin. L’ouverture dans Monaco n’est pas démontrée. |
| Checkpoints | Aucun résultat dans le filtre de fiche isolé | Saisie puis une pression sur Instantanés | Tap réel jusqu’au callback snapshots, en FR/EN |
| Bureau | 9 raccourcis directs, ou + puis une carte parmi 29, réparties en huit catégories. Agent a son dock. | Même nombre de gestes, groupes nommés et alias recherchables | Décompte catalogue, sans mesure du bureau connecté |
| Onglets mobiles | 4 places, 3 par défaut pour Aperçu, Agent et Publication | Inchangés, navigation directe si l’onglet est visible | B619 et B10604, pas de chronométrage |

**Étape suivante proposée, non appliquée.** Garder les raccourcis et offrir huit destinations par tâche, sans écran de sélection intermédiaire. Les 31 sous-outils restent recherchables et chaque lien direct sélectionne son sous-outil avec un titre, un focus visible et Retour fonctionnel. Une barre de recherche, des groupes nommés, des boutons natifs, Échap vers l’ouvreur et le maintien du dernier sous-onglet par projet évitent de refaire un choix. Ne jamais transférer les droits, valeurs secrètes ou confirmations d’un sous-outil à un autre.

- **Agent** regroupe agent, studio et skills. Studio devient le diagnostic de l’Agent.
- **Code** regroupe editor, files, search, locks, problems, packages, git et snapshots. Garder l’arbre et la recherche immédiats, exposer les verrous depuis le fichier.
- **Exécution** regroupe preview, terminal, logs, ports, debugger, workflows et monitoring. Une seule vue Ports dans Connexions, journaux filtrables par exécution.
- **Données** regroupe database, object-storage, env et secrets. Dans Configuration, garder les secrets masqués et séparés des variables ordinaires.
- **Connexions** regroupe integrations et extensions. Décrire clairement la portée compte ou projet avant toute connexion.
- **Publication** regroupe deployments et domains, en conservant la redirection actuelle vers l’onglet Domaines.
- **Projet** regroupe overview, security, activity, collaborators et settings. Proposer les paramètres personnels hors des réglages partagés.
- **Recherche globale** est un raccourci transversal, sans nouvelle clé de panneau. Elle indexe les sept destinations métier et les actions. Ce modèle proposé diffère des huit catégories existantes au bureau.

Références autorisées déjà répertoriées dans [le plan interne](parity/PLAN_PARITE_REPLIT.md#L1301) — [éditeur et outils](https://docs.replit.com/features/editor/editor-and-tools), [Agent](https://docs.replit.com/features/agent/overview), [Aperçu](https://docs.replit.com/features/editor/preview), [données](https://docs.replit.com/features/data-and-storage/development-and-production). Elles servent de repères historiques. Aucun accès à une session Replit ni mesure comparative actuelle du nombre de clics.

## Matrice des 31 identifiants

Les lignes B renvoient à [BaseChat.tsx](../app/components/chat/BaseChat.tsx), R à [la route de service](../app/routes/api.projects.$projectId.ide-panel.$panel.ts) de la tête initiale. Les tests cités par nom court sont indexés ci-dessous. Les candidats E2E sont des fichiers sous tests/e2e, lus pour repérer les couvertures possibles, non exécutés ici. Une ligne vide signifie qu’aucun parcours dédié n’a été identifié dans le périmètre examiné. Les coûts sont des pressions jusqu’à la destination, hors défilement et choix internes. D = bureau, M = mobile. Le coût 2 sur mobile correspond au chemin universel via +, même si un onglet est déjà visible.

| ID | Priorité | État | Destination proposée | Entrée | Fonctions et contrôles | État et accès à vérifier | Code | Tests ciblés | E2E candidat | Défaut, limite ou contrôle restant |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| agent | P1 | Partiel | Agent | D dock / M 2 • chat | Modes, composition, envoi, état du tour, arrêt | Compte et projet, conversation et brouillon distincts | B8423, 10235 | ProjectAgentRunStatus | agent-panel-states | Aucun tour fournisseur. Distinguer génération, écriture, validation et coût. |
| editor | P1 | Partiel | Code | D 2 / M 2 • editor | Monaco, onglets, sauvegarde, division, raccourcis | Fichier sélectionné par projet, brouillon et verrou | B9195 | EditorPanel.i18n, ProjectEditorToolbar | ide-editor-focus-handoff | Le fichier 21 est introuvable via palette avant correction N. Rejouer sauvegarde, conflit et réouverture. |
| preview | P1 | Non testé | Exécution | D 2 / M 2 • preview | Cadre, relancer, inspecter, journaux | Session runtime et arrêt manuel | B9320 | – | workspace-panel-stop | Banc confié à l’intégrateur. Exiger preuve de révision et absence de reprise après Stop. |
| files | P1 | Partiel | Code | D 1 / M 2 • files | Arbre, fichiers masqués, créer, prévisualiser, ouvrir, options | Workspace et sélection mémorisée, reconnexion si échec | B9276, 14217 | FileTree | ide-mobile-file-restore | Le champ mobile promettait des fichiers sans en proposer. N ouvre le chemin visible, vérifier renommage et suppression sur disque. |
| search | P1 | Partiel | Code | D 1 / M 2 • search | Recherche texte, casse, regex, ouvrir ligne, remplacer, enregistrer puis réessayer | Index runtime, brouillon de recherche par volet | B9312 | Search.lifecycle, Search.draft, Search.i18n | – | Résultats tardifs et échecs testés. Contrôler remplacement multi-fichier avec verrou et écriture partielle. |
| locks | P1 | Partiel | Code | D 2 / M 2 • locks | Filtrer fichiers et dossiers, sélectionner, déverrouiller individuellement ou en lot | Store et stockage local par conversation, actualisation 5 s | B9316 | LockManager.i18n | – | Faux succès et sélection masquée reproduits. L conserve les échecs et ne déverrouille que la sélection visible. |
| overview | P2 | Disponible | Projet | D 2 / M 2 • service | Résumé, ressources, technologies, scripts, commits, membres, activité | Lecture projet, chargement progressif, état dégradé | B15662 | ProjectOverviewPanel | – | Présentation seule. Ne pas confondre liste des scripts et exécution. Proposer lien Terminal. |
| studio | P2 | Non testé | Agent | D 2 / M 2 • service | Propositions, réparations, consensus détaillé, mémoire et actualisation | Lecture projet, source indisponible distincte de zéro, préférences séparées | B20507 | – | ide-panel-routing | Test de routage insuffisant. Intégrer au volet Agent sous Historique et diagnostic. |
| problems | P2 | Partiel | Code | D 2 / M 2 • service | Lister diagnostics, ouvrir ligne, accès par tiroir | Diagnostics courants en mémoire, aucune écriture métier | B13331 | problems-panel-surface | ide-problems-panel | Preuve structurelle seule. Cliquer une erreur après renommage et confirmer fichier et ligne. |
| database | P1 | Partiel | Données | D 1 / M 2 • service | Provisionner, schéma, requête, insertion, sauvegarde et restauration | Projet et base, secrets et droit de restauration à confirmer | B23013 | DatabaseStudio.safety, R:database-query-error, R:database-insert-row, R:database-provision-error | ide-db-setup-guard | Garde de configuration et erreurs de route couvertes. Relecture réelle et droits par autre chantier. |
| object-storage | P1 | Partiel | Données | D 2 / M 2 • service | État, bucket, dossier, transfert, déplacement, suppression, export | Projet, URL signée temporaire, progression locale | B18214 | object-storage-status-recovery, R:object-storage.action | – | Erreur de statut et reprise testées. Aucune preuve de contenu téléchargé et relu après déplacement. |
| packages | P1 | Partiel | Code | D 1 / M 2 • service | Choisir gestionnaire, installation depuis manifeste ou par nom, audit, obsolescence | Workspace et historique de 12 exécutions, manifeste requis | B19867 | ports-packages-accessibility, R:execution-outcomes | ide-paquets-cartes-bureau | Changement de gestionnaire sans soumission. Valider le résultat en relisant manifeste et verrou sur disque. |
| skills | P2 | Partiel | Agent | D 2 / M 2 • service | Catalogue, portées, installer, approuver, révoquer, activer, retirer, audit | Projet ou espace disponible, approbations | B19138 | R:skills.action | – | Route testée. Aucun chargement distant. Expliquer portée et approbation avant installation. |
| monitoring | P1 | Partiel | Exécution | D 2 / M 2 • service | Fenêtres 15 min, 1 h, 24 h, chronologie, activité, rafraîchir | Projet et runtime, fenêtre locale | B20903 | projectMonitoring | – | Risque de zéro trompeur si dashboard ou déploiements échouent, route 1032. Rendre les sources indisponibles explicites. |
| ports | P0 | Partiel | Exécution | D 1 / M 2 • service | Port principal, visibilité publique ou privée, même liste dans Terminal | Lecture runtime et configuration projet VIBECORE_PORTS_STATE | B20135 | ports-packages-accessibility, R:terminal-ports-state, R:ports-preserve | – | Écriture après 503 reproduite, risque de perte de confidentialité. P bloque lecture refusée ou corrompue. Aucun test proxy réel. |
| extensions | P1 | Partiel | Connexions | D 2 / M 2 • service | Catalogue MCP, filtre, installer, activer, désactiver, retirer | Installation utilisateur, ancien état projet en lecture seule | B21260 | R:extensions.action | – | Route 992–1002 ramène les refus de catalogue et installations à des tableaux vides. Distinguer panne et catalogue vide. |
| integrations | P1 | Partiel | Connexions | D 2 / M 2 • service | Connexion, déconnexion, webhooks, clés, flux, capacité de synchronisation | Projet et compte, secrets séparés | B22123 | R:integrations-sync | – | Sync indisponible explicitement, aucun succès fictif attendu. Afficher la capacité avant l’action. OAuth hors périmètre. |
| workflows | P1 | Partiel | Exécution | D 2 / M 2 • service | Créer, modifier, supprimer, ordonner les tâches, exécuter, planifier, affecter Run | Configuration projet, historique, planification séparée | B21486 | R:workflows-run-button, R:execution-outcomes | ide-execution-outcomes | Éviter deux boutons Run ambigus. Vérifier prochaine exécution, erreur de tâche et annulation via autre chantier. |
| debugger | P1 | Partiel | Exécution | D 2 / M 2 • service | Configuration, points d’arrêt, expressions, pause, pas, arrêt, réconciliation | Session liée au processus, configuration projet, session inconnue limitée | B23807 | debugger-controls, R:debugger-stop | ide-panel-routing | Commandes distinctes de Node Inspector. Arrêt et états contrôlés, pas de session réelle pas à pas. |
| deployments | P1 | Partiel | Publication | D 1 / M 2 • service | Publier, redéployer, état et URL, journaux, domaines | Projet et autorisation, suivi par identifiant, sauvegarde préalable | B24679 | useDeploymentSubmit, R:deployments-intent, R:deployments-transport | deploy-canonical-navigation | Tester issue inconnue sans double publication, aucune publication réelle. |
| security | P1 | Partiel | Projet | D 2 / M 2 • service | Profil, lancer et annuler scan, constats, export SARIF ou JSON, impression | Projet, état de scan et droits | B23163 | SecurityScanSession, R:security-findings | ide-security-scan-handoff | Distinguer scan absent, incomplet, sans constat. Vérifier téléchargement et annulation en cours. |
| env | P1 | Partiel | Données | D 2 / M 2 • service | Ajouter, éditer, supprimer, importer .env, afficher différence | Variables projet, filtre local, ne pas garder les valeurs de formulaire | B22679 | parse-dot-env, service-panel-filters, R:terminal-env-writes | – | Éviter confusion avec Secrets. Vérifier refus d’écriture et relecture après redémarrage. |
| secrets | P1 | Partiel | Données | D 1 / M 2 • service | Créer, éditer, révéler, copier, chercher les usages, supprimer | Projet et révélation dédiée, masque et état de formulaire | B15849 | ProjectSecretsPanel.handoff, service-panel-filters | – | Ne pas fusionner les droits avec Env. Valider annulation de révélation et absence de fuite après changement de projet. |
| git | P1 | Partiel | Code | D 1 / M 2 • service | GitTab, état, diff, index, commit, branches, synchronisation | Dépôt et workspace, droits et identité séparés | B16171 | GitTab.async, GitTab.discard-guard | git-commit-reel | Aucun Git distant exercé dans le produit. Auth et mutations confiées séparément. |
| activity | P2 | Non testé | Projet | D 2 / M 2 • service | Actualiser, filtrer par acteur et action, développer un événement | Journal projet en lecture, sélection de vue | B16485 | – | – | Tester événement manquant, acteur sans accès et chronologie après une modification réelle. |
| terminal | P1 | Partiel | Exécution | D 1 / M 2 • terminal | Shell, scripts, processus, arrêt, connexions, ports, variables, SSH | Workspace et permissions terminal, état projet des connexions | B13461, 13491 | R:terminal-env-writes, R:terminal-ports-state | workspace-panel-stop | Aucune session PTY distante. Rendre secondaire la configuration. Cas session interrompue à rejouer par intégrateur. |
| logs | P2 | Disponible | Exécution | D 2 / M 2 • service | Console, workflow, système, niveaux, regex, pause, suivi, division, effacer la vue, télécharger | Vue par projet et fenêtre, effacement local réversible | B24175 | ProjectLogsPanel.handoff | ide-logs-clear-reload | Contrôles du composant vérifiés, flux réel non testé. Nommer Effacer la vue, garder Recharger visible. |
| collaborators | P1 | Partiel | Projet | D 2 / M 2 • service | Invitation, commentaire, lien, partage IA et permission terminal | Projet et rôle, brouillon et capacités distinctes | B15863 | CollaborationDraftForm | ide-collaborateurs-bureau | Contrôler refus lecteur et révocation effective dans une seconde session. Copie mobile refusée uniquement journalisée à B6460. |
| domains | P2 | Partiel | Publication | D 2 via Publication / M 2 • service | Section Domaines de Publication, ajouter, configurer, vérifier, copier DNS | Projet et déploiement, vérification externe | B12214, 16196 | useProjectDomains, DomainValue.clipboard | deploy-canonical-navigation | Conserver le raccourci vers la section unique. Aucun DNS réel modifié ou vérifié. |
| snapshots | P1 | Partiel | Code | D 2 / M 2 • service | Créer, historique, résumé des différences, restauration | Projet, sauvegarde et état éditeur après restauration | B15728 | snapshot-editor-refresh.submit, snapshot-editor-workspace-route, R:snapshot-restore.action | snapshot-cancel-focus | Confirmer destination et fichiers modifiés avant restauration. Aucun écrasement réel. |
| settings | P1 | Partiel | Projet | D 2 / M 2 • service | Profil, sessions, préférences, raccourcis, notifications, mémoire, routage IA, clés, compte | Séparer compte, organisation, projet et fenêtre, brouillon et écriture en cours | B16852 | IdeSettingsDraftState, settings-memory-preview, R:settings-scope | – | Pas de suppression ou révocation réelle. Scinder Réglages projet et Mon compte, signaler la portée avant validation. |

## Preuves et limites

Les vérifications ci-dessous ont été faites sur les lots individuels avant consolidation. Les identifiants courts P, T, N et L renvoient respectivement aux ports, au terminal, à la navigation et aux verrous. Les suites se recouvrent, ne pas en additionner les résultats.

La vérification cumulée couvre 859 tests dans 78 fichiers. Le SHA-256 des 45 195 octets du bloc mobile protégé est inchangé, `5a55c8de7b1766eaa27655a705388fedbc465e5d109d2c8891562db24adbd075`. Les tests Chromium FR/EN utilisent des composants isolés. Le formulaire Ports envoie les changements à la route applicative, qui lit et écrit une API HTTP locale synthétique. Un refus 503 ou 403 ne doit déclencher aucun PUT. Le stockage des verrous est simulé pour forcer un refus individuel et un lot partiellement réussi. Dans le tiroir et la palette, les clics utilisent le JSX de BaseChat et les services en aval restent simulés. Ces mesures ne constituent pas un test de l’IDE complet avec un compte connecté.

| Lot | SHA | Contrôles |
| --- | --- | --- |
| 1142 | 537fa85b4f6d2a2f035090bd4ad60c60d221f76e | 353 + 88 = 441 tests sur 45 fichiers de la tête exacte, zéro échec. Tests de composants, fonctions et contrats de source. |
| P | ab996df9a74ebaf38917244d4813f97fe649dc6c | fix/1142-ports-preserve. Rouge 2/2, vert 20/20 sur 3 fichiers, suite étendue 641/641 sur 58 fichiers incluant les régressions UI. Assertions de statut renforcées ensuite et rejouées 2/2. Web tsc vert, lint avec un avertissement préexistant R361. |
| T | fe08f8b89beba74063289181ad9441ca2d56b89f | fix/1142-terminal-layout. 131/131 sur 10 fichiers, TypeScript web et lint sans diagnostic. Chromium 1512 × 771, FR/EN, deux préférences, 4 vues et retour. |
| N | a42999bddf224ee106320f557edcf6e9417f2217 | fix/1142-search-preserve-mobile. 174/174 sur 11 fichiers. TypeScript web et lint sans diagnostic. Chromium protégé, 390/820/1440 × FR/EN. |
| L | d722499adfa7304bd37f28f4c4f646402aa2734e | fix/1142-lock-result. Rouge 3 échecs et 5 succès, vert 39/39 sur 4 fichiers, TypeScript web et lint sans diagnostic. |

La recette initiale de navigation utilise le JSX de résultats et le gestionnaire activateMobileTool extraits de BaseChat, des chemins synthétiques, les catalogues FR et EN, un champ de recherche et un conteneur isolés, une icône Agent de test et le CSS disponible du build précédent. Le premier conteneur de test mal centré a été corrigé, sans modification CSS du produit. Les largeurs intérieures relevées sont 366/366, 760/760 et 760/760 pour scrollWidth/clientWidth. Le 1440 est une feuille mobile forcée dans le banc. Aucun test de lecteur d’écran, des permissions en session réelle ni des boutons externes au composant. Les 33 choix affichés incluent les actions share et commands, hors registre. Les tests de navigation de N activent les callbacks, sans confirmer le rendu métier en aval.

### Recette cumulée

Avec le CSS reconstruit, Chromium a activé les 31 destinations mobiles dans les deux langues à 390, 820 et 1440 px. Les 186 activations ont demandé la bonne surface et la fermeture du menu. La feuille mobile est forcée au-delà de 390 px pour ce contrôle isolé. Le routage vers Domaines a aussi demandé la sous-vue attendue. Dans chaque variante, un toucher sur le résultat de checkpoints ouvre la destination snapshots et Tab puis Entrée sur le résultat item21.ts demande le bon chemin. Dans la palette de bureau, Entrée sélectionne les fichiers 21 et 120 ainsi que les destinations snapshots et logs par alias en FR et EN. L’affichage dans Monaco et les réponses métier après la navigation restent à confirmer dans une session intégrée.

Le build client et SSR, le contrôle TypeScript complet et i18n:check passent. Le lint des fichiers applicatifs changés signale un avertissement préexistant ligne 361 de la route. Le scanner de traduction accepte la référence existante et signale encore 21 occurrences résiduelles hors du lot.

## Index des tests ciblés

Les entrées R du lot P proviennent de la passe de régression sur la branche Ports avec réponses synthétiques ou API locale. Les commandes UI sur la tête 1142 n’exercent pas les mutations réelles déléguées aux autres chantiers.

| Test | Chemin | Cas | Base |
| --- | --- | --- | --- |
| CollaborationDraftForm | app/components/chat/CollaborationDraftForm.spec.tsx | 15 | 1142 |
| DatabaseStudio.connexions | app/components/database/DatabaseStudio.connexions.spec.ts | 5 | 1142 |
| DatabaseStudio.i18n | app/components/database/DatabaseStudio.i18n.spec.tsx | 3 | 1142 |
| DatabaseStudio.safety | app/components/database/DatabaseStudio.safety.spec.tsx | 13 | 1142 |
| DomainValue.clipboard | app/components/deploy/DomainValue.clipboard.spec.tsx | 6 | 1142 |
| EditorPanel.i18n | app/components/workbench/EditorPanel.i18n.spec.tsx | 3 | 1142 |
| FileTree | app/components/workbench/FileTree.spec.tsx | 22 | 1142 |
| GitTab.async | app/components/git/GitTab.async.spec.tsx | 17 | 1142 |
| GitTab.discard-guard | app/components/git/GitTab.discard-guard.spec.ts | 6 | 1142 |
| IdePaletteState | app/components/chat/IdePaletteState.spec.tsx | 29 | 1142 |
| IdeSettingsDraftState | app/components/chat/IdeSettingsDraftState.spec.tsx | 13 | 1142 |
| LockManager.i18n | app/components/workbench/LockManager.i18n.spec.tsx | 5 | 1142 |
| ProjectAgentRunStatus | app/components/project-ide/ProjectAgentRunStatus.spec.tsx | 4 | 1142 |
| ProjectEditorToolbar | app/components/project-ide/ProjectEditorToolbar.spec.tsx | 3 | 1142 |
| ProjectEditorToolbar.i18n | app/components/project-ide/ProjectEditorToolbar.i18n.spec.tsx | 3 | 1142 |
| ProjectLogsPanel.handoff | app/components/chat/ProjectLogsPanel.handoff.spec.tsx | 6 | 1142 |
| ProjectOverviewPanel | app/components/project-ide/ProjectOverviewPanel.spec.tsx | 7 | 1142 |
| ProjectSecretsPanel.handoff | app/components/chat/ProjectSecretsPanel.handoff.spec.tsx | 34 | 1142 |
| R:$panel | app/routes/api.projects.$projectId.ide-panel.$panel.spec.ts | 24 | P |
| R:database-insert-row | app/routes/api.projects.$projectId.ide-panel.database-insert-row.spec.ts | 14 | P |
| R:database-intent-guard | app/routes/api.projects.$projectId.ide-panel.database-intent-guard.spec.ts | 4 | P |
| R:database-provision-error | app/routes/api.projects.$projectId.ide-panel.database-provision-error.spec.ts | 6 | P |
| R:database-query-error | app/routes/api.projects.$projectId.ide-panel.database-query-error.spec.ts | 14 | P |
| R:debugger-stop | app/routes/api.projects.$projectId.ide-panel.debugger-stop.spec.ts | 26 | P |
| R:deploy-provider-error | app/routes/api.projects.$projectId.ide-panel.deploy-provider-error.spec.ts | 5 | P |
| R:deployments-intent | app/routes/api.projects.$projectId.ide-panel.deployments-intent.spec.ts | 4 | P |
| R:deployments-transport | app/routes/api.projects.$projectId.ide-panel.deployments-transport.spec.ts | 15 | P |
| R:execution-outcomes | app/routes/api.projects.$projectId.ide-panel.execution-outcomes.spec.ts | 38 | P |
| R:extensions.action | app/routes/api.projects.$projectId.ide-panel.extensions.action.spec.ts | 10 | P |
| R:integrations-sync | app/routes/api.projects.$projectId.ide-panel.integrations-sync.spec.ts | 39 | P |
| R:object-storage.action | app/routes/api.projects.$projectId.ide-panel.object-storage.action.spec.ts | 8 | P |
| R:perf-fanout | app/routes/api.projects.$projectId.ide-panel.perf-fanout.spec.ts | 4 | P |
| R:ports-preserve | app/routes/api.projects.$projectId.ide-panel.ports-preserve.spec.ts | 2 | P |
| R:provision-wiring | app/routes/api.projects.$projectId.ide-panel.provision-wiring.spec.ts | 3 | P |
| R:security-findings | app/routes/api.projects.$projectId.ide-panel.security-findings.spec.ts | 15 | P |
| R:settings-scope | app/routes/api.projects.$projectId.ide-panel.settings-scope.spec.ts | 2 | P |
| R:skills.action | app/routes/api.projects.$projectId.ide-panel.skills.action.spec.ts | 14 | P |
| R:snapshot-restore.action | app/routes/api.projects.$projectId.ide-panel.snapshot-restore.action.spec.ts | 17 | P |
| R:terminal-env-writes | app/routes/api.projects.$projectId.ide-panel.terminal-env-writes.spec.ts | 8 | P |
| R:terminal-ports-state | app/routes/api.projects.$projectId.ide-panel.terminal-ports-state.spec.ts | 10 | P |
| R:workflows-run-button | app/routes/api.projects.$projectId.ide-panel.workflows-run-button.spec.ts | 6 | P |
| Search.draft | app/components/workbench/Search.draft.spec.tsx | 16 | 1142 |
| Search.i18n | app/components/workbench/Search.i18n.spec.tsx | 3 | 1142 |
| Search.lifecycle | app/components/workbench/Search.lifecycle.spec.tsx | 6 | 1142 |
| SecurityScanSession | app/components/chat/SecurityScanSession.spec.tsx | 5 | 1142 |
| agent-003-consensus-rejete | app/components/chat/agent-003-consensus-rejete.spec.ts | 4 | 1142 |
| command-palette-focus | app/lib/command-palette-focus.spec.ts | 5 | 1142 |
| debugger-controls | app/components/chat/debugger-controls.spec.tsx | 6 | 1142 |
| mobile-ide-tabs | app/lib/mobile-ide-tabs.spec.ts | 6 | 1142 |
| mobile-ide-tabs.i18n | app/lib/mobile-ide-tabs.i18n.spec.ts | 3 | 1142 |
| object-storage-status-recovery | app/components/chat/object-storage-status-recovery.spec.tsx | 7 | 1142 |
| panel-registry | app/lib/ide/panel-registry.spec.ts | 7 | 1142 |
| panel-retry-recovery | app/components/chat/panel-retry-recovery.spec.tsx | 26 | 1142 |
| panel-uniformization-lot8 | app/components/project-ide/panel-uniformization-lot8.spec.tsx | 19 | 1142 |
| panneaux-surfaces | app/lib/panneaux-surfaces.spec.ts | 8 | 1142 |
| parse-dot-env | app/components/chat/parse-dot-env.spec.ts | 13 | 1142 |
| portes-des-panneaux | app/lib/ide/portes-des-panneaux.spec.ts | 16 | 1142 |
| ports-packages-accessibility | app/components/chat/ports-packages-accessibility.spec.tsx | 8 | 1142 |
| problems-panel-surface | app/components/chat/problems-panel-surface.spec.ts | 7 | 1142 |
| project-editor-tool-catalog | app/components/chat/project-editor-tool-catalog.spec.ts | 22 | 1142 |
| project-ide-panel-url | app/utils/project-ide-panel-url.spec.ts | 9 | 1142 |
| projectMonitoring | app/components/chat/projectMonitoring.spec.ts | 23 | 1142 |
| service-panel-filters | app/components/chat/service-panel-filters.spec.tsx | 7 | 1142 |
| settings-memory-preview | app/components/chat/settings-memory-preview.spec.tsx | 2 | 1142 |
| snapshot-editor-refresh.submit | app/components/chat/snapshot-editor-refresh.submit.spec.ts | 7 | 1142 |
| snapshot-editor-workspace-route | app/components/chat/snapshot-editor-workspace-route.spec.tsx | 3 | 1142 |
| useDeploymentSubmit | app/components/deploy/useDeploymentSubmit.spec.tsx | 4 | 1142 |
| useProjectDomains | app/components/deploy/useProjectDomains.spec.tsx | 5 | 1142 |
