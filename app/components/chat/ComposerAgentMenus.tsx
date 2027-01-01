import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
  type SetStateAction,
  type Dispatch,
} from 'react';

type Menu = 'agent' | 'power';
type MenuState = [Menu | null, Dispatch<SetStateAction<Menu | null>>];

const Context = createContext<MenuState | null>(null);

/** Keyboard activation skips outside pointer events. Only one panel may own Escape in this composer. */
export function ComposerAgentMenus({ children }: { children: ReactNode }) {
  const state = useState<Menu | null>(null);

  return <Context.Provider value={state}>{children}</Context.Provider>;
}

export function useAgentMenu(menu: Menu): [boolean, Dispatch<SetStateAction<boolean>>] {
  const shared = useContext(Context);
  const standalone = useState<Menu | null>(null);
  const [active, setActive] = shared ?? standalone;

  const setOpen = useCallback<Dispatch<SetStateAction<boolean>>>(
    (next) => {
      setActive((current) => {
        const open = current === menu;
        const requested = typeof next === 'function' ? next(open) : next;

        // A late dismissal from the previous panel must leave its successor open.
        if (requested === open) {
          return current;
        }

        return requested ? menu : null;
      });
    },
    [menu, setActive],
  );

  return [active === menu, setOpen];
}
