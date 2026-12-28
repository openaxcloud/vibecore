/*
 * Compare nonnegative container resource quantities exactly. Limit input size and
 * exponent before BigInt arithmetic; unsupported representations require reconciliation.
 */
const decimalPowers = new Map(Object.entries({ n: -9, u: -6, m: -3, '': 0, k: 3, M: 6, G: 9, T: 12, P: 15, E: 18 }));
const binaryPowers = ['Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei'];

function parseQuantity(value: unknown) {
  if (typeof value !== 'string' || value.length > 64 || value.trim() !== value) {
    return undefined;
  }

  const match = /^\+?(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+|[KMGTPE]i|[numkMGTPE]?)$/.exec(value);

  if (!match) {
    return undefined;
  }

  const [, number, suffix] = match;
  const [whole, fraction = ''] = number.split('.');
  const binary = binaryPowers.indexOf(suffix);
  const power = binary >= 0 ? 0 : (decimalPowers.get(suffix) ?? Number(suffix.slice(1)));

  if (!Number.isSafeInteger(power) || Math.abs(power) > 63) {
    return undefined;
  }

  const coefficient = BigInt(whole + fraction) << BigInt(10 * (binary + 1));
  const exponent = power - fraction.length;

  return { coefficient, exponent };
}

export function equalResourceQuantity(left: unknown, right: unknown): boolean {
  const a = parseQuantity(left);
  const b = parseQuantity(right);

  if (!a || !b) {
    return false;
  }

  const floor = Math.min(a.exponent, b.exponent);

  return a.coefficient * 10n ** BigInt(a.exponent - floor) === b.coefficient * 10n ** BigInt(b.exponent - floor);
}

export function equalResourceQuantities(live: unknown, authored: unknown): boolean {
  if (
    !live ||
    !authored ||
    typeof live !== 'object' ||
    typeof authored !== 'object' ||
    Array.isArray(live) ||
    Array.isArray(authored)
  ) {
    return false;
  }

  return (
    Object.keys(live).length === Object.keys(authored).length &&
    Object.entries(authored).every(
      ([key, value]) =>
        Object.hasOwn(live, key) && equalResourceQuantity((live as Record<string, unknown>)[key], value),
    )
  );
}
