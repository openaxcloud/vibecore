# Navigation dans le menu + de l’IDE

Au premier accès, le menu + propose quatre raccourcis suivis de cinq catégories (Code source, Exécution, Versions / Publication, Données / Configuration, Projet / Connexions). Le bouton **Tous les outils** affiche la liste complète. **Par catégories** restaure la vue initiale. Le choix s’applique aux volets de l’IDE dans le navigateur courant. Changer de vue vide la recherche et ramène au premier niveau.

| Depuis + | Parcours |
| --- | --- |
| Agent, Aperçu, Fichiers, Exécuter | Choisir directement l’action. Seul Exécuter envoie une demande explicite de démarrage. |
| Autres outils | Choisir une catégorie, puis un outil. La recherche traverse toutes les catégories. |
| Git et instantanés | Choisir Versions / Publication, puis Git ou Instantanés. |
| Publier | Le bouton Publier ou Republier ouvre le panneau en un clic. La recherche « Publier » mène au même panneau. |
| Domaines | Versions / Publication puis Domaines ouvre la section correspondante du panneau de publication. |
| Journaux | Exécution puis Journaux. Les recherches Console, Output et Sortie convergent vers Journaux dans la vue groupée. Le lien historique `?panel=console` reste associé au terminal. |
| Terminal | Exécution puis Shell (Terminal). |
| Clavier | Tab et Maj+Tab circulent dans la boîte de dialogue. Entrée active un bouton. Retour restitue le focus à la catégorie. Échap ferme le menu. |

Les 31 identifiants du registre restent adressables. La liste complète mobile et tablette présente aussi Partager et Commandes, soit 33 entrées. Sur le bureau, elle présente les 31 destinations et Exécuter, avec les fichiers récents à part. Les raccourcis permanents de l’IDE restent disponibles.

## Configuration

La préférence locale `vibecore:ide:tool-menu` contient uniquement `grouped` ou `all`. À défaut de préférence valide, la variable de compilation `VITE_IDE_TOOL_MENU=all` permet de démarrer sur la liste complète. Toute autre valeur donne la vue groupée. Si le navigateur bloque le stockage, le changement reste utilisable tant que le composant est monté.

## Qualification locale

Les suites `ide-tool-groups.spec.tsx`, `ToolMenuMode.spec.tsx` et `ide-tool-search.spec.tsx` couvrent les identifiants, le retour clavier, les alias, la recherche et les préférences. Les scénarios d’inventaire mobile passent par le bouton visible avant de contrôler les 33 entrées.

Le banc Chromium monte le JSX des menus avec des données synthétiques et intercepte les actions en aval. Sur 320 × 640, 390 × 844, 768 × 1024 et 1440 × 844 en français et en anglais, le contrôle porte sur la navigation, le focus et les demandes d’ouverture. La vérification d’un panneau métier connecté, la disponibilité du serveur et la lecture vocale sur appareil nécessitent des essais distincts.
