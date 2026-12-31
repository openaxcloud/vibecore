import { formatAssistantMessageCopy, type AssistantMessageCopy } from '~/lib/i18n/catalogs/assistant-message';

export function AgentReportLabel({ result, copy }: { result: unknown; copy: AssistantMessageCopy }) {
  const reportedStatus =
    result && typeof result === 'object' && 'reportedStatus' in result ? result.reportedStatus : undefined;

  return (
    <p className="text-[11px] text-bolt-elements-textSecondary">
      {reportedStatus === 'partial' || reportedStatus === 'failed'
        ? formatAssistantMessageCopy(copy['assistantMessage.lanes.reportedStatus'], {
            status: copy[`assistantMessage.status.${reportedStatus}`],
          })
        : copy['assistantMessage.lanes.agentSummary']}
    </p>
  );
}

/** Presentation only: retain the original report without treating it as validation. */
export function AgentLaneSummary({
  value,
  copy,
  result,
  streaming = false,
  isReport = true,
  status,
}: {
  value: string;
  copy: AssistantMessageCopy;
  result?: unknown;
  streaming?: boolean;
  isReport?: boolean;
  status?: string;
}) {
  const outputLabel = status ?? getAgentOutputLabel(result, copy);

  const emitted = result && typeof result === 'object' && 'emittedFiles' in result ? result.emittedFiles : undefined;

  const emittedFiles =
    Array.isArray(emitted) && emitted.every((file): file is string => typeof file === 'string') ? emitted : undefined;
  const emissionLabel = emittedFiles
    ? formatAssistantMessageCopy(copy['assistantMessage.lanes.emittedFiles'], { count: emittedFiles.length })
    : undefined;

  if (!value.trim() && !result) {
    return null;
  }

  let summary = value;

  try {
    const parsed: unknown = JSON.parse(value);

    if (parsed !== null && typeof parsed === 'object') {
      const report = parsed as Record<string, unknown>;
      const prose = report.summary ?? report.text ?? report.message;
      summary = typeof prose === 'string' ? prose : copy['assistantMessage.lanes.structured'];
    }
  } catch {
    if (/^[{[]/.test(value.trim())) {
      summary = copy['assistantMessage.lanes.structured'];
    }
  }

  if (summary.trim() === 'The agent returned an empty response.') {
    summary = copy['assistantMessage.lanes.emptyResponse'];
  }

  if (summary.trim() === 'The agent emitted actions without a valid report. Execution has not been observed.') {
    summary = copy['assistantMessage.lanes.actionsWithoutReport'];
  }

  const reportLabel = isReport && <AgentReportLabel result={result} copy={copy} />;

  return (
    <div className="bolt-agent-lane-summary" data-streaming={streaming}>
      <div data-testid="agent-lane-output" className="bolt-agent-lane-output text-bolt-elements-textSecondary">
        {outputLabel && <div className="break-words">{outputLabel}</div>}
        {emissionLabel && <div className="break-words">{emissionLabel}</div>}
      </div>
      {reportLabel}
      <div
        data-testid="agent-lane-apercu"
        className="bolt-agent-lane-preview mt-1 overflow-hidden line-clamp-3 text-bolt-elements-textSecondary"
      >
        {summary}
      </div>
      <details className="mt-1 min-w-0 text-[11px] text-bolt-elements-textSecondary">
        <summary className="flex min-h-[44px] cursor-pointer items-center rounded focus-visible:outline focus-visible:outline-2">
          {copy['assistantMessage.lanes.details']}
        </summary>
        {emittedFiles && (
          <ul>
            {emittedFiles.map((file, index) => (
              <li key={index} className="break-words [overflow-wrap:anywhere]">
                {file}
              </li>
            ))}
          </ul>
        )}
        {reportLabel}
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
          {value}
        </pre>
      </details>
    </div>
  );
}

/** Consensus contains model claims, not proof that a check ran. */
export function AgentVerificationClaims({ consensus, copy }: { consensus: unknown; copy: AssistantMessageCopy }) {
  const consolidated =
    consensus && typeof consensus === 'object' && 'consolidated' in consensus ? consensus.consolidated : undefined;
  const claims =
    consolidated && typeof consolidated === 'object' && 'agreedVerificationClaims' in consolidated
      ? consolidated.agreedVerificationClaims
      : undefined;

  if (
    !Array.isArray(claims) ||
    !claims.length ||
    !claims.every((claim): claim is string => typeof claim === 'string')
  ) {
    return null;
  }

  return (
    <details className="min-w-0 text-xs">
      <summary className="flex min-h-[44px] cursor-pointer items-center rounded focus-visible:outline focus-visible:outline-2">
        {copy['assistantMessage.lanes.agreedClaims']}
      </summary>
      <p>{copy['assistantMessage.lanes.unverifiedClaims']}</p>
      <ul>
        {claims.map((claim, index) => (
          <li key={index} className="break-words [overflow-wrap:anywhere]">
            {claim}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function getAgentOutputLabel(result: unknown, copy: AssistantMessageCopy): string | undefined {
  const outputState = result && typeof result === 'object' && 'outputState' in result ? result.outputState : undefined;

  const outputKey =
    typeof outputState === 'string' &&
    ['empty', 'actions_without_report', 'report', 'invalid_report', 'interrupted'].includes(outputState)
      ? (`assistantMessage.lanes.output.${outputState}` as keyof AssistantMessageCopy)
      : undefined;

  return outputKey ? copy[outputKey] : undefined;
}
