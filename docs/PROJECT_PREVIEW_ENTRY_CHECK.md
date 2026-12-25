# Ouverture et reprise d’un aperçu de projet

## Ce que les signaux permettent de dire

L’onglet Aperçu peut s’ouvrir quand un projet avec index.html possède une adresse de serveur disponible. Cela ne certifie jamais une version, une sauvegarde, une compilation ou un rendu. Un port explicitement non servi prévaut sur un indicateur de disponibilité plus faible. L’ouverture automatique ne demande aucune commande de démarrage.

La page signale au plus une observation de texte dans la racine de l’application. Le message ne transporte ni texte ni adresse. La fenêtre parente contrôle la source et l’origine et date l’observation avec sa propre horloge. Ce signal reste déclaratif. Une page sans texte ou sans rapporteur peut fonctionner sans émettre de signal. L’absence d’observation n’autorise aucune date. Une erreur après observation laisse la date visible dans ce panneau, sans qualifier le contenu de dernière version correcte. Cette information reste locale au panneau, au projet et à l’adresse.

## Banc et critères de recette

Le projet synthétique « Mon atelier » contient un marqueur dans README.md sauvegardé et relu sur le candidat #1097 à 4350e0b0a49832cd52e7033eaa1b49885e7bce97. Le serveur local rend le composant React extrait du ZIP, compilé avec les dépendances du banc. Le système de fichiers WebContainer, le cycle de vie du processus et son signal de port sont simulés. Le banc observe une seule demande de processus de développement par ouverture réussie. Un autre scénario refuse explicitement le lancement. L’API, PostgreSQL, la navigation, le cadre d’origine distincte et le DOM sont réels. Le banc rétablit la disposition initiale entre scénarios. Les numéros de version de la disposition peuvent donc avancer.

- [x] Avant correction, le README reste ouvert après le signal du serveur. L’ouverture manuelle affiche le titre « Mon atelier » dans le cadre. Une erreur laisse ce titre affiché sans date.
- [x] Sans port, ne pas ouvrir un cadre vide. À 1512 × 771, ouvrir l’aperçu disponible à côté du chat dans la disposition initiale. Vérifier le titre dans le DOM, puis injecter une erreur contrôlée. Le message daté ne doit pas contenir le diagnostic brut. Actualiser et revoir le titre.
- [x] À 390 et 820 pixels, conserver la conversation et permettre l’ouverture de l’aperçu depuis la saisie. Vérifier le même parcours d’erreur et de reprise.
- [x] Préserver le choix explicite de l’éditeur et le travail commencé avant que le port soit disponible. Préserver les dispositions personnalisées en composant.
- [x] En composant, rejeter une origine différente, un simple chargement et un signal tardif après l’erreur comme sources de date. Une nouvelle exécution en échec avec cadre conservé propose une relance explicite.
- [x] Avec une page volontairement vide en HTTP 200, vérifier l’absence de date avant et après une erreur de page. L’état reste à vérifier.
- [x] Injecter une erreur de page avant le premier texte. Même si le titre apparaît ensuite, l’avertissement reste sans date. Une tentative distincte avec refus de démarrage, puis arrivée tardive du port, a remplacé l’erreur du moteur par la mention « Dernières modifications à vérifier ». La persistance du diagnostic de tentative reste à traiter avec son identité côté moteur.

Sur le parcours avec conversation existante, les dimensions du cadre mesurées dans Chromium sont environ 1054 × 473 pour une fenêtre de 1512 × 771, 372 × 685 pour 390 × 900 et 802 × 685 pour 820 × 900. Sur les deux petits écrans, la cible d’ouverture mesure 44 pixels de haut. Le bouton supplémentaire reste réservé aux conversations non vides.

## Retouche et restauration, vérifiées séparément sur #1097

Sur un autre projet synthétique, créer un instantané, saisir « Remplace le sous-titre de mon site par “Ouvert le samedi de 9 h à 12 h” » dans l’agent et envoyer. Une réponse synthétique propose la modification. L’import local répond 200. La réécriture de l’état IDE reçoit d’abord 412 puis 200. Relire le ZIP et constater le changement. Dans Instantanés, contrôler la différence sur App.tsx. Refuser la première confirmation par un 409 simulé au niveau navigateur. Le texte modifié reste présent dans le ZIP. Utiliser Réessayer et confirmer de nouveau. La relecture retrouve le fichier original à l’identique. Un instantané de sécurité apparaît avant la restauration.

## Reste à valider

- [ ] Associer le rendu au reçu de la tentative courante après intégration du moteur. Ne pas déduire cette identité de l’adresse ou du DOM.
- [ ] Tester Safari physique, l’exécution distante et une génération par fournisseur autorisé. Vérifier aussi la reprise depuis le point de restauration du fil de discussion lui-même.
