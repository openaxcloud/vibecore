import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// undefined = no report in this view, null = report available but closed.
const Target = createContext<HTMLDivElement | null | undefined>(undefined);
const Attach = createContext<((node: HTMLDivElement | null) => void) | null>(null);

export function PatchEvidenceProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [target, attach] = useState<HTMLDivElement | null>(null);

  return (
    <Attach.Provider value={attach}>
      <Target.Provider value={enabled ? target : undefined}>{children}</Target.Provider>
    </Attach.Provider>
  );
}

export function PatchEvidenceTarget() {
  const attach = useContext(Attach);

  return <div ref={attach} className="min-w-0 break-words" />;
}

export function RefusedReplyEvidence({ children }: { children: ReactNode }) {
  const target = useContext(Target);

  if (target === undefined) {
    return children;
  }

  return target ? createPortal(children, target) : null;
}
