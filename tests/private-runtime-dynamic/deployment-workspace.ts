// Read from the selected READY deployment. Never substitute the requested workspace in the receipt.
export function verifiedDeploymentWorkspace(reported: string | null | undefined, expected: string): string {
  if (!reported || reported !== expected) throw Error('Published deployment workspace is missing or mismatched');
  return reported;
}
