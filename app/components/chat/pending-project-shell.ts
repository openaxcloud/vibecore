import { createContext } from 'react';

// Only the lazy module fallback is unconditionally replaced. History can load while editing.
export const pendingProjectShellContext = createContext(false);
