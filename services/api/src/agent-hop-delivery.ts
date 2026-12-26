// Only direct DNS lookup and TCP connect refusal establish that no request
// bytes reached the agent. A reset or an abort can follow a completed write.
export function agentConnectionWasNotSent(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 5) return false;
  const e = error as { code?: unknown; syscall?: unknown; errors?: unknown; cause?: unknown };
  if (e.errors !== undefined) {
    // Node can copy the first connection's code to the aggregate itself.
    if (e.code !== undefined && !['ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND'].includes(String(e.code))) return false;
    return (
      e.cause === undefined &&
      Array.isArray(e.errors) &&
      e.errors.length > 0 &&
      e.errors.every((item) => agentConnectionWasNotSent(item, depth + 1))
    );
  }
  if (e.code !== undefined) {
    return (
      e.cause === undefined &&
      ((e.syscall === 'connect' && e.code === 'ECONNREFUSED') ||
        (e.syscall === 'getaddrinfo' && (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN')))
    );
  }
  return agentConnectionWasNotSent(e.cause, depth + 1);
}

export function agentReadMethod(method: string) {
  return ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

export function agentDeliveryUnknown(error: unknown) {
  return (error as { agentDeliveryUnknown?: boolean } | undefined)?.agentDeliveryUnknown === true;
}
