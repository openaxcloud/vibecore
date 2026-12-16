import { permitsFailureMarker } from './failure-marker.js';

export async function previewStage(
  retry: number,
  stage: 'running' | 'open-preview' | 'iframe' | 'marker',
  run: () => Promise<void>,
) {
  if (!permitsFailureMarker(process.env)) return run();

  const emit = (state: 'start' | 'passed' | 'failed') => {
    try {
      console.log(JSON.stringify({ scenario: 'static-preview', retry, stage, state, at: Date.now() }));
    } catch {
      // Diagnostic output is best effort, including during assertion failure.
    }
  };

  emit('start');
  try {
    await run();
  } catch (error) {
    emit('failed');
    throw error;
  }
  emit('passed');
}
