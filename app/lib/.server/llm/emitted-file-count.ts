import { StreamingMessageParser } from '~/lib/runtime/message-parser';

/** Count closed, addressable file instructions as interpreted by the workbench. This does not execute an action. */
export function countClosedFileInstructions(content: string): number {
  let count = 0;

  try {
    new StreamingMessageParser({
      artifactElement: () => '',
      callbacks: {
        onActionClose: ({ action }) => {
          if (action.type === 'file' && action.filePath?.trim()) {
            count++;
          }
        },
      },
    }).parse('terminal', content);
  } catch {
    // Malformed protocol cannot establish a positive terminal receipt.
    return 0;
  }

  return count;
}
