export interface WalletScope {
  actor: string;
  organization: string;
  project: string;
  sessionHash: string;
  route: '/internal/qualification/chat';
  run: string;
  permitHash: string;
}

/** Narrow server-side port for a single captive qualification dispatch. */
export interface QualificationChatWallet {
  readonly margin: number;
  ready(scope: WalletScope): Promise<boolean>;
  arm(scope: WalletScope): Promise<boolean>;
  settle(scope: WalletScope): Promise<void>;
}
