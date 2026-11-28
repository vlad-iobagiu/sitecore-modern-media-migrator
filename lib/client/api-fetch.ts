// Browser-only. fetch() for the app's own /api routes. In marketplace mode the auth provider registers a function
// that adds the Sitecore user's access token and the environment's Context ID to every call; in standalone mode
// nothing is registered and this is plain fetch().

export type AuthHeadersProvider = () => Promise<Record<string, string>>;

let provider: AuthHeadersProvider | null = null;

export function setAuthHeadersProvider(p: AuthHeadersProvider | null) {
  provider = p;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!provider) return fetch(input, init);
  let extra: Record<string, string>;
  try {
    extra = await provider();
  } catch (e) {
    // "Token request failed" makes the page stop a run (and leave the rest queued) instead of failing every item.
    throw new Error(`Sitecore token request failed: ${(e as Error).message}. Reload the app to sign in again.`);
  }
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return fetch(input, { ...init, headers });
}
