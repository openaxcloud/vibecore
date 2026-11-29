/* eslint object-curly-newline: off -- Follow Prettier for nested literal objects; the repository rules conflict here. */
import { assertRecipeClusterName } from './checks.js';

export const dependencyImages = {
  postgres: 'pgvector/pgvector:pg16@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f',
  redis: 'redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe',
} as const;

/** Only local, generated credentials enter these manifests. Never log the result. */
export function recipeManifests(
  name: string,
  password: string,
  tokenSecret: string,
  managerSecret: string,
  jwtSecret: string,
  sandboxScheduling = false,
  previewSecret?: string,
  dynamicPublication = false,
  profile?: 'synthetic-transports',
) {
  assertRecipeClusterName(name);

  const syntheticTransports = profile === 'synthetic-transports';
  const metadata = (resource: string) => ({ name: resource, namespace: name, labels: { 'recipe.vibecore/id': name } });
  const env = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => ({ name: key, value }));

  const pvc = (resource: string) => ({
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: metadata(resource),
    spec: {
      accessModes: ['ReadWriteOnce'],
      storageClassName: 'standard',
      resources: { requests: { storage: '2Gi' } },
    },
  });
  const service = (resource: string, port: number) => ({
    apiVersion: 'v1',
    kind: 'Service',
    metadata: metadata(resource),
    spec: {
      type: 'ClusterIP',
      selector: { app: resource },
      ports: [{ port, targetPort: port }],
    },
  });
  const deployment = (
    resource: string,
    image: string,
    port: number | null,
    options: {
      command?: string[];
      environment?: Record<string, string>;
      secret?: boolean;
      previewCredentials?: boolean;
      storage?: string;
      mountPath?: string;
      manager?: boolean;
      probePath?: string;
    } = {},
  ) => ({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: metadata(resource),
    spec: {
      replicas: 1,
      strategy: { type: 'Recreate' },
      selector: { matchLabels: { app: resource } },
      template: {
        metadata: { labels: { app: resource, 'recipe.vibecore/id': name } },
        spec: {
          serviceAccountName: options.manager ? 'manager' : 'default',
          automountServiceAccountToken: Boolean(options.manager),
          ...(image.includes('vc-private-platform:')
            ? { securityContext: { runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 } }
            : {}),
          containers: [
            {
              name: resource,
              image,
              imagePullPolicy: 'Never',
              ...(options.command ? { command: options.command } : {}),
              env: [
                ...env(options.environment ?? {}),
                ...(resource === 'worker'
                  ? ['DATABASE_URL', 'WORKSPACE_MANAGER_SHARED_SECRET'].map((key) => ({
                      name: key,
                      valueFrom: { secretKeyRef: { name: 'local-credentials', key } },
                    }))
                  : []),
                ...(options.previewCredentials
                  ? [
                      {
                        name: 'PREVIEW_PROXY_SHARED_SECRET',
                        valueFrom: { secretKeyRef: { name: 'local-credentials', key: 'PREVIEW_PROXY_SHARED_SECRET' } },
                      },
                    ]
                  : []),
              ],
              ...(options.secret ? { envFrom: [{ secretRef: { name: 'local-credentials' } }] } : {}),
              ...(port === null ? {} : { ports: [{ containerPort: port }] }),
              readinessProbe:
                port === null
                  ? { exec: { command: ['test', '-s', '/tmp/worker-heartbeat'] } }
                  : options.probePath
                    ? { httpGet: { path: options.probePath, port }, periodSeconds: 3, timeoutSeconds: 5 }
                    : { tcpSocket: { port }, periodSeconds: 3 },
              resources: {
                requests: { cpu: '100m', memory: '128Mi' },
                limits: { memory: resource === 'api' ? '2Gi' : '1Gi' },
              },
              ...(options.storage ? { volumeMounts: [{ name: 'data', mountPath: options.mountPath }] } : {}),
            },
            ...(syntheticTransports && resource === 'api'
              ? [
                  {
                    name: 'synthetic-transports',
                    image,
                    imagePullPolicy: 'Never',
                    command: ['node', 'scripts/private-runtime-recipe/synthetic-transports.mjs'],
                    resources: { limits: { cpu: '100m', memory: '64Mi' } },
                    readinessProbe: {
                      exec: { command: ['curl', '-fsS', 'http://127.0.0.1:3189/health'] },
                    },
                  },
                ]
              : []),
          ],
          ...(options.storage
            ? { volumes: [{ name: 'data', persistentVolumeClaim: { claimName: options.storage } }] }
            : {}),
        },
      },
    },
  });

  const platform = `vc-private-platform:${name}`;

  const common = {
    NODE_ENV: 'development',
    PRIVATE_RUNTIME_RECIPE_ID: name,
    WORKSPACE_RUNTIME_NAMESPACE: name,
    WORKSPACE_STORAGE_CLASS: 'standard',
    WORKSPACE_MANAGER_URL: 'http://manager:3010',
    WORKSPACE_AGENT_IMAGE: `vc-private-agent:${name}`,
    API_BASE_URL: 'http://api:3001',
    INTERNAL_API_BASE_URL: 'http://api:3001',
    REDIS_URL: 'redis://redis:6379',
    PROJECT_STORAGE_DIR: '/data/projects',
    SCHEDULED_TASKS_SCHEDULER: 'off',
  };

  return [
    { apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'recipe.vibecore/id': name } } },
    {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: metadata('local-credentials'),
      type: 'Opaque',
      stringData: {
        DATABASE_URL: `postgresql://vibecore:${password}@postgres:5432/vibecore`,
        POSTGRES_PASSWORD: password,
        WORKSPACE_AGENT_TOKEN_SECRET: tokenSecret,
        WORKSPACE_MANAGER_SHARED_SECRET: managerSecret,
        JWT_SECRET: jwtSecret,
        ...(previewSecret ? { PREVIEW_PROXY_SHARED_SECRET: previewSecret } : {}),
      },
    },
    { apiVersion: 'v1', kind: 'ServiceAccount', metadata: metadata('manager') },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata: metadata('manager'),
      rules: [
        {
          apiGroups: [''],
          resources: ['pods', 'services', 'persistentvolumeclaims'],
          verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'],
        },
        { apiGroups: [''], resources: ['secrets'], verbs: ['get', 'create', 'update', 'patch', 'delete'] },
        ...(dynamicPublication
          ? [{ apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'create', 'update', 'patch', 'delete'] }]
          : []),
        { apiGroups: [''], resources: ['pods/log'], verbs: ['get'] },
      ],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata: metadata('manager'),
      subjects: [{ kind: 'ServiceAccount', name: 'manager', namespace: name }],
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'manager' },
    },
    pvc('postgres'),
    pvc('project-storage'),
    service('postgres', 5432),
    deployment('postgres', `vc-private-postgres:${name}`, 5432, {
      secret: true,
      storage: 'postgres',
      mountPath: '/var/lib/postgresql/data',
      environment: { POSTGRES_USER: 'vibecore', POSTGRES_DB: 'vibecore', PGDATA: '/var/lib/postgresql/data/pgdata' },
    }),
    service('redis', 6379),
    deployment('redis', `vc-private-redis:${name}`, 6379),
    {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: metadata('migrate'),
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: 600,
        template: {
          spec: {
            automountServiceAccountToken: false,
            restartPolicy: 'Never',
            containers: [
              {
                name: 'migrate',
                image: platform,
                imagePullPolicy: 'Never',
                command: [
                  'sh',
                  '-ec',
                  'pnpm --filter @vibecore/database db:deploy && pnpm --filter @vibecore/database db:seed',
                ],
                envFrom: [{ secretRef: { name: 'local-credentials' } }],
                env: env({ NODE_ENV: 'development' }),
              },
            ],
          },
        },
      },
    },
    service('manager', 3010),
    deployment('manager', platform, 3010, {
      command: ['pnpm', '--filter', '@vibecore/workspace-manager', 'exec', 'tsx', 'src/server.ts'],
      secret: true,
      manager: true,
      probePath: '/health',
      environment: {
        ...common,
        NODE_ENV: 'test',
        ...(sandboxScheduling ? {} : { WORKSPACE_DISABLE_SANDBOX_SCHEDULING: '1' }),
        WORKSPACE_MANAGER_PORT: '3010',
      },
    }),
    ...(previewSecret
      ? [
          ...(dynamicPublication
            ? [
                deployment('worker', platform, null, {
                  command: ['pnpm', '--filter', '@vibecore/worker', 'exec', 'tsx', 'src/index.ts'],
                  environment: {
                    REDIS_URL: common.REDIS_URL,
                    API_BASE_URL: common.API_BASE_URL,
                    DEPLOY_WORKER_CONCURRENCY: '1',
                  },
                }),
              ]
            : []),
          service('preview-proxy', 3020),
          deployment('preview-proxy', platform, 3020, {
            command: ['pnpm', '--filter', '@vibecore/preview-proxy', 'exec', 'tsx', 'src/server.ts'],
            probePath: '/health',
            environment: {
              WORKSPACE_MANAGER_URL: common.WORKSPACE_MANAGER_URL,
              PREVIEW_PROXY_PORT: '3020',
              PREVIEW_DOMAIN: 'localhost',
              ...(dynamicPublication
                ? {
                    API_BASE_URL: common.API_BASE_URL,
                    SERVER_DEPLOY_UPSTREAM_TEMPLATE: `http://app-{deploymentId}.${name}.svc.cluster.local`,
                  }
                : {}),
            },
            previewCredentials: true,
          }),
        ]
      : []),
    service('api', 3001),
    deployment('api', platform, 3001, {
      command: ['pnpm', '--filter', '@vibecore/api', 'exec', 'tsx', 'src/server.ts'],
      secret: true,
      storage: 'project-storage',
      mountPath: '/data/projects',
      probePath: '/health',
      environment: {
        ...common,
        ...(syntheticTransports ? { EMAIL_HTTP_ENDPOINT: 'http://127.0.0.1:3189/mail' } : {}),
        API_HOST: '0.0.0.0',
        API_PORT: '3001',
        RATE_LIMIT_FORCE_SHARED: '1',
        ...(previewSecret
          ? {
              ...(dynamicPublication ? { SERVER_DEPLOY_DOMAIN: 'localhost' } : {}),
              API_CORS_ORIGINS: 'http://127.0.0.1:5173',
              PREVIEW_URL_TEMPLATE: 'http://{workspaceId}-{port}.localhost:3020/',
              AUTH_REGISTER_RATE_LIMIT_MAX: '2000',
              AUTH_LOGIN_RATE_LIMIT_MAX: '2000',
            }
          : {}),
      },
    }),
  ];
}
