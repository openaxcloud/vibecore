import { startWireSupervisor } from './wire.mjs';

const [directory, authority, signer] = process.argv.slice(2);
const server = await startWireSupervisor({ directory, authority, signer, host: '127.0.0.1', port: 0 });
process.send(server.address().port);
process.once('disconnect', () => server.close());
