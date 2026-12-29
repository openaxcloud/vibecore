# Équipe de l’organisation

Dans le menu utilisateur, Équipe ouvre `/organization-members`. Le champ de recherche filtre les membres déjà chargés par nom ou adresse e-mail, sans tenir compte de la casse ni des espaces en début et fin de requête. Les accents restent significatifs. Effacer le champ réaffiche toutes les lignes. Le filtre reste local au composant et disparaît au rechargement. Il ne change ni les invitations ni les données envoyées par les formulaires.

## Vérification locale

Exécuter `npm run test -- app/routes/organization-members.i18n.spec.tsx`. Pour les contrôles navigateur, monter la page avec un routeur en mémoire, un chargeur synthétique et une action locale qui consigne les intentions et renvoie une erreur. Bloquer le réseau. Ne connecter aucun compte.

- Vérifier en français et en anglais à 390, 768 et 1440 px le rôle affiché, la recherche par nom et e-mail, le résultat vide et la restauration de la liste. Le brouillon d’invitation doit rester intact.
- Une invitation acceptée disparaît des invitations en attente. Une invitation expirée porte un badge.
- Fermer avec Échap les confirmations de retrait, de transfert et de révocation. Aucune soumission ne doit avoir lieu. Confirmer une révocation uniquement sur la fixture, puis vérifier l’erreur et le maintien de l’invitation.
- Recharger et vérifier les données de la fixture, le filtre vide et les dialogues fermés. Simuler ensuite une erreur de chargement et réessayer.

Ces contrôles ne couvrent ni la livraison d’e-mails ni la persistance serveur.
