// Registry-owner reconciliation. No HTTP route and no authority over a wallet.
// Only this affirmative result, read on the primary, can attest "never dispatched".
export async function fenceUnsentQualification(
  registry: { query(sql: string, args: string[]): Promise<{ rows: unknown[] }> },
  permit: { account: string; organization: string; project: string; run: string; hash: string },
): Promise<boolean> {
  const result = await registry.query(
    `UPDATE qualification_envelope SET canceled_unsent=true, permit_expires=least(permit_expires, statement_timestamp())
     WHERE account=$1 AND organization=$2 AND project=$3 AND run=$4 AND permit_hash=$5
       AND cardinality(calls)=0 AND pending IS NULL AND committed=0 AND ticket_digest IS NULL
       AND max_calls=1 AND measured_microusd IS NULL RETURNING 1`,
    [permit.account, permit.organization, permit.project, permit.run, permit.hash],
  );
  return result.rows.length === 1;
}
