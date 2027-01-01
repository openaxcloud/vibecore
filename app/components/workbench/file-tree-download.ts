import type { RuntimeAdapter } from '@vibecore/runtime-contract';

type FileRead = Awaited<ReturnType<RuntimeAdapter['readFile']>>;

/** Only use a fresh runtime read. The tree may contain placeholders or unsaved edits. */
export function downloadFile(name: string, { content, encoding }: FileRead) {
  // Older adapters or servers may ignore the explicit byte request. Never re-encode decoded text.
  if (typeof content !== 'string' || encoding !== 'base64') {
    throw new TypeError();
  }

  const binary = atob(content);

  if (btoa(binary) !== content) {
    throw new TypeError();
  }

  const part = Uint8Array.from(binary, (character) => character.charCodeAt(0));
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
