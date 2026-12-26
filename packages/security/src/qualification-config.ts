import { verifyQualificationAttestation } from './qualification-attestation.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// These files are supplied by the operator, independently mounted for each role.
export async function qualificationConfig(expectedRole: 'issuer' | 'gateway') {
  const role = process.env.VIBECORE_QUALIFICATION_ROLE;
  if (role === undefined) return undefined;
  const unavailable = () => Object.assign(new Error(), { code: 'QUALIFICATION_CONFIGURATION_REFUSED' });
  try {
    if (role !== expectedRole) throw unavailable();
    const dir = process.env.QUALIFICATION_MOUNT || '/run/vibecore/qualification';
    const read = async (name: string) => {
      const value = (await readFile(join(dir, name), 'utf8')).trim();
      if (!value) throw unavailable();
      return value;
    };
    const snapshot = await read('release.json');
    const gate = JSON.parse(snapshot);
    const verify = async () => {
      verifyQualificationAttestation(
        expectedRole,
        snapshot,
        await read('approval.sig'),
        process.env.QUALIFICATION_ATTESTOR_PUBLIC_KEY,
      );
      if (Date.now() >= gate.expires || (await read('release.json')) !== snapshot) throw unavailable();
    };
    if (
      !/^sha256:[a-f0-9]{64}$/.test(gate.digest) ||
      gate.digest !== process.env.QUALIFICATION_IMAGE_DIGEST ||
      !Number.isSafeInteger(gate.expires) ||
      ![gate.account, gate.organization, gate.project, gate.run].every(
        (v) => typeof v === 'string' && v.trim().length > 0,
      )
    )
      throw unavailable();
    await verify();
    const dsn = await read('registry-dsn');
    if (!['postgres:', 'postgresql:'].includes(new URL(dsn).protocol)) throw unavailable();
    const scope = {
      account: String(gate.account),
      organization: String(gate.organization),
      project: String(gate.project),
      run: String(gate.run),
    };
    return { scope, expires: Number(gate.expires), dsn, read, verify };
  } catch {
    throw unavailable();
  }
}
