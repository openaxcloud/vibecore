type EnvEdit = { key: string; scope: string; fromRow?: boolean };

/** Each edit creates a fresh object, even if the user retypes the same text. */
export function envEditAfterDelete<T extends EnvEdit>(
  current: T | null,
  submitted: T | null,
  key: string,
  scope: string,
  confirmed: unknown,
): T | null {
  if (
    confirmed === true &&
    current === submitted &&
    current?.fromRow &&
    current.key === key &&
    current.scope === scope
  ) {
    return null;
  }

  return current;
}
