// Forked by crash-api.receipt only. The parent owns the disposable DB and transport.
import { once } from 'node:events';
import { dirname } from 'node:path';
import { buildApiApp } from './api/src/app.ts';

if (
  !process.send ||
  !(
    (new URL(process.env.DATABASE_URL).hostname === '127.0.0.1' && !new URL(process.env.DATABASE_URL).search) ||
    (new URL(process.env.DATABASE_URL).hostname === 'localhost' &&
      new URL(process.env.DATABASE_URL).searchParams.get('host') === dirname(process.env.PROJECT_STORAGE_DIR))
  ) ||
  process.env.NODE_ENV !== 'test'
) {
  throw Error('fixture required');
}

async function rpc(operation, input) {
  const reply = once(process, 'message');
  process.send({ operation, input });

  const [result] = await reply;

  if (result.error) {
    throw Object.assign(new Error(), { status: result.error });
  }

  return result.value;
}

const broker = {
  reserve: (input) => rpc('reserve', input),
  importReserved: (input) => rpc('import', input),
  activate: (input) => rpc('activate', input),
  push: () => {
    throw Error();
  },
};

// Synchronize two benign public-import fixtures after their preliminary quota checks.
const race = Promise.withResolvers();

let competitors = 0;

const gitProvider = {
  async importRepository({ repositoryUrl }) {
    if (repositoryUrl === 'https://github.com/fixture/parallel.git') {
      if (++competitors === 2) {
        race.resolve();
      }

      await race.promise;
    } else if (repositoryUrl !== 'https://github.com/fixture/rollback.git') {
      throw Error('unexpected fixture');
    }

    return {
      defaultBranch: 'main',
      remoteUrl: repositoryUrl,
      files: [{ path: 'proof.txt', content: 'local', updatedAt: new Date().toISOString() }],
    };
  },
};
const app = await buildApiApp({
  privateGithub: broker,
  gitProvider,
  emailProvider: { async send() {} },
  loggerStream: {
    write(line) {
      try {
        const record = JSON.parse(line);

        if (record.err) {
          const message = String(record.err.message);

          const diagnosis = /transaction.*(timeout|expired)|timed out|timeout/i.test(message)
            ? 'transaction-timeout'
            : /connection/i.test(message)
              ? 'connection'
              : 'other';
          process.stderr.write(JSON.stringify({ diagnosis, code: record.err.code, type: record.err.type }) + '\n');
        }
      } catch {}
    },
  },
});

const url = await app.listen({ host: '127.0.0.1', port: 0 });
process.send({ url });
