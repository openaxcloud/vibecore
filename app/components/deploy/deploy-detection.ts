export type DeployDetect = {
  mode: 'server' | 'static' | 'unknown';
  framework: string;
  reason: string;
  error?: string;
  pending?: boolean;
};

/** A successful HTTP response can still be empty, malformed or internally inconsistent. */
export function parseDeployDetection(value: unknown): DeployDetect | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const { mode, framework, reason, pending, error, errorCode, reasonCode } = value as Record<string, unknown>;

  if (
    (reason !== undefined && typeof reason !== 'string') ||
    (pending !== undefined && typeof pending !== 'boolean') ||
    (error !== undefined && typeof error !== 'string')
  ) {
    return undefined;
  }

  if (mode === 'unknown') {
    if (typeof reason !== 'string' || (framework !== undefined && typeof framework !== 'string')) {
      return undefined;
    }

    return { ...value, mode, framework: framework ?? 'unknown', reason };
  }

  if (
    (mode !== 'static' && mode !== 'server') ||
    typeof framework !== 'string' ||
    !framework.trim() ||
    framework.trim().toLowerCase() === 'unknown' ||
    pending ||
    error !== undefined ||
    errorCode !== undefined
  ) {
    return undefined;
  }

  if (reasonCode !== undefined) {
    const expected = mode === 'static' ? ['STATIC_DETECTED'] : ['SERVER_DETECTED', 'DECLARED_RUN'];

    if (typeof reasonCode !== 'string' || !expected.includes(reasonCode)) {
      return undefined;
    }
  }

  return { ...value, mode, framework, reason: reason ?? '' };
}
