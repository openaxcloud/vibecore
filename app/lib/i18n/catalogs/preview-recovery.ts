const en = {
  local: 'Local preview',
  localHint: 'This preview uses a project file. It does not confirm the published version.',
  heading: 'Project preview',
  initial: 'No app to preview yet. Follow the first steps in the Agent chat.',
  awaitingFiles: 'No app to preview yet. Review your request in the chat to continue.',
  idle: 'No preview is available yet. Start it to see your project here.',
  stopping: 'Stopping the preview.',
  starting: 'Starting the preview. You can keep chatting while you wait.',
  available: 'Open the preview to check which changes are visible.',
  failed: 'A preview attempt failed. The latest changes are still unverified.',
  run: 'Start preview',
  retry: 'Restart preview',
  open: 'Open preview',
  code: 'View code',
  dismiss: 'Dismiss this warning',
};

const fr: typeof en = {
  local: 'Aperçu local',
  localHint: 'Cet aperçu utilise un fichier du projet. Il ne confirme pas la version publiée.',
  heading: 'Aperçu du projet',
  initial: 'Pas encore d’application à prévisualiser. Suivez les premières étapes dans la conversation avec l’Agent.',
  awaitingFiles: 'Pas encore d’application à prévisualiser. Relisez votre demande dans la conversation pour continuer.',
  idle: 'Aucun aperçu pour le moment. Lancez-le pour voir votre projet ici.',
  stopping: 'Arrêt de l’aperçu en cours.',
  starting: 'Démarrage de l’aperçu. Vous pouvez poursuivre la conversation.',
  available: 'Ouvrez l’aperçu pour vérifier les changements visibles.',
  failed: 'Un démarrage de l’aperçu a échoué. Les dernières modifications restent à vérifier.',
  run: 'Lancer l’aperçu',
  retry: 'Relancer l’aperçu',
  open: 'Ouvrir l’aperçu',
  code: 'Voir le code',
  dismiss: 'Masquer cet avertissement',
};

export const previewRecoveryCopy = (language: string) => (language.startsWith('fr') ? fr : en);
