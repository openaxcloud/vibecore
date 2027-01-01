import type { TFunction } from 'i18next';

const codes = {
  decision: new Set(['accepted', 'rejected', 'inconclusive']),
  claim: new Set(['risk', 'verification', 'file']),
  severity: new Set(['high', 'medium', 'low']),
  conflict: new Set(['file-overlap', 'risk-disagreement', 'verification-gap', 'role-failure']),
};

// A new code may already be a valid label in a different field.
export function consensusDetailLabel(t: TFunction, field: keyof typeof codes, code: string) {
  return codes[field].has(code) ? t(`chat.consensus.detail.${code}`) : code;
}
