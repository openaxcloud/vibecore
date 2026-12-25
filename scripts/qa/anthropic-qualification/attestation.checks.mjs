import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureAnchor, fixtureApproval } from './fixture-approval.mjs';
import { verifyQualificationAttestation as verify } from '../../../packages/security/src/qualification-attestation.mjs';
test('only an independently approved, fresh snapshot for the exact role admits', () => {
  for (const role of ['web', 'issuer', 'gateway']) {
    const { snapshot, signature } = fixtureApproval(role, { run: 'fixture', expires: Date.now() + 60000 });
    assert.doesNotThrow(() => verify(role, snapshot, signature, fixtureAnchor));
    assert.throws(() => verify(role, snapshot, '', fixtureAnchor));
    assert.throws(() => verify(role, snapshot, signature, undefined));
    assert.throws(() => verify(role, snapshot.replace('fixture', 'another'), signature, fixtureAnchor));
    assert.throws(() => verify(role === 'web' ? 'gateway' : 'web', snapshot, signature, fixtureAnchor));
    const expired = fixtureApproval(role, { expires: Date.now() - 1 });
    assert.throws(() => verify(role, expired.snapshot, expired.signature, fixtureAnchor));
  }
});
