import { useLayoutEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'react-toastify';
import { decideImageAttachment, MAX_IMAGE_ATTACHMENTS } from './image-attachments';

export function useImageReads(
  scope: string,
  count: number,
  language: string,
  setFiles?: Dispatch<SetStateAction<File[]>>,
  setImages?: Dispatch<SetStateAction<string[]>>,
) {
  // Reserve synchronously, before decoding. All input methods share these slots.
  const reads = useMemo(() => new Set<AbortController>(), [scope]);
  const [pending, setPending] = useState(0);

  function cancel() {
    for (const read of reads) {
      read.abort();
    }

    reads.clear();
    setPending(0);
  }

  useLayoutEffect(() => {
    setPending(0);

    return () => {
      for (const read of reads) {
        read.abort();
      }

      reads.clear();
    };
  }, [reads]);

  async function add(
    file: File,
    failure: string,
    prepare?: (file: File) => Promise<File | null>,
    decodeFailure?: string,
  ) {
    const decision = decideImageAttachment({
      fileSizeBytes: file.size,
      fileType: file.type,
      currentAttachmentCount: count + reads.size,
      language,
    });

    if (decision.action === 'reject') {
      toast.error(decision.message);

      return;
    }

    const read = new AbortController();
    reads.add(read);
    setPending(reads.size);

    try {
      const processed = prepare ? await prepare(file) : file;

      if (read.signal.aborted) {
        return;
      }

      if (!processed) {
        toast.error(decodeFailure ?? failure);

        return;
      }

      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onabort = reader.onerror = () => reject(reader.error);
        read.signal.addEventListener('abort', () => reader.abort(), { once: true });
        reader.readAsDataURL(processed);
      });

      if (!read.signal.aborted) {
        setFiles?.((files) => (files.length < MAX_IMAGE_ATTACHMENTS ? [...files, processed] : files));
        setImages?.((images) => (images.length < MAX_IMAGE_ATTACHMENTS ? [...images, data] : images));
      }
    } catch {
      if (!read.signal.aborted) {
        toast.error(failure);
      }
    } finally {
      if (reads.delete(read)) {
        setPending(reads.size);
      }
    }
  }

  // Also check the live set for an Enter pressed before React commits the reservation.
  return { add, cancel, busy: pending > 0, blocksSend: () => pending > 0 || reads.size > 0 };
}
