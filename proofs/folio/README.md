# Persistance locale d’un feuillet fictif

Résultat observé avec Node.js 24.19.0 et PGlite 0.4.1 déjà installé. Un test réussi, aucun échec. Contrôle TypeScript strict réussi avec vérification des déclarations externes désactivée.

1. La première ouverture enregistre un texte inerte puis une demande explicite d’arrêt.
2. Après fermeture et réouverture, le texte est identique, la demande vaut vrai et la table des clôtures est vide. La première clôture insère une ligne.
3. Après une deuxième réouverture, cette ligne est présente. La même requête insère zéro ligne et la lecture finale retrouve exactement la ligne initiale. La clé primaire par feuillet et ON CONFLICT DO NOTHING assurent ce comportement.

Pour reproduire, placer le test dans un dossier isolé où Node résout déjà @electric-sql/pglite puis lancer `node --test folio.test.mts`. Si la dépendance manque, rester en HOLD. Le test crée son propre répertoire sous /tmp et le supprime en fin de test.

La preuve couvre des fermetures propres et des écritures successives dans un même processus. Elle ne mesure ni la résistance aux pannes ni la concurrence. Aucune intégration produit.
