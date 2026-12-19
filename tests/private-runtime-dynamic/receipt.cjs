const combined = 'preview-republish';

function publicationConfig(mode) {
  if (mode === undefined) return 'playwright.config.ts';
  if (mode === combined) return 'preview-republish.config.ts';
  throw Error('Unknown private publication mode');
}

function validReceipt(proof, commit, mode) {
  if (
    typeof commit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(commit) ||
    proof?.commit !== commit ||
    proof.savedVersion !== true ||
    proof.podEndpointReady !== true ||
    proof.anonymousResponses !== 2 ||
    proof.httpStatus !== 200 ||
    proof.exactCalculation !== true ||
    proof.network !== 'local'
  )
    return false;

  if (mode === undefined) return proof.contract === undefined;
  if (mode !== combined || proof.contract !== combined) return false;

  const { first, second, savedSha256, reopenedSha256 } = proof;
  const present = (value) => typeof value === 'string' && value.trim().length > 0;
  return (
    present(first?.projectId) &&
    first.projectId === second?.projectId &&
    present(first.workspaceId) &&
    first.workspaceId === second.workspaceId &&
    present(first.id) &&
    present(second.id) &&
    first.id !== second.id &&
    second.previousDeployment === first.id &&
    present(first.version) &&
    present(second.version) &&
    first.version !== second.version &&
    typeof savedSha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(savedSha256) &&
    reopenedSha256 === savedSha256
  );
}

module.exports = { publicationConfig, validReceipt };
