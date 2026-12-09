import { execFileSync } from 'node:child_process';
import { assertRecipeClusterName, assertRecipeKubeconfig } from './checks.js';

// config view is local. Project only route fields and option presence; never request raw credentials.
const fields = `{"current-context":{{printf "%q" (index . "current-context")}},
"contexts":[{{range $i,$c := .contexts}}{{if $i}},{{end}}{"name":{{printf "%q" $c.name}},"context":{
"cluster":{{printf "%q" $c.context.cluster}},"user":{{printf "%q" $c.context.user}},
"namespace":{{with $c.context.namespace}}{{printf "%q" .}}{{else}}""{{end}}}}{{end}}],
"clusters":[{{range $i,$c := .clusters}}{{if $i}},{{end}}{"name":{{printf "%q" $c.name}},"cluster":{
"server":{{printf "%q" $c.cluster.server}}{{range $k,$v := $c.cluster}}{{if ne $k "server"}},{{printf "%q" $k}}:{{if $v}}true{{else}}false{{end}}{{end}}{{end}}}}{{end}}],
"users":[{{range $i,$u := .users}}{{if $i}},{{end}}{"name":{{printf "%q" $u.name}},"user":{
{{$sep := ""}}{{range $k,$v := $u.user}}{{$sep}}{{printf "%q" $k}}:{{if $v}}true{{else}}false{{end}}{{$sep = ","}}{{end}}}}{{end}}]}`;

function readProjection(path: string) {
  return JSON.parse(
    execFileSync('kubectl', ['--kubeconfig', path, 'config', 'view', '-o', 'go-template=' + fields], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      maxBuffer: 32768,
    }),
  );
}

export function verifyLocalTarget(env: NodeJS.ProcessEnv, read = readProjection) {
  const name = env.PRIVATE_RUNTIME_RECIPE_ID;

  if (!name || env.RUNTIME_API_E2E_NAMESPACE !== name || !env.KUBECONFIG?.trim()) {
    throw Error(
      'Existing private recipe cluster required: set the recipe ID, matching namespace and isolated kubeconfig.',
    );
  }

  try {
    assertRecipeClusterName(name);

    const config = read(env.KUBECONFIG);
    assertRecipeKubeconfig(config, name);

    const namespace = config.contexts[0].context.namespace;

    if (namespace !== '' && namespace !== name) {
      throw Error();
    }
  } catch {
    throw Error('Local kind target could not be verified offline.');
  }
}

export default function preflight() {
  verifyLocalTarget(process.env);
}
