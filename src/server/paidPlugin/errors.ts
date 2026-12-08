export type PluginInstallErrorCode =
  | 'zip' | 'limit' | 'signature' | 'manifest' | 'path' | 'compatibility' | 'version'
  | 'hash' | 'changed' | 'exists' | 'busy' | 'candidate';

export class PluginInstallError extends Error {
  constructor(readonly code: PluginInstallErrorCode, message: string) {
    super(message);
    this.name = 'PluginInstallError';
  }
}
