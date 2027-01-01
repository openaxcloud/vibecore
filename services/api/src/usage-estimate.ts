/** Kahan summation keeps small, repeated measurements from drifting at cent boundaries. */
export class MeasurementSum {
  value = 0;
  private _correction = 0;

  add(amount: number) {
    const adjusted = amount - this._correction;
    const next = this.value + adjusted;
    this._correction = next - this.value - adjusted;
    this.value = next;
  }
}

/**
 * Display estimates only. Normalize the aggregated category to 12 decimal places
 * of a cent before rounding up. A positive sub-unit still estimates at least one
 * cent. This never changes the meter's per-call debit or its rounding policy.
 */
export function estimateCents(cents: number) {
  return cents > 0 ? Math.max(1, Math.ceil(Number(cents.toFixed(12)))) : 0;
}
