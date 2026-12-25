export function verifyQualificationAttestation(
  role: 'issuer' | 'gateway' | 'web',
  snapshot: string,
  signature: string,
  trustAnchor?: string,
): void;
