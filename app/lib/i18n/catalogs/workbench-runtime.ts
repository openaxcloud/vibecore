import { resolveMarketingLanguage } from './marketing';

export const workbenchRuntimeEn = {
  'workbenchRuntime.command.npmDev': 'npm run dev',
  'workbenchRuntime.command.npmStart': 'npm run start',
  'workbenchRuntime.command.npxVite': 'npx vite',
  'workbenchRuntime.command.npmInstall': 'npm install',
  'workbenchRuntime.command.pnpmInstall': 'pnpm install',
  'workbenchRuntime.command.yarnInstall': 'yarn install',
  'workbenchRuntime.preview.starting': 'Preview is starting',
  'workbenchRuntime.preview.stopUnconfirmed': 'Preview exit is unconfirmed. Retry Stop before starting again.',
  'workbenchRuntime.preview.stopScopeMismatch': 'Return to the original workspace to confirm that the preview stopped.',
  'workbenchRuntime.preview.stoppedByUser': 'Preview stopped. Select Run to start it again.',
  'workbenchRuntime.preview.unknownWebCommand':
    'Set a web command in the project Procfile, for example {example}. Use an available preview port other than 8080.',
  'workbenchRuntime.preview.detecting': 'Detecting preview command',
  'workbenchRuntime.preview.staticCommand': 'Static HTML preview',
  'workbenchRuntime.preview.staticReady': 'Using a static HTML preview; this project does not need a dev server.',
  'workbenchRuntime.preview.reloadFailed': 'Preview files could not be reloaded.',
  'workbenchRuntime.preview.manifestNotMaterialized':
    'Preview paused: {file} cannot be read in the execution workspace. Retry after file synchronization completes. Reinstalling dependencies will not restore missing project files.',
  'workbenchRuntime.preview.reattached': 'Reconnected to the running dev server.',
  'workbenchRuntime.preview.reattachedResult': 'Reconnected preview server',
  'workbenchRuntime.preview.existingResult': 'Existing preview server',
  'workbenchRuntime.preview.dependencySyncSkipped': 'Dependency sync was skipped before starting the preview.',
  'workbenchRuntime.preview.dependenciesMissing':
    'Dependencies are not installed; running {installCommand} before {previewCommand}.',
  'workbenchRuntime.preview.preparing': 'Preparing the preview with {command}{directory}.',
  'workbenchRuntime.preview.directory': ' in {directory}',
  'workbenchRuntime.preview.setupFailed': '{command} failed (exit code {exitCode}).',
  'workbenchRuntime.preview.startCommand': 'Starting the preview with {command}{directory}.',
  'workbenchRuntime.preview.commandExited': 'Preview command exited with code',
  'workbenchRuntime.preview.setupExited': 'Preview setup command exited with code',
  'workbenchRuntime.preview.streamInterrupted': 'command stream interrupted',
  'workbenchRuntime.preview.workspaceReprovisioning':
    'The workspace is stopped; reprovisioning it before starting the preview…',
  'workbenchRuntime.preview.workspaceReprovisionFailed': 'The workspace could not be reprovisioned.',
  'workbenchRuntime.preview.reinstalling': 'Reinstalling dependencies…',
  'workbenchRuntime.preview.startFailed': 'The preview could not start.',
  'workbenchRuntime.preview.devMissingDependencies':
    '{command} failed (exit 127: command not found — dependencies are not installed). Try Reinstall.',
  'workbenchRuntime.preview.devExited': '{command} exited with code {exitCode} — the dev server is not running.',
  'workbenchRuntime.preview.transientRetry':
    '{command} failed transiently (exit {exitCode}); retrying in {seconds}s (attempt {attempt}/{maxAttempts})',
  'workbenchRuntime.preview.corruptLockRemoved':
    'Removed the damaged {file} file so the dependency install can regenerate it.',
  'workbenchRuntime.preview.corruptLockRemoveFailed': 'The damaged {file} file could not be removed.',
  'workbenchRuntime.files.autosaveFailed': 'Autosave failed for {file}. Your changes have not been saved.',
  'workbenchRuntime.files.noOpenFile': 'No file is open to format.',
  'workbenchRuntime.files.lockedTitle': 'File locked',
  'workbenchRuntime.files.formatLocked': '{file} is locked and cannot be formatted. Unlock it first.',
  'workbenchRuntime.patch.rejected': 'AI patch rejected: {file}',
  'workbenchRuntime.patch.locked': '{file} is locked; the AI patch was not applied. Unlock it first.',
  'workbenchRuntime.patch.lockedLog': 'AI patch blocked because the file is locked: {file}',
  'workbenchRuntime.patch.reconciled': 'AI patch for {file} reconciled with a concurrent change.',
  'workbenchRuntime.patch.fusionneAvecUtilisateur':
    'You saved {file} while the agent was writing it: your change was kept, and the agent’s change was applied on top.',
  'workbenchRuntime.patch.conflitUtilisateurTitre': 'Your change was kept',
  'workbenchRuntime.patch.conflitUtilisateur':
    'You saved {file} while the agent was changing the same lines: your version was kept. The agent’s change is waiting for your review.',
  'workbenchRuntime.patch.refreshSkipped': 'File refresh was skipped after accepting the AI patch.',
  'workbenchRuntime.patch.accepted': 'AI patch accepted: {file}',
  'workbenchRuntime.patch.checkpointTitle': 'Restore point unavailable',
  'workbenchRuntime.patch.checkpointSkipped':
    'The restore point could not be confirmed. Check project history before restoring.',
  'workbenchRuntime.patch.previewBlocked':
    'Automatic preview restart is paused until AI file changes are accepted or explicitly rejected.',
  'workbenchRuntime.patch.stage.confirmation': 'checking the workspace file',
  'workbenchRuntime.patch.reason.confirmation':
    'The workspace did not confirm the expected file content. No additional write was attempted.',
  'workbenchRuntime.patch.applyFailed': 'The AI patch could not be applied.',
  'workbenchRuntime.patch.failureDetail':
    'The AI change failed during {stage}. {reason} Review the failed change and retry or explicitly reject it. Automatic preview startup remains paused.',
  'workbenchRuntime.patch.stage.diff': 'patch preparation',
  'workbenchRuntime.patch.stage.validation': 'file validation',
  'workbenchRuntime.patch.stage.save': 'saving the editor file to the workspace',
  'workbenchRuntime.patch.stage.runtime': 'writing the workspace file',
  'workbenchRuntime.patch.reason.json': 'The generated JSON is invalid.',
  'workbenchRuntime.patch.reason.syntax': 'The generated file contains a syntax error.',
  'workbenchRuntime.patch.reason.import': 'An imported file is missing.',
  'workbenchRuntime.patch.reason.conflict': 'The remote file changed; your work has been preserved.',
  'workbenchRuntime.patch.reason.missing': 'The workspace reports that the file is missing.',
  'workbenchRuntime.patch.reason.access': 'Workspace access was refused.',
  'workbenchRuntime.patch.reason.unavailable': 'The workspace is unavailable or not ready.',
  'workbenchRuntime.patch.reason.unknown': 'The operation did not complete. No successful application is confirmed.',
  'workbenchRuntime.patch.failedLog': 'AI patch failed for {file}.',
  'workbenchRuntime.patch.importCycle':
    'An import cycle was detected while applying AI patches ({files}); falling back to source order.',
  'workbenchRuntime.patch.revertMissing': 'AI patch revert skipped because its artifact is unavailable: {file}',
  'workbenchRuntime.patch.reverted': 'AI patch reverted: {file}',
  'workbenchRuntime.patch.revertFailed': 'The AI patch for {file} could not be reverted.',
  'workbenchRuntime.patch.checkpointLabel': 'AI accepted {file}',
  'workbenchRuntime.patch.duplicateSkippedLog':
    'AI patch for {file} skipped: identical to the content already applied.',
  'workbenchRuntime.patch.haltTitle': 'Automatic AI repair paused',
  'workbenchRuntime.patch.haltFile':
    'The AI patched {file} {attempts} times without a working result. Automatic repair for this file is paused — check the workspace logs or ask the agent for help.',
  'workbenchRuntime.patch.haltGlobal':
    'The AI applied {attempts} patches in a short time without a working result. Automatic repair is paused — check the workspace logs or ask the agent for help.',
  'workbenchRuntime.patch.haltFileLog': 'AI auto-repair paused for {file} after {attempts} attempts (limit {limit}).',
  'workbenchRuntime.patch.haltGlobalLog': 'AI auto-repair paused after {attempts} patches (limit {limit}).',
  'workbenchRuntime.patch.deferredStartLog':
    'AI patches are settled; launching the start command that was deferred during review.',
  'workbenchRuntime.diff.title': 'Diff could not be applied',
  'workbenchRuntime.diff.description':
    'The change could not be applied safely. Ask the agent to emit the complete file.',
  'workbenchRuntime.diff.log': 'AI diff not applied.',
  'workbenchRuntime.write.conflictTitle': 'AI write conflict',
  'workbenchRuntime.write.conflictDescription':
    'The assistant is editing {file} while you have unsaved changes. Your edits are preserved; save or discard them before applying the assistant version.',
  'workbenchRuntime.write.blockedTitle': 'AI file write blocked',
  'workbenchRuntime.write.locked': '{file} is locked; the assistant change was not written.',
  'workbenchRuntime.write.failed': 'The assistant could not write {file}.',
  'workbenchRuntime.write.notConfirmed':
    'The assistant wrote {file} but the workspace did not confirm it within {seconds}s. Nothing is lost — ask the agent to write it again.',
  'workbenchRuntime.write.blockedLog': 'AI file write blocked: {file}',
  'workbenchRuntime.write.refreshSkipped': 'File refresh was skipped after the AI write.',
  'workbenchRuntime.write.commandReviewPending':
    'AI command skipped until reviewed file changes are accepted or rejected.',
  'workbenchRuntime.validation.batchUnconfirmed':
    'The changes could not be checked together. Review them before applying.',
  'workbenchRuntime.validation.failed': 'Generated file validation failed.',
  'workbenchRuntime.validation.patchBlocked': 'AI patch blocked for {file}.',
  'workbenchRuntime.validation.waitingForReview': 'AI patch waiting for review: {file}',
  'workbenchRuntime.validation.previewRefreshSkipped': 'Preview file refresh was skipped.',
  'workbenchRuntime.validation.dependencySyncSkipped': 'Dependency sync was skipped after {artifact}.',
  'workbenchRuntime.validation.previewRestartSkipped': 'Preview restart was skipped after {artifact}.',
  'workbenchRuntime.validation.invalidImportTitle': 'AI generated an invalid file import',
  'workbenchRuntime.validation.invalidImportDescription':
    'The generated import could not be resolved. Review the affected file before restarting the preview.',
  'workbenchRuntime.validation.previewRestartBlocked': 'Preview restart was blocked after {artifact}.',
  'workbenchRuntime.dependencies.retry': 'Dependency sync attempt {attempt} failed; retrying in {seconds} s…',
  'workbenchRuntime.doctor.fixedExports': 'Project doctor added missing default exports to {files}.',
  'workbenchRuntime.doctor.unresolvedImport':
    'Project doctor: {specifier}, imported by {importer}, does not resolve to a file. The app may not start until it exists.',
  'workbenchRuntime.doctor.createdManifest': 'Created the preview package manifest at {file}.',
  'workbenchRuntime.doctor.addedDependencies': 'Added missing runtime dependencies: {dependencies}.',
  'workbenchRuntime.doctor.addedScripts': 'Added preview package scripts: {scripts}.',
  'workbenchRuntime.doctor.upgradedReact':
    'Upgraded {dependencies} to React 18 because the app uses createRoot / react-dom/client.',
  'workbenchRuntime.doctor.createdRuntimeFile': 'Created preview runtime file {file}.',
  'workbenchRuntime.storage.skippedLargeFile': 'Project storage sync skipped the large file {file}.',
  'workbenchRuntime.storage.sizeLimit': 'Project storage sync stopped at the size limit.',
  'workbenchRuntime.storage.synced': 'Project storage synced {count} files after {artifact}.',
  'workbenchRuntime.storage.unconfirmedTitle': 'Project save unconfirmed',
  'workbenchRuntime.storage.unconfirmedDetail':
    'Keep this project open and check the saved files before resuming. The preview was not restarted.',
  'workbenchRuntime.storage.skipped': 'Project storage sync was skipped after {artifact}.',
  'workbenchRuntime.snapshot.beforeAi': 'Before AI changes {artifact}',
  'workbenchRuntime.repository.credentialsMissing': '{provider} credentials are unavailable.',
  'workbenchRuntime.repository.noFiles': 'No files are available to push.',
  'workbenchRuntime.repository.noValidFiles': 'No valid files are available to push.',
  'workbenchRuntime.repository.initialCommit': 'Initial commit from your app',
  'workbenchRuntime.repository.multipleFilesCommit': 'Commit multiple files',
  'workbenchRuntime.repository.unsupportedProvider': 'The {provider} repository provider is not supported.',
} as const;

