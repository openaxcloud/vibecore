import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const readmeStages = [
  'Open README in the project editor',
  'Confirm initial README bytes',
  'Confirm runtime ready before editing',
  'Edit README and confirm editor bytes',
  'Confirm project Save button ready',
  'Click Save and observe exact non-stream README PUT',
  'Confirm PUT status 204',
  'Confirm manifest acknowledgement',
  'Read the saved bytes from the runtime API',
  'Read the saved bytes from the agent volume',
  'Reopen README in a new tab with only the session cookie',
  'Compare the exported ZIP entry bytes',
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const allowed = new Set([...readmeStages, 'outside-step'].map((stage) => `README failed: ${stage}`));
  const starts = new Map(readmeStages.map((stage) => [`README started: ${stage}`, stage]));
  let lastStarted;
  for await (const line of createInterface({ input: process.stdin })) {
    if (allowed.has(line)) {
      console.log(line);
      lastStarted = undefined;
      break;
    }
    if (starts.has(line)) lastStarted = starts.get(line);
  }
  if (lastStarted) console.log(`README last started: ${lastStarted}`);
}
