export type AssistantPresentationPart =
  | { kind: 'prose'; text: string; offset: number }
  | { kind: 'activity'; text: string; offset: number; incomplete: boolean; title?: string };

/** Display projection only. It neither executes actions nor changes the stored/model transcript. */
export function assistantPresentation(
  source: string,
  options: { collapseFencedCode?: boolean; collapseCommandReports?: boolean } = {},
): AssistantPresentationPart[] {
  const parts: AssistantPresentationPart[] = [];
  const token = /(?:^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n|<bolt(Artifact|Action)(?=[\s>]|$)|<bolt[A-Za-z]*$/g;

  const inlineCode = [...source.matchAll(/(`+)[^`\n]*?\1/g)].map((match) => [
    match.index!,
    match.index! + match[0].length,
  ]);

  let consumed = 0;
  let match: RegExpExecArray | null;

  while ((match = token.exec(source))) {
    if (!match[1] && inlineCode.some(([start, end]) => match!.index >= start && match!.index < end)) {
      continue;
    }

    let start = match.index;
    let end: number;
    let incomplete: boolean;
    let title: string | undefined;

    if (match[1]) {
      const fence = match[1];
      const closing = new RegExp(`(?:^|\\n)[ \\t]{0,3}${fence[0]}{${fence.length},}[ \\t]*(?=\\n|$)`, 'g');

      // Include the opening fence’s final newline: an empty block closes immediately after it.
      closing.lastIndex = token.lastIndex - 1;

      const close = closing.exec(source);
      end = close ? closing.lastIndex : source.length;
      incomplete = !close;

      const before = source.slice(consumed, start);

      const header =
        /(?:^|\n)((?:(?:create|update|modify|edit|write|add|generate|file|créer|modifier|fichier)\s*:?\s+)?[`'"]?([\w./-]+\.\w+)[`'"]?:?[ \t]*)\n?[ \t]*$/i.exec(
          before,
        );

      // Discussion / explicit no-file responses retain ordinary code examples.
      if (!options.collapseFencedCode) {
        token.lastIndex = Math.max(end, token.lastIndex);
        continue;
      }

      if (header) {
        start = consumed + header.index;
        title = header[2];
      }
    } else if (!match[2]) {
      if (!['<boltArtifact', '<boltAction'].some((tag) => tag.startsWith(match![0]))) {
        continue;
      }

      end = source.length;
      incomplete = true;
    } else {
      const tag = match[2];
      const openingEnd = source.indexOf('>', token.lastIndex);
      const close = new RegExp(`</bolt${tag}\\s*>`, 'g');
      close.lastIndex = token.lastIndex;

      let closing = close.exec(source);

      if (tag === 'Artifact') {
        const boundaries = /<\/?bolt(?:Action|Artifact)\b[^>]*>/g;
        boundaries.lastIndex = token.lastIndex;

        let actionDepth = 0;
        let boundary: RegExpExecArray | null;
        closing = null;

        while ((boundary = boundaries.exec(source))) {
          if (/^<boltAction\b/.test(boundary[0])) {
            actionDepth += 1;
          } else if (/^<\/boltAction\b/.test(boundary[0])) {
            actionDepth = Math.max(0, actionDepth - 1);
          } else if (/^<\/boltArtifact\b/.test(boundary[0]) && actionDepth === 0) {
            closing = boundary;
            close.lastIndex = boundaries.lastIndex;
            break;
          }
        }
      }

      end = closing ? close.lastIndex : source.length;
      incomplete = !closing;

      const opening = openingEnd >= 0 ? source.slice(match.index, openingEnd + 1) : '';
      title = /(?:^|\s)(?:title|filePath)\s*=\s*(["'])(.*?)\1/.exec(opening)?.[2];
    }

    if (start > consumed) {
      parts.push({ kind: 'prose', text: source.slice(consumed, start), offset: consumed });
    }

    parts.push({ kind: 'activity', text: source.slice(start, end), offset: start, incomplete, title });
    consumed = end;
    token.lastIndex = end;
  }

  if (consumed < source.length) {
    parts.push({ kind: 'prose', text: source.slice(consumed), offset: consumed });
  }

  if (!options.collapseCommandReports) {
    return parts;
  }

  // Only standalone command reports. Keep questions, warnings and instructions in the conversation.
  return parts.flatMap((part): AssistantPresentationPart[] => {
    if (part.kind !== 'prose') {
      return [part];
    }

    const report =
      /^(?:Vérifié avec|Tested with|Verified with) +`(?:npm|pnpm|yarn) (?:run )?(?:test|build|lint|check|typecheck)(?: [^\n`]*)?`[.]?[ \t]*$/gim;

    let cursor = 0;

    const result: AssistantPresentationPart[] = [];

    for (const found of part.text.matchAll(report)) {
      const index = found.index!;

      if (cursor < index) {
        result.push({ kind: 'prose', text: part.text.slice(cursor, index), offset: part.offset + cursor });
      }

      result.push({ kind: 'activity', text: found[0], offset: part.offset + index, incomplete: false });
      cursor = index + found[0].length;
    }

    if (cursor < part.text.length) {
      result.push({ kind: 'prose', text: part.text.slice(cursor), offset: part.offset + cursor });
    }

    return result;
  });
}

/*
 * A completed stream can still describe a simulated submission. This is a
 * disclosure about the reply only, never a delivery or execution verdict.
 */
export function simulatedContactReply(parts: AssistantPresentationPart[], hasActions: boolean) {
  const simulation =
    /\b(?:envoi|soumission) (?:est )?simulée?|\b(?:submission|sending|delivery) (?:is )?(?:simulated|mocked)\b/i;

  const contact = /\b(?:formulaire de contact|contact form)\b/i;

  const prose = parts
    .filter((part) => part.kind === 'prose')
    .map((part) => part.text)
    .join('\n')
    .replace(/[*_`]/g, '');

  if (!contact.test(prose) || !simulation.test(prose)) {
    return undefined;
  }

  const offer = /(?:je peux (?:lancer|exécuter)|i can run) (?:le |la |the )?(?:build|compilation|npm run build)\b/i;

  const claim =
    /(?:formulaire de contact|contact form) (?:est |is )?(?:fonctionnel|opérationnel|prêt|works|working|functional|ready)/i;

  /*
   * A prose-only delivery can claim success and defer verification.
   * Leave ordinary explanations and examples alone.
   */
  if (!hasActions && !(claim.test(prose) && offer.test(prose))) {
    return undefined;
  }

  const secondary: string[] = [];

  const visible = parts.map((part) => {
    if (part.kind !== 'prose') {
      return part;
    }

    // Preserve the live action component, even when adjacent to the claim.
    const text = part.text
      .split(/(<div class="__boltArtifact__"[^>]*><\/div>|\n)/)
      .map((line) => {
        if (line.startsWith('<div class="__boltArtifact__"')) {
          return line;
        }

        // Keep separate warnings and next steps even in the same paragraph.
        const hidden: string[] = [];

        const remaining = line.split(/(?<=[.!?])(?=\s)/).filter((sentence) => {
          const plain = sentence.replace(/[*_`]/g, '');

          if (simulation.test(plain) || claim.test(plain) || offer.test(plain)) {
            hidden.push(sentence);
            return false;
          }

          return true;
        });

        if (hidden.length) {
          secondary.push(hidden.join(''));
        }

        return remaining.join('');
      })
      .join('');

    return { ...part, text };
  });

  return { visible, secondary };
}
