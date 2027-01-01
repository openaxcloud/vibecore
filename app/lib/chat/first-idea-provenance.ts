import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export interface FirstIdeaProvenance {
  messageId: string;
  offset: number;
  contentSha256: string;
  layout?: string;
}

export function firstIdeaDigest(content: string, offset: number) {
  return bytesToHex(sha256(`${offset}:${content}`));
}

export function matchesFirstIdea(
  binding: FirstIdeaProvenance | undefined,
  messageId: string | undefined,
  content: string,
): binding is FirstIdeaProvenance {
  return Boolean(
    binding &&
      typeof messageId === 'string' &&
      binding.messageId === messageId &&
      Number.isSafeInteger(binding.offset) &&
      binding.offset > 0 &&
      binding.offset < content.length &&
      binding.contentSha256 === firstIdeaDigest(content, binding.offset),
  );
}
