import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('declares the message renderer’s external runtime imports in the web production manifest', () => {
  const file = 'app/components/chat/UserMessage.tsx';
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  );
  const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));

  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      statement.importClause?.isTypeOnly ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      continue;
    }

    const specifier = statement.moduleSpecifier.text;

    if (specifier.startsWith('.') || specifier.startsWith('~/')) {
      continue;
    }

    const name = specifier
      .split('/')
      .slice(0, specifier.startsWith('@') ? 2 : 1)
      .join('/');
    expect(dependencies, specifier).toHaveProperty(name);
  }
});
