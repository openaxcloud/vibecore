# Récupérer un brouillon dans l’éditeur

Dans un projet de test, ouvrir README.md dans l’éditeur, ajouter un marqueur unique puis essayer successivement Ctrl+S et Enregistrer, avec un projet distinct par geste. Contrôler le contenu de l’archive du projet et rouvrir l’éditeur. Une mise à jour de la disposition seule ne prouve aucune écriture du texte.

## Relevé Chromium sur banc isolé

Le candidat de persistance est exactement 4350e0b0a49832cd52e7033eaa1b49885e7bce97 (#1097). Les mêmes projets ont servi aux deux conditions. Le numéro de version inclut les mises à jour de disposition, aussi les essais successifs ne partent pas tous du même numéro.

| Geste | Espace déconnecté | Système de fichiers de test disponible |
| --- | --- | --- |
| Ctrl+S | v3 → v4, marqueur absent | v5 → v7, marqueur présent |
| Enregistrer | v3 → v4, marqueur absent | v4 → v6, marqueur présent |

En déconnexion, aucun import reçu en quatre secondes. Avec le système de fichiers synthétique, les deux imports ZIP ont répondu 200 et les deux relectures (archive et éditeur rouvert) ont retrouvé le marqueur. Sur un troisième projet, Enregistrer avec le même système de fichiers a perdu le marqueur sur 1b6028109c0ff0e9e4d8e2defc54879ddac384ba et l’a conservé sur le candidat. Le service API local et PostgreSQL sont réels. Le banc utilise un schéma temporaire sans extension vectorielle et remplace l’hôte WebContainer externe. Il ne valide pas un environnement distant réel.

## Contrôles de cette modification indépendante

- [x] Sur la branche issue de a9d0ee44, avec l’espace déconnecté, laisser trois secondes au texte modifié. L’état indique que la sauvegarde reste à confirmer. Enregistrer reste disponible.
- [x] Pour chacun des deux gestes, activer Copier le brouillon. Le presse-papiers de test reçoit le marqueur. La copie ne nettoie pas le fichier et une réouverture sans sauvegarde retrouve encore le texte précédent.
- [x] Tester en composant le refus du presse-papiers, la modification après copie et la disparition du rappel au démontage.
- [ ] Vérifier sur Safari iOS le presse-papiers natif et la reprise de connexion avec le moteur de persistance intégré.

Le rappel dépend de l’état modifié du document actif. Il ne certifie aucune persistance serveur et ne conserve pas de copie dans le navigateur.
