export type VaultErrorCode =
  | 'wrong_password'
  | 'invalid_recovery_key'
  | 'weak_password'
  | 'unsupported_version'
  | 'invalid_vault';

export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}
