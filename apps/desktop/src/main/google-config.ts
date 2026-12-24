import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  loadGoogleClientConfig,
  type GoogleClientConfig,
} from '../../../../packages/engine/src/storage/google-oauth';

export interface GoogleClientSources {
  /** Explicit JSON file path supplied through ELS_GOOGLE_CLIENT_JSON. */
  envPath?: string;
  /** Optional direct client ID supplied through ELS_GOOGLE_CLIENT_ID. */
  envClientId?: string;
  userDataDir: string;
  /** Directory holding the built main bundle (contains the embedded client in release builds). */
  bundledDir: string;
  /** Packaged resources directory, for an admin/enterprise override next to the app. */
  resourcesDir?: string;
  cwd?: string;
  execDir?: string;
}

/**
 * Explicit overrides come first, then the client embedded by the build script,
 * then legacy locations kept for existing installs.
 */
export function googleClientJsonCandidates(sources: GoogleClientSources): string[] {
  const raw = [
    sources.envPath,
    path.join(sources.userDataDir, 'google-client.json'),
    path.join(sources.bundledDir, 'google-client.json'),
    sources.resourcesDir ? path.join(sources.resourcesDir, 'google-client.json') : undefined,
    sources.cwd ? path.join(sources.cwd, 'google-client.json') : undefined,
    sources.execDir ? path.join(sources.execDir, 'google-client.json') : undefined,
  ].filter((value): value is string => Boolean(value));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of raw) {
    const resolved = path.resolve(candidate);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(resolved);
  }
  return unique;
}

export async function resolveGoogleClientConfig(
  sources: GoogleClientSources,
): Promise<GoogleClientConfig | null> {
  for (const candidate of googleClientJsonCandidates(sources)) {
    if (!existsSync(candidate)) continue;
    try {
      return await loadGoogleClientConfig(candidate);
    } catch {
      // A broken override must not stop the bundled client from working.
    }
  }
  const envClientId = sources.envClientId?.trim();
  return envClientId ? { clientId: envClientId } : null;
}

/** Attach the bundled client ID when main creates a new vault. */
export function attachGoogleClientId(
  method: string,
  params: Record<string, unknown>,
  clientId: string | undefined,
): Record<string, unknown> {
  if (method !== 'setupNewVault' || !clientId || params.clientId) return params;
  return { ...params, clientId };
}
