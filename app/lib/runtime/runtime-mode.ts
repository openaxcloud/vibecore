import type { RuntimeMode } from '@vibecore/runtime-contract';

export function getRuntimeMode(): RuntimeMode {
  const explicitMode = (import.meta.env.RUNTIME_MODE ?? import.meta.env.VITE_RUNTIME_MODE) as RuntimeMode | undefined;

  if (explicitMode === 'webcontainer' || explicitMode === 'remote-kubernetes') {
    return explicitMode;
  }

  /*
   * Commercial SaaS deployments must pin RUNTIME_MODE=remote-kubernetes.
   * Local/dev keeps WebContainer as the default so existing Bolt workflows stay unchanged.
   */
  if (import.meta.env.PROD && import.meta.env.VITE_SAAS_COMMERCIAL === 'true') {
    return 'remote-kubernetes';
  }

  return 'webcontainer';
}
