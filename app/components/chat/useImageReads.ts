import { useLayoutEffect, useMemo, useReducer } from 'react';
import { toast } from 'react-toastify';
import { decideImageAttachment } from './image-attachments';

interface ImageEntry {
  file: File;
  url: string;
}

function createDraft() {
  const reads = new Set<AbortController>();

  let entries: ImageEntry[] = [];
  let generation = 0;

  function cancel() {
    for (const read of reads) {
      read.abort();
    }

    reads.clear();
  }

  function discard() {
    generation++;
    cancel();
    entries = [];
  }

  return {
    reads,
    cancel,
    discard,
    get generation() {
      return generation;
    },
    get entries() {
      return entries;
    },
    append(entry: ImageEntry) {
      entries = [...entries, entry];
    },
    remove(selection: ImageEntry[]) {
      entries = entries.filter((entry) => !selection.includes(entry));
    },
  };
}

export function useImageReads(scope: string, language: string) {
  /*
   * The live draft also covers two callbacks in one React batch. Never reconstruct
   * it from a rendered array when a different read might already have completed.
   */
  const draft = useMemo(createDraft, [scope]);
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  const { reads, entries, generation } = draft;
  const current = () => generation === draft.generation;

  useLayoutEffect(() => {
    // StrictMode replays layout effects. Publish the new generation on remount.
    refresh();

    return draft.discard;
  }, [draft]);

  async function add(
    file: File,
    failure: string,
    prepare?: (file: File) => Promise<File | null>,
    decodeFailure?: string,
  ) {
    if (!current()) {
      return false;
    }

    const decision = decideImageAttachment({
      fileSizeBytes: file.size,
      fileType: file.type,
      currentAttachmentCount: draft.entries.length + reads.size,
      language,
    });

    if (decision.action === 'reject') {
      toast.error(decision.message);

      return false;
    }

    const read = new AbortController();
    reads.add(read);
    refresh();

    try {
      const processed = prepare ? await prepare(file) : file;

      if (read.signal.aborted) {
        return false;
      }

      if (!processed) {
        toast.error(decodeFailure ?? failure);

        return false;
      }

      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();

        reader.onload = () => {
          const data = reader.result;

          if (typeof data !== 'string' || !data.startsWith('data:image/') || !data.includes(';base64,')) {
            reject(new Error('Invalid image data'));
            return;
          }

          resolve(data);
        };
        reader.onabort = reader.onerror = () => reject(reader.error);
        read.signal.addEventListener('abort', () => reader.abort(), { once: true });
        reader.readAsDataURL(processed);
      });

      if (read.signal.aborted || !current()) {
        return false;
      }

      draft.append({ file: processed, url });

      return true;
    } catch {
      if (!read.signal.aborted) {
        toast.error(failure);
      }

      return false;
    } finally {
      if (reads.delete(read)) {
        refresh();
      }
    }
  }

  const blocksSend = () => !current() || reads.size > 0;

  function snapshot() {
    if (blocksSend()) {
      return undefined;
    }

    const selection = draft.entries;
    const attachments = selection.map(({ file, url }) => ({ name: file.name, contentType: file.type, url }));

    return {
      images: attachments.map(({ url }) => url),
      options: attachments.length ? { experimental_attachments: attachments } : undefined,
      consume() {
        if (!current() || selection.some((entry) => !draft.entries.includes(entry))) {
          return false;
        }

        draft.remove(selection);
        refresh();

        return true;
      },
    };
  }

  return {
    add,
    snapshot,
    blocksSend,
    busy: reads.size > 0,
    files: entries.map(({ file }) => file),
    images: entries.map(({ url }) => url),
    remove(index: number) {
      if (current() && entries[index]) {
        draft.remove([entries[index]]);
        refresh();
      }
    },
    cancel() {
      if (current()) {
        draft.cancel();
        refresh();
      }
    },
    discard: useMemo(
      () => () => {
        draft.discard();
        refresh();
      },
      [draft],
    ),
  };
}