export type WorkbenchRuntimeKey = keyof typeof workbenchRuntimeEn;
export type WorkbenchRuntimeCopy = Readonly<Record<WorkbenchRuntimeKey, string>>;

export const workbenchRuntimeFr: WorkbenchRuntimeCopy = {
  'workbenchRuntime.command.npmDev': 'npm run dev',
  'workbenchRuntime.command.npmStart': 'npm run start',
  'workbenchRuntime.command.npxVite': 'npx vite',
  'workbenchRuntime.command.npmInstall': 'npm install',
  'workbenchRuntime.command.pnpmInstall': 'pnpm install',
  'workbenchRuntime.command.yarnInstall': 'yarn install',
  'workbenchRuntime.preview.starting': 'Démarrage de l’aperçu',
  'workbenchRuntime.preview.stopUnconfirmed': 'Arrêt de l’aperçu non confirmé. Réessayez l’arrêt avant de relancer.',
  'workbenchRuntime.preview.stopScopeMismatch':
    'Revenez à l’espace de travail d’origine pour confirmer l’arrêt de l’aperçu.',
  'workbenchRuntime.preview.stoppedByUser': 'Aperçu arrêté. Sélectionnez Exécuter pour le redémarrer.',
  'workbenchRuntime.preview.unknownWebCommand':
    'Dans le fichier Procfile du projet, indiquez comment démarrer le site. Exemple : {example}. Choisissez un port libre autre que 8080.',
  'workbenchRuntime.preview.detecting': 'Détection de la commande d’aperçu',
  'workbenchRuntime.preview.staticCommand': 'Aperçu HTML statique',
  'workbenchRuntime.preview.staticReady':
    'Utilisation d’un aperçu HTML statique ; ce projet ne nécessite aucun serveur de développement.',
  'workbenchRuntime.preview.reloadFailed': 'Impossible de recharger les fichiers de l’aperçu.',
  'workbenchRuntime.preview.manifestNotMaterialized':
    'Aperçu suspendu : {file} ne peut pas être lu dans l’espace d’exécution. Réessayez après la synchronisation des fichiers. Réinstaller les dépendances ne restaure pas les fichiers manquants du projet.',
  'workbenchRuntime.preview.reattached': 'Reconnexion au serveur de développement en cours d’exécution.',
  'workbenchRuntime.preview.reattachedResult': 'Serveur d’aperçu reconnecté',
  'workbenchRuntime.preview.existingResult': 'Serveur d’aperçu existant',
  'workbenchRuntime.preview.dependencySyncSkipped':
    'La synchronisation des dépendances a été ignorée avant le démarrage de l’aperçu.',
  'workbenchRuntime.preview.dependenciesMissing':
    'Les dépendances ne sont pas installées ; exécution de {installCommand} avant {previewCommand}.',
  'workbenchRuntime.preview.preparing': 'Préparation de l’aperçu avec {command}{directory}.',
  'workbenchRuntime.preview.directory': ' dans {directory}',
  'workbenchRuntime.preview.setupFailed': 'Échec de {command} (code de sortie {exitCode}).',
  'workbenchRuntime.preview.startCommand': 'Démarrage de l’aperçu avec {command}{directory}.',
  'workbenchRuntime.preview.commandExited': 'La commande d’aperçu s’est arrêtée avec le code',
  'workbenchRuntime.preview.setupExited': 'La commande de préparation s’est arrêtée avec le code',
  'workbenchRuntime.preview.streamInterrupted': 'flux de commande interrompu',
  'workbenchRuntime.preview.workspaceReprovisioning':
    'L’espace de travail est arrêté ; reprovisionnement avant le démarrage de l’aperçu…',
  'workbenchRuntime.preview.workspaceReprovisionFailed': 'Impossible de reprovisionner l’espace de travail.',
  'workbenchRuntime.preview.reinstalling': 'Réinstallation des dépendances…',
  'workbenchRuntime.preview.startFailed': 'Impossible de démarrer l’aperçu.',
  'workbenchRuntime.preview.devMissingDependencies':
    'Échec de {command} (code 127 : commande introuvable — les dépendances ne sont pas installées). Essayez Réinstaller.',
  'workbenchRuntime.preview.devExited':
    '{command} s’est arrêté avec le code {exitCode} — le serveur de développement ne tourne pas.',
  'workbenchRuntime.preview.transientRetry':
    'Échec temporaire de {command} (code de sortie {exitCode}) ; nouvelle tentative dans {seconds} s (tentative {attempt}/{maxAttempts}).',
  'workbenchRuntime.preview.corruptLockRemoved':
    'Le fichier endommagé {file} a été supprimé afin que l’installation des dépendances puisse le recréer.',
  'workbenchRuntime.preview.corruptLockRemoveFailed': 'Impossible de supprimer le fichier endommagé {file}.',
  'workbenchRuntime.files.autosaveFailed':
    'Échec de l’enregistrement automatique de {file}. Vos modifications n’ont pas été enregistrées.',
  'workbenchRuntime.files.noOpenFile': 'Aucun fichier ouvert à mettre en forme.',
  'workbenchRuntime.files.lockedTitle': 'Fichier verrouillé',
  'workbenchRuntime.files.formatLocked':
    'Le fichier {file} est verrouillé et ne peut pas être mis en forme. Déverrouillez-le d’abord.',
  'workbenchRuntime.patch.rejected': 'Patch de l’IA refusé : {file}',
  'workbenchRuntime.patch.locked':
    'Le fichier {file} est verrouillé ; le patch de l’IA n’a pas été appliqué. Déverrouillez-le d’abord.',
  'workbenchRuntime.patch.lockedLog': 'Patch de l’IA bloqué, car le fichier est verrouillé : {file}',
  'workbenchRuntime.patch.reconciled': 'Le patch de l’IA pour {file} a été concilié avec une modification simultanée.',
  'workbenchRuntime.patch.fusionneAvecUtilisateur':
    'Vous avez enregistré {file} pendant que l’agent l’écrivait : votre modification est conservée, celle de l’agent a été appliquée par-dessus.',
  'workbenchRuntime.patch.conflitUtilisateurTitre': 'Votre modification est conservée',
  'workbenchRuntime.patch.conflitUtilisateur':
    'Vous avez enregistré {file} pendant que l’agent modifiait les mêmes lignes : votre version est conservée. La modification de l’agent attend votre revue.',
  'workbenchRuntime.patch.refreshSkipped':
    'L’actualisation des fichiers a été ignorée après l’acceptation du patch de l’IA.',
  'workbenchRuntime.patch.accepted': 'Patch de l’IA accepté : {file}',
  'workbenchRuntime.patch.checkpointTitle': 'Point de restauration indisponible',
  'workbenchRuntime.patch.checkpointSkipped':
    'Le point de restauration n’a pas pu être confirmé. Vérifiez l’historique du projet avant toute restauration.',
  'workbenchRuntime.patch.previewBlocked':
    'Le redémarrage automatique de l’aperçu est en pause jusqu’à l’acceptation ou au rejet explicite des modifications de fichiers de l’IA.',
  'workbenchRuntime.patch.stage.confirmation': 'la vérification du fichier dans l’espace de travail',
  'workbenchRuntime.patch.reason.confirmation':
    'L’espace de travail n’a pas confirmé le contenu attendu. Aucune écriture supplémentaire n’a été tentée.',
  'workbenchRuntime.patch.applyFailed': 'Impossible d’appliquer le patch de l’IA.',
  'workbenchRuntime.patch.failureDetail':
    'La modification de l’IA a échoué pendant {stage}. {reason} Vérifiez la modification en échec, puis réessayez ou rejetez-la explicitement. Le démarrage automatique de l’aperçu reste en pause.',
  'workbenchRuntime.patch.stage.diff': 'la préparation du patch',
  'workbenchRuntime.patch.stage.validation': 'la validation du fichier',
  'workbenchRuntime.patch.stage.save': 'la sauvegarde du fichier de l’éditeur dans l’espace de travail',
  'workbenchRuntime.patch.stage.runtime': 'l’écriture du fichier dans l’espace de travail',
  'workbenchRuntime.patch.reason.json': 'Le JSON généré est invalide.',
  'workbenchRuntime.patch.reason.syntax': 'Le fichier généré contient une erreur de syntaxe.',
  'workbenchRuntime.patch.reason.import': 'Un fichier importé est absent.',
  'workbenchRuntime.patch.reason.conflict': 'Le fichier distant a changé ; votre travail est préservé.',
  'workbenchRuntime.patch.reason.missing': 'L’espace de travail indique que le fichier est absent.',
  'workbenchRuntime.patch.reason.access': 'L’accès à l’espace de travail a été refusé.',
  'workbenchRuntime.patch.reason.unavailable': 'L’espace de travail est indisponible ou pas encore prêt.',
  'workbenchRuntime.patch.reason.unknown': 'L’opération n’a pas abouti. Aucune application réussie n’est confirmée.',
  'workbenchRuntime.patch.failedLog': 'Échec du patch de l’IA pour {file}.',
  'workbenchRuntime.patch.importCycle':
    'Un cycle d’importation a été détecté lors de l’application des patchs de l’IA ({files}) ; retour à l’ordre source.',
  'workbenchRuntime.patch.revertMissing':
    'Annulation du patch de l’IA ignorée, car son artefact est indisponible : {file}',
  'workbenchRuntime.patch.reverted': 'Patch de l’IA annulé : {file}',
  'workbenchRuntime.patch.revertFailed': 'Impossible d’annuler le patch de l’IA pour {file}.',
  'workbenchRuntime.patch.checkpointLabel': 'Patch de l’IA accepté pour {file}',
  'workbenchRuntime.patch.duplicateSkippedLog':
    'Patch de l’IA ignoré pour {file} : identique au contenu déjà appliqué.',
  'workbenchRuntime.patch.haltTitle': 'Réparation automatique de l’IA en pause',
  'workbenchRuntime.patch.haltFile':
    'L’IA a modifié {file} {attempts} fois sans résultat fonctionnel. La réparation automatique de ce fichier est en pause — consultez les journaux de l’espace de travail ou demandez de l’aide à l’agent.',
  'workbenchRuntime.patch.haltGlobal':
    'L’IA a appliqué {attempts} patchs en peu de temps sans résultat fonctionnel. La réparation automatique est en pause — consultez les journaux de l’espace de travail ou demandez de l’aide à l’agent.',
  'workbenchRuntime.patch.haltFileLog':
    'Réparation automatique de l’IA en pause pour {file} après {attempts} tentatives (limite {limit}).',
  'workbenchRuntime.patch.haltGlobalLog':
    'Réparation automatique de l’IA en pause après {attempts} patchs (limite {limit}).',
  'workbenchRuntime.patch.deferredStartLog':
    'Les patchs de l’IA sont réglés ; lancement de la commande de démarrage différée pendant l’examen.',
  'workbenchRuntime.diff.title': 'Impossible d’appliquer le diff',
  'workbenchRuntime.diff.description':
    'La modification n’a pas pu être appliquée en toute sécurité. Demandez à l’agent de renvoyer le fichier complet.',
  'workbenchRuntime.diff.log': 'Le diff de l’IA n’a pas été appliqué.',
  'workbenchRuntime.write.conflictTitle': 'Conflit d’écriture avec l’IA',
  'workbenchRuntime.write.conflictDescription':
    'L’assistant modifie {file} alors que vous avez des changements non enregistrés. Vos modifications sont conservées ; enregistrez-les ou annulez-les avant d’appliquer la version de l’assistant.',
  'workbenchRuntime.write.blockedTitle': 'Écriture du fichier par l’IA bloquée',
  'workbenchRuntime.write.locked':
    'Le fichier {file} est verrouillé ; la modification de l’assistant n’a pas été écrite.',
  'workbenchRuntime.write.failed': 'L’assistant n’a pas pu écrire le fichier {file}.',
  'workbenchRuntime.write.notConfirmed':
    'L’assistant a écrit {file}, mais l’espace de travail ne l’a pas confirmé en {seconds}s. Rien n’est perdu — redemandez l’écriture à l’agent.',
  'workbenchRuntime.write.blockedLog': 'Écriture du fichier par l’IA bloquée : {file}',
  'workbenchRuntime.write.refreshSkipped': 'L’actualisation des fichiers a été ignorée après l’écriture de l’IA.',
  'workbenchRuntime.write.commandReviewPending':
    'Commande de l’IA ignorée jusqu’à l’acceptation ou au refus des modifications de fichiers examinées.',
  'workbenchRuntime.validation.batchUnconfirmed':
    'Les modifications n’ont pas pu être vérifiées ensemble. Examinez-les avant de les appliquer.',
  'workbenchRuntime.validation.failed': 'Échec de la validation du fichier généré.',
  'workbenchRuntime.validation.patchBlocked': 'Patch de l’IA bloqué pour {file}.',
  'workbenchRuntime.validation.waitingForReview': 'Patch de l’IA en attente d’examen : {file}',
  'workbenchRuntime.validation.previewRefreshSkipped': 'L’actualisation des fichiers de l’aperçu a été ignorée.',
  'workbenchRuntime.validation.dependencySyncSkipped':
    'La synchronisation des dépendances a été ignorée après {artifact}.',
  'workbenchRuntime.validation.previewRestartSkipped': 'Le redémarrage de l’aperçu a été ignoré après {artifact}.',
  'workbenchRuntime.validation.invalidImportTitle': 'L’IA a généré une importation de fichier non valide',
  'workbenchRuntime.validation.invalidImportDescription':
    'Impossible de résoudre l’importation générée. Examinez le fichier concerné avant de redémarrer l’aperçu.',
  'workbenchRuntime.validation.previewRestartBlocked': 'Le redémarrage de l’aperçu a été bloqué après {artifact}.',
  'workbenchRuntime.dependencies.retry':
    'Échec de la tentative {attempt} de synchronisation des dépendances ; nouvel essai dans {seconds} s…',
  'workbenchRuntime.doctor.fixedExports':
    'Le diagnostic du projet a ajouté les exports par défaut manquants dans {files}.',
  'workbenchRuntime.doctor.unresolvedImport':
    'Diagnostic du projet : {specifier}, importé par {importer}, ne correspond à aucun fichier. L’application risque de ne pas démarrer tant qu’il n’existe pas.',
  'workbenchRuntime.doctor.createdManifest': 'Manifeste du paquet d’aperçu créé dans {file}.',
  'workbenchRuntime.doctor.addedDependencies':
    'Dépendances manquantes de l’environnement d’exécution ajoutées : {dependencies}.',
  'workbenchRuntime.doctor.addedScripts': 'Scripts du paquet d’aperçu ajoutés : {scripts}.',
  'workbenchRuntime.doctor.upgradedReact':
    'Mise à niveau de {dependencies} vers React 18, car l’application utilise createRoot / react-dom/client.',
  'workbenchRuntime.doctor.createdRuntimeFile': 'Fichier de l’environnement d’exécution de l’aperçu créé : {file}.',
  'workbenchRuntime.storage.skippedLargeFile':
    'Synchronisation du stockage du projet : fichier volumineux {file} ignoré.',
  'workbenchRuntime.storage.sizeLimit': 'Synchronisation du stockage du projet arrêtée à la limite de taille.',
  'workbenchRuntime.storage.synced': 'Le stockage du projet a synchronisé {count} fichiers après {artifact}.',
  'workbenchRuntime.storage.unconfirmedTitle': 'Enregistrement du projet à vérifier',
  'workbenchRuntime.storage.unconfirmedDetail':
    'Gardez le projet ouvert et vérifiez les fichiers enregistrés avant de reprendre. L’aperçu n’a pas été relancé.',
  'workbenchRuntime.storage.skipped': 'La synchronisation du stockage du projet a été ignorée après {artifact}.',
  'workbenchRuntime.snapshot.beforeAi': 'Avant les modifications de l’IA : {artifact}',
  'workbenchRuntime.repository.credentialsMissing': 'Les identifiants {provider} sont indisponibles.',
  'workbenchRuntime.repository.noFiles': 'Aucun fichier à pousser.',
  'workbenchRuntime.repository.noValidFiles': 'Aucun fichier valide à pousser.',
  'workbenchRuntime.repository.initialCommit': 'Commit initial de votre application',
  'workbenchRuntime.repository.multipleFilesCommit': 'Commit de plusieurs fichiers',
  'workbenchRuntime.repository.unsupportedProvider': 'Le fournisseur de dépôt {provider} n’est pas pris en charge.',
};

export function getWorkbenchRuntimeCopy(language?: string | null): WorkbenchRuntimeCopy {
  return resolveMarketingLanguage(language) === 'fr' ? workbenchRuntimeFr : workbenchRuntimeEn;
}

export function formatWorkbenchRuntimeCopy(
  template: string,
  values: Readonly<Record<string, string | number>> = {},
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}
