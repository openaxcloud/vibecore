# Conversation de projet E-Code

Le mode Agent affiche le texte de la réponse et une indication courte fondée sur les actions reçues. Un démarrage indique uniquement qu’une tentative est en cours. Même une commande terminée ne prouve ni l’écriture durable ni le rendu de la nouvelle version. Le détail dépliable conserve les actions et leur état. Les demandes explicites de code et le mode Assistant gardent leur présentation.

## Vérifications locales reproductibles

- Tests de composants Artifact et AssistantMessage. Contrôler préparation, modification, vérification, démarrage, absence de preuve, arrêt et échec. Contrôler le passage au mode Assistant.
- Dans tests/e2e/agent-panel-states.spec.ts, les cas « project summary » rouvrent une conversation de test dans l’IDE aux largeurs 390, 820, 1440 et 1512 pixels. Le compte rendu de commande et le code doivent rester dans les détails. Entrée ouvre le panneau et Espace le referme en conservant le focus. La réponse reste lisible sans défilement horizontal.
- Ces cas utilisent un historique synthétique. Ils ne démontrent aucune exécution de la commande citée dans cet historique.

## Recette d’intégration avant lancement

À réaliser sur environnement isolé avec moteur, espace de travail et publication de test autorisés. Reprendre en français et en anglais, au clavier et au toucher, avec un téléphone réel en complément du navigateur de bureau.

1. [ ] Depuis l’accueil, s’inscrire ou se reconnecter et saisir « Je veux un site pour ma pâtisserie avec le menu du jour et un formulaire de réservation ». Aucun choix de fichier ou de commande requis.
2. [ ] Vérifier que la conversation, la saisie et l’arrêt restent accessibles pendant la création. Contrôler que chaque étape affichée correspond à un événement observé et que la reprise après interruption reste possible.
3. [ ] Vérifier la sauvegarde du projet complet puis le rendu automatique de cette version dans un aperçu interactif. Contrôler le menu, la navigation et la validation du formulaire. Une confirmation de réservation exige une réception vérifiée côté service de test.
4. [ ] Demander « Ajoute une tarte aux pommes et rends le menu plus lisible sur mon téléphone ». Vérifier le nouveau contenu et la mise en page dans l’aperçu, puis fermer et rouvrir le projet.
5. [ ] Provoquer un échec contrôlé. Si le rendu précédent reste visible, vérifier qu’il est identifié comme ancien. Vérifier la reprise et la restauration explicite d’un point de sauvegarde sans perte silencieuse.
6. [ ] Distinguer brouillon, publication et mise à jour publiée. Vérifier que le lien copié s’ouvre hors session et sert la version annoncée. Une modification du brouillon ne doit pas modifier la version publique avant confirmation.

## Limites observées pendant la recette locale

À 1512 × 771, le chat reste à gauche avec sa zone de saisie. Sur le projet déconnecté du banc, le document README occupe encore le centre et la bibliothèque reste à droite. La carte d’activité ne pilote pas l’ouverture de l’aperçu. Le texte libre reste fidèle au message reçu, y compris lorsqu’une formulation est technique. Les rapports de commande reconnus et les blocs de code sont repliés sans réécrire cette prose. Les captures de Chromium ne remplacent pas un test sur Safari.
