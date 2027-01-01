import type { AgentPatchProposal } from '~/lib/stores/workbench';

// A translated error alone cannot establish what failed after a reload.
function hasImportFailure(row: AgentPatchProposal) {
  const diagnostic = row.validationDiagnostic;

  return (
    row.status === 'failed' &&
    diagnostic?.scope === 'file' &&
    diagnostic.stageKey === 'workbenchRuntime.patch.stage.validation' &&
    diagnostic.reasonKey === 'workbenchRuntime.patch.reason.import' &&
    row.missingImport?.filePath?.trim() &&
    row.missingImport.importSpecifier?.trim() &&
    row.filePath?.trim() &&
    row.relativePath?.trim() &&
    typeof row.originalContent === 'string' &&
    typeof row.proposedContent === 'string' &&
    row.error?.trim() &&
    !row.conflit &&
    !row.tronquee &&
    !row.stopped &&
    !row.enFlux &&
    !row.awaitingBatch
  );
}

function sameFailure(a: AgentPatchProposal, b: AgentPatchProposal) {
  return (
    a.filePath === b.filePath &&
    a.relativePath === b.relativePath &&
    a.missingImport?.filePath === b.missingImport?.filePath &&
    a.missingImport?.importSpecifier === b.missingImport?.importSpecifier &&
    a.error === b.error &&
    a.relueDeLaBase === b.relueDeLaBase &&
    a.originalContent === b.originalContent &&
    a.proposedContent === b.proposedContent
  );
}

// Only group cards. The original queue remains authoritative for counts and retries.
export function groupPatchAttempts(rows: AgentPatchProposal[]) {
  const groups: AgentPatchProposal[][] = [];
  const byPath = new Map<string, AgentPatchProposal[][]>();
  const positions = new Map<string, number>();
  const totals = new Map<string, number>();

  // Number attempts by creation time without changing the queue’s display or retry order.
  for (const row of [...rows].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    const path = row.relativePath;
    const number = (totals.get(path) ?? 0) + 1;
    positions.set(row.id, number);
    totals.set(path, number);
  }

  for (const row of rows) {
    const path = row.relativePath;

    if (!hasImportFailure(row)) {
      groups.push([row]);
      continue;
    }

    const candidates = byPath.get(path) ?? [];
    const match = candidates.find(([first]) => sameFailure(first, row));

    if (match) {
      match.push(row);
    } else {
      const group = [row];
      groups.push(group);
      candidates.push(group);
      byPath.set(path, candidates);
    }
  }

  return { groups, totals, positions };
}
