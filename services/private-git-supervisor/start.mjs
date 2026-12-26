import { startWireSupervisor, verifyPeers } from './wire.mjs';

try {
  if (process.env.PRIVATE_GIT_WIRE_ENABLED !== '1') {
    throw Error();
  }

  const run = process.argv[2] === '--check-peers' ? verifyPeers : startWireSupervisor;
  await run({
    directory: '/var/run/private-git-wire',
    authority: process.env.PRIVATE_GIT_AUTHORITY_ORIGIN,
    signer: process.env.PRIVATE_GIT_SIGNER_ORIGIN,
    host: '0.0.0.0',
    port: 8443,
  });
} catch {
  process.stderr.write('PRIVATE_GIT_WIRE_UNAVAILABLE\n');
  process.exitCode = 1;
}
