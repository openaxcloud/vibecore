# Panneau Sécurité — lecture des résultats

Contrôle local, sur données fictives. Ne soumettre aucun formulaire. Aucune analyse à lancer.

Avant correction, une première tentative en cours ou en échec pouvait afficher « Aucune vulnérabilité active », avec trois exports et cinq écarts calculés sans historique. Dans Chromium, le bouton d’impression ouvrait aussi une page vide.

## Recette FR et EN

Dans un rendu isolé de ProjectSecurityPanel, injecter les données via securityState et fournir l’état de session localement. Vérifier aux largeurs 320, 768 et 1440 px.

- Sans historique, en attente, après échec ou couverture explicitement incomplète, vérifier le message spécifique et l’absence d’export. Les éléments enregistrés restent consultables.
- Une analyse terminée sans résultat permet un rapport vide. Un seul relevé ne suffit pas à comparer.
- Fournir deux relevés terminés avec décomptes, un élément actif et un élément masqué. Parcourir Actifs, Masqués, Paramètres, Comparer et Rapports sans soumettre. Vérifier la séparation des listes et les cinq niveaux de comparaison.
- Vérifier les téléchargements locaux. Le JSON inclut les deux éléments et les décomptes actifs. Le tableau imprimable indique leur statut. Seul l’élément actif figure dans les résultats SARIF. Les métadonnées des règles SARIF peuvent inclure les deux éléments.

Tests de régression dans security-profile-draft.spec.tsx. Cette recette porte uniquement sur l’interface et les sorties synthétiques.
