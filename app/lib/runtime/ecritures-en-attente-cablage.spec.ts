import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * BUG-QA0928-RUNTIME-ID-PROJET — les SITES D'APPEL, tenus sur le code source.
 *
 * Le module sait garder et rejouer ; l'avis sait parler. Rien de cela ne sert si
 * le fournisseur ne rejoue pas au bon moment, ou si l'envoi ne consulte pas le
 * drapeau de quota. Ces trois ordres sont exactement ce qu'un réordonnancement
 * « anodin » casserait sans un seul test rouge (voir BUG-CREATE-004, règle 15).
 */

const lire = (chemin: string) => readFileSync(new URL(chemin, import.meta.url), 'utf8');

function position(source: string, fragment: string): number {
  const index = source.indexOf(fragment);
  expect(index, `introuvable : ${fragment}`).toBeGreaterThan(-1);

  return index;
}

describe('câblage des écritures en attente', () => {
  const fournisseur = lire('./ProjectWorkspaceProvider.tsx');

  it('le fournisseur recharge la file du projet au début du démarrage', () => {
    expect(position(fournisseur, 'definirProjetCourant(projectId)')).toBeLessThan(
      position(fournisseur, 'await runtime.boot()'),
    );
  });

  it('le rejeu vient APRÈS le reseed (sinon il est effacé) et AVANT l’aperçu', () => {
    const rejeu = position(fournisseur, 'await rejouerDansLeWorkspace(projectId, runtime)');

    expect(rejeu).toBeGreaterThan(position(fournisseur, 'await reseedProjectTree('));
    expect(rejeu).toBeGreaterThan(position(fournisseur, "await workbenchStore.loadRuntimeFiles('.')"));
    expect(rejeu).toBeLessThan(position(fournisseur, 'void workbenchStore.startPreviewServer()'));
  });

  it('un démarrage refusé pour quota lève le drapeau que l’envoi consulte', () => {
    const echec = position(fournisseur, "console.error('Workspace start failed:', error)");

    expect(position(fournisseur, 'demarrageRefusePourQuotaStore.set(isWorkspaceQuotaError(error))')).toBeGreaterThan(
      echec,
    );
  });

  it('l’envoi à l’agent consulte le drapeau AVANT de lancer quoi que ce soit', () => {
    const chat = lire('../../components/chat/Chat.client.tsx');
    const envoi = position(chat, 'const sendMessage = async (');
    const quota = 'if (projectIdeMode && demarrageRefusePourQuotaStore.get())';
    const garde = envoi + position(chat.slice(envoi), quota);
    const validation = chat.slice(position(chat, 'const envoyer = useCallback('), envoi);

    expect(position(validation, 'return await ensureProjectAiConversation();')).toBeLessThan(
      position(validation, quota),
    );
    expect(position(validation, quota)).toBeLessThan(position(validation, 'if (commit && !commit())'));
    expect(position(validation, 'if (commit && !commit())')).toBeLessThan(
      position(validation, 'return append(...args);'),
    );

    expect(garde).toBeGreaterThan(envoi);
    expect(garde).toBeLessThan(position(chat.slice(envoi), 'runAnimation();') + envoi);
  });

  /*
   * Mesuré sur WebKit le 2026-09-29 : l'envoi était bien retenu, mais la saisie
   * était VIDÉE. L'enveloppe de `BaseChat` appelle `sendMessage` sans l'attendre,
   * puis efface aussitôt le brouillon : la garde doit passer AVANT cet effacement.
   */
  it('la garde précède l’effacement du brouillon dans l’enveloppe de BaseChat', () => {
    const baseChat = lire('../../components/chat/BaseChat.tsx');

    const enveloppe = position(
      baseChat,
      'const handleSendMessage = (event: React.UIEvent, messageInput?: string) => {',
    );

    expect(position(baseChat, 'const draftScope = composerDraftScope(projectId, viewerId);')).toBeLessThan(enveloppe);

    const suite = baseChat.slice(enveloppe);
    const corps = suite.slice(0, position(suite, '\n    };'));
    const garde = position(corps, 'if (projectIdeMode && demarrageRefusePourQuotaStore.get()) {');

    const blocQuota = corps.slice(garde, garde + position(corps.slice(garde), '\n      }'));
    const refus = garde + position(blocQuota, 'return;');
    const images = position(corps, 'if (imageReads.blocksSend()) {');
    const blocImages = corps.slice(images, images + position(corps.slice(images), '\n      }'));
    const refusImages = images + position(blocImages, 'return;');
    const envoiProjet = position(corps, 'sendMessage(event, agentMessage, rawMessage, onAccepted);');
    const envoiSimple = position(corps, 'sendMessage(event, messageInput, undefined, onAccepted);');
    const acceptation = position(corps, 'function onAccepted() {');
    const annulation = position(corps, 'composerDraftWriter.cancel();');

    expect(acceptation).toBeLessThan(annulation);
    expect(corps.match(/onAccepted/g)).toHaveLength(3);

    expect(position(corps, 'return;')).toBe(refus);
    expect(garde).toBeLessThan(refus);
    expect(refus).toBeLessThan(images);
    expect(images).toBeLessThan(refusImages);
    expect(refusImages).toBeLessThan(Math.min(envoiProjet, envoiSimple));
    expect(Math.max(envoiProjet, envoiSimple)).toBeLessThan(annulation);
    expect(annulation).toBeLessThan(position(corps, 'clearComposerDraft(draftScope);'));
  });

  it('l’avis est monté au-dessus du composeur de l’IDE', () => {
    const baseChat = lire('../../components/chat/BaseChat.tsx');

    expect(position(baseChat, '{projectIdeMode && <AvisEcrituresEnAttente />}')).toBeLessThan(
      position(baseChat, '<ChatBox'),
    );
  });
});
