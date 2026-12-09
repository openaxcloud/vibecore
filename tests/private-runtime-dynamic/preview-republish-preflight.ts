import { execFileSync } from 'node:child_process';
import { assertRecipeClusterName } from '../../scripts/private-runtime-recipe/checks.js';

export default function preflight() {
  const name = process.env.PRIVATE_RUNTIME_RECIPE_ID;
  if (!name || process.env.RUNTIME_API_E2E_NAMESPACE !== name || !process.env.KUBECONFIG) {
    throw Error('Existing private recipe cluster required: set the recipe ID, matching namespace and isolated kubeconfig.');
  }
  assertRecipeClusterName(name);
  execFileSync('kubectl', ['version', '--client'], { stdio: 'ignore', timeout: 5000 });
}
