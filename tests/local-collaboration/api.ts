import { createServer } from 'node:http';

const project = { id: 'demo', name: 'Projet local', organizationId: 'org' };
const user = { id: 'me', email: 'lea@example.test', name: 'Lea Test' };
const organization = { id: 'org', name: 'Equipe Test' };
const workspace = { id: 'testws', name: 'Local', status: 'stopped' };

// Only the IDE document and React Router loaders reach this in-memory API.
createServer((req, res) => {
  if (req.method !== 'GET') {
    res.writeHead(405).end();
    return;
  }

  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      user,
      organization,
      organizations: [organization],
      project,
      viewerId: user.id,
      collaborators: [],
      workspace,
      workspaces: [workspace],
      recentActivity: [],
      snapshots: [],
      settings: {},
      git: {},
    }),
  );
}).listen(Number(process.env.COLLAB_FIXTURE_PORT ?? 23341), '127.0.0.1');
