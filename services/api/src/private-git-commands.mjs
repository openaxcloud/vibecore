import { randomUUID } from 'node:crypto';

/*
 * The API producer derives scope from authenticated admission. Expose only
 * take to the authority. Neither operation is a public HTTP endpoint.
 */
export function gitCommands(db) {
  return {
    async admit(scope) {
      const id = randomUUID();
      await db.query(
        'DELETE FROM "GitHubGitCommand" WHERE id IN (SELECT id FROM "GitHubGitCommand" WHERE expires <= CURRENT_TIMESTAMP ORDER BY expires LIMIT 64)',
      );
      await db.query('INSERT INTO "GitHubGitCommand" (id,scope) VALUES ($1,$2)', [id, JSON.stringify(scope)]);

      return id;
    },
    async take(id) {
      const { rows } = await db.query(
        'DELETE FROM "GitHubGitCommand" WHERE id=$1 AND expires>CURRENT_TIMESTAMP RETURNING scope',
        [id],
      );
      return rows[0]?.scope;
    },
  };
}
