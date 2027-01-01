export const PROJECT_AGENT_PANEL_DEFAULT_WIDTH = 360;
export const PROJECT_AGENT_PANEL_MIN_WIDTH = 340;
export const PROJECT_AGENT_PANEL_MAX_WIDTH = 560;

export function clampProjectAgentPanelWidth(width: number) {
  return Math.min(PROJECT_AGENT_PANEL_MAX_WIDTH, Math.max(PROJECT_AGENT_PANEL_MIN_WIDTH, Math.round(width)));
}

export function defaultProjectAgentPanelWidth(viewportWidth?: number) {
  if (!viewportWidth || !Number.isFinite(viewportWidth)) {
    return PROJECT_AGENT_PANEL_DEFAULT_WIDTH;
  }

  return clampProjectAgentPanelWidth(viewportWidth * 0.25);
}

const PROJECT_AGENT_STOP_COPY = {
  en: { claude: 'Stop Claude', agent: 'Stop agent' },
  fr: { claude: 'Arrêter Claude', agent: 'Arrêter l’agent' },
} as const;

export function projectAgentStopLabel(providerName?: string, model?: string, language?: string | null) {
  const target = `${providerName ?? ''} ${model ?? ''}`.toLowerCase();
  const copy = language?.toLowerCase().startsWith('fr') ? PROJECT_AGENT_STOP_COPY.fr : PROJECT_AGENT_STOP_COPY.en;

  return target.includes('anthropic') || target.includes('claude') ? copy.claude : copy.agent;
}

// Panel percentages divide the flex space left after the fixed 8px handles.
export function projectPanelSizes(groupWidth: number, agentWidth?: number, rightWidth?: number) {
  const handles = Number(agentWidth !== undefined) + Number(rightWidth !== undefined);
  const width = Math.max(1, groupWidth - handles * 8);
  const percent = (pixels: number) => (pixels / width) * 100;
  const agentMin = percent(PROJECT_AGENT_PANEL_MIN_WIDTH);
  const agentMax = Math.max(agentMin, Math.min(36, percent(PROJECT_AGENT_PANEL_MAX_WIDTH)));
  const rightMax = 65 - (agentWidth === undefined ? 0 : agentMin);
  const right = Math.min(rightMax, percent(rightWidth ?? 0));
  const agent = agentWidth === undefined ? 0 : Math.max(agentMin, Math.min(agentMax, 65 - right, percent(agentWidth)));
  const workspace = 100 - agent - right;

  const layout = [
    ...(agentWidth === undefined ? [] : [agent]),
    workspace,
    ...(rightWidth === undefined ? [] : [right]),
  ];

  return { width, agent, agentMin, agentMax, workspace, right, rightMax, layout };
}
