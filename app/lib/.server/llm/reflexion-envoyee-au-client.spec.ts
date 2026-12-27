import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createDataStream, streamText } from 'ai';
import { MockLanguageModelV1, simulateReadableStream } from 'ai/test';
import { describe, expect, it } from 'vitest';

function modeleQuiRaisonne() {
  return new MockLanguageModelV1({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'reasoning', textDelta: 'SYNTHETIC_PRIVATE' },
          { type: 'text-delta', textDelta: 'Réponse.' },
          { type: 'finish', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 2 } },
        ],
      }),
      rawCall: { rawPrompt: null, rawSettings: {} },
    }),
  });
}

async function fluxRecu(options?: { sendReasoning?: boolean }): Promise<string> {
  const flux = createDataStream({
    execute: (dataStream) => {
      streamText({ model: modeleQuiRaisonne(), prompt: 'x' }).mergeIntoDataStream(dataStream, options);
    },
  });

  let texte = '';

  const lecteur = flux.getReader();

  for (;;) {
    const { done, value } = await lecteur.read();

    if (done) {
      return texte;
    }

    texte += value;
  }
}

describe('frontière publique du flux SDK', () => {
  it('TÉMOIN — le texte passe dans les deux cas : la mesure mesure quelque chose', async () => {
    expect(await fluxRecu()).toContain('0:"Réponse."');
  });

  it('LE PIÈGE DU SDK — sans `sendReasoning`, AUCUNE ligne de raisonnement ne part', async () => {
    expect(await fluxRecu()).not.toMatch(/^g:/mu);
  });

  it('avec `sendReasoning: true`, le raisonnement part au client', async () => {
    expect(await fluxRecu({ sendReasoning: true })).toMatch(/^g:"SYNTHETIC_PRIVATE"/mu);
  });

  it('LA ROUTE — les deux fusions gardent les parts privées sur le serveur', () => {
    const route = readFileSync(join(__dirname, '../../../routes/api.chat.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');

    expect(route.split('mergeIntoDataStream(').length - 1, 'témoin : deux fusions dans la route').toBe(2);

    const fusions = route.split('mergeIntoDataStream(').slice(1);

    for (const fusion of fusions) {
      expect(fusion.slice(0, 250)).toMatch(
        /merge: \(source\) => dataStream\.merge\(suiviDeChaine\.bornerFlux\(source\)\)/,
      );
      expect(fusion.slice(0, 250)).toContain('{ sendReasoning: false }');
    }
  });
});
