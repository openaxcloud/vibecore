import { createServer } from 'node:http';

// Read-only fixture for the real project loaders. No account or workspace is provisioned.
const organization = { id: 'org', slug: 'atelier', name: 'Atelier', role: 'owner' };

const projects = ['alpha', 'beta'].map((id) => ({
  id,
  slug: id,
  name: 'Projet ' + id,
  organizationId: organization.id,
  organizationSlug: organization.slug,
  status: 'active',
  role: 'owner',
  updatedAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
}));

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const id = url.pathname === '/projects/resolve' ? url.searchParams.get('projectSlug') : url.pathname.split('/')[2];
  const project = projects.find((item) => item.id === id);

  if (request.method !== 'GET' || (url.pathname.startsWith('/projects/') && !project)) {
    response.writeHead(404).end();
    return;
  }

  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(
    JSON.stringify({
      project,
      projects,
      organization,
      organizations: [organization],
      viewerId: 'ui',
      user: { id: 'ui', name: 'Test', email: 'ui@example.invalid' },
      plan: { name: 'Free' },
      usage: [],
      workspaces: [],
      collaborators: [],
      recentActivity: [],
      git: {},
      notifications: [],
      files: [],
      messages: [],
      items: [],
      activities: [],
      conversations: [],
      state: null,
    }),
  );
}).listen(3911, '127.0.0.1');
