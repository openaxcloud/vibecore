/** Preserve the existing two-label www instruction. No DNS zone is available to shorten other names. */
export function cnameDisplayName(hostname: string): string {
  return hostname.split('.').length === 2 ? 'www' : hostname;
}
