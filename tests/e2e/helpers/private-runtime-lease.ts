import { test as base, type TestInfo, type APIResponse } from '@playwright/test';
import { registrationLease } from '../../../scripts/qa/runtime-lease';

type Release = () => Promise<void>;
const attempts = new WeakMap<TestInfo, Release[]>();

// An automatic fixture starts before the page and is torn down after the page,
// including failed attempts. No page can reopen a workspace during stop.
export const test = process.env.VC_PRIVATE_SCENARIO_LEASE !== '1' ? base : base.extend<{ privateRuntimeLease: void }>({
  privateRuntimeLease: [async ({}, use, info) => {
    const leases: Release[] = [];
    attempts.set(info, leases);
    try {
      await use();
    } finally {
      attempts.delete(info);
      const results = await Promise.allSettled(leases.map(release => release()));
      if (results.some(result => result.status === 'rejected')) {
        throw new Error('Private runtime cleanup or capacity check failed');
      }
    }
  }, { auto: true, timeout: 45_000 }],
});

export function ownRegistration(response: APIResponse, payload: unknown) {
  const release = registrationLease(response, payload);
  if (!release) return;
  const leases = attempts.get(base.info());
  if (!leases) throw new Error('Missing private test boundary');
  leases.push(release);
}
