import { describe, expect, it } from 'vitest';
import {
  PROJECT_AGENT_PANEL_DEFAULT_WIDTH,
  PROJECT_AGENT_PANEL_MAX_WIDTH,
  PROJECT_AGENT_PANEL_MIN_WIDTH,
  clampProjectAgentPanelWidth,
  defaultProjectAgentPanelWidth,
  projectAgentStopLabel,
  projectPanelSizes,
} from './project-agent-layout';

describe('project agent panel layout', () => {
  it('keeps the agent panel wide enough to remain readable', () => {
    expect(clampProjectAgentPanelWidth(240)).toBe(PROJECT_AGENT_PANEL_MIN_WIDTH);
    expect(clampProjectAgentPanelWidth(360)).toBe(360);
    expect(clampProjectAgentPanelWidth(900)).toBe(PROJECT_AGENT_PANEL_MAX_WIDTH);
  });

  it('uses 25 percent of the viewport as the desktop default with hard bounds', () => {
    expect(defaultProjectAgentPanelWidth(1440)).toBe(360);
    expect(defaultProjectAgentPanelWidth(960)).toBe(PROJECT_AGENT_PANEL_MIN_WIDTH);
    expect(defaultProjectAgentPanelWidth(3200)).toBe(PROJECT_AGENT_PANEL_MAX_WIDTH);
    expect(defaultProjectAgentPanelWidth()).toBe(PROJECT_AGENT_PANEL_DEFAULT_WIDTH);
  });

  it('names the running agent stop action from the active provider or model', () => {
    expect(projectAgentStopLabel('Anthropic', 'claude-sonnet-4.5')).toBe('Stop Claude');
    expect(projectAgentStopLabel('OpenRouter', 'anthropic/claude-sonnet-4.5')).toBe('Stop Claude');
    expect(projectAgentStopLabel('OpenAI', 'gpt-5.4')).toBe('Stop agent');
    expect(projectAgentStopLabel('Anthropic', 'claude-sonnet-4.5', 'fr-FR')).toBe('Arrêter Claude');
    expect(projectAgentStopLabel('OpenAI', 'gpt-5.4', 'fr-FR')).toBe('Arrêter l’agent');
  });
});

describe('desktop project panel sizes', () => {
  it.each([280, undefined])('restores real pixels with a %s px library', (library) => {
    const sizes = projectPanelSizes(1391, 420, library);
    expect(sizes.width).toBe(library ? 1375 : 1383);
    expect((sizes.layout[0] * sizes.width) / 100).toBeCloseTo(420);
    expect(sizes.layout.reduce((total, size) => total + size, 0)).toBeCloseTo(100);
    expect(sizes.layout[1]).toBe(sizes.workspace);
    expect(sizes.layout.length).toBe(library ? 3 : 2);
  });

  it('bounds stored sizes and reserves space for the workspace', () => {
    const small = projectPanelSizes(976, 560, 360);
    expect(small.workspace).toBeCloseTo(35);
    expect((small.agent * small.width) / 100).toBeCloseTo(PROJECT_AGENT_PANEL_MIN_WIDTH);

    const wide = projectPanelSizes(1920, 900);
    expect((wide.agent * wide.width) / 100).toBeCloseTo(PROJECT_AGENT_PANEL_MAX_WIDTH);
    expect(projectPanelSizes(1391).layout).toEqual([100]);
    expect(projectPanelSizes(1391, undefined, 280).layout).toHaveLength(2);
  });
});
