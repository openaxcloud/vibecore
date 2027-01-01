import type { RuntimeAdapter } from '@vibecore/runtime-contract';

type FileRead = Awaited<ReturnType<RuntimeAdapter['readFile']>>;

/** Only use a fresh runtime read. The tree may contain placeholders or unsaved edits. */
export function downloadFile(name: string, { content, encoding }: FileRead) {
  if (typeof content !== 'string' || (encoding !== 'utf8' && encoding !== 'base64')) {
    throw new TypeError();
  }

  let part: BlobPart;

  if (encoding === 'base64') {
    const binary = atob(content);

    if (btoa(binary) !== content) {
      throw new TypeError();
    }

    part = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } else {
    // Older agents may have replaced invalid bytes with U+FFFD. The original is then ambiguous.
    if (content.includes('\uFFFD') || /[\uD800-\uDFFF]/u.test(content)) {
      throw new TypeError();
    }

    part = content;
  }

  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([part], { type: 'application/octet-stream' }));

  try {
    link.href = url;
    link.download = name;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();

    // Give the browser time to consume the blob after the click.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
