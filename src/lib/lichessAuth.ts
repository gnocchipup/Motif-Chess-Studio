const host = 'https://lichess.org';
const client_id = 'motif-chess-studio';
const pending = 'motif.lichess.pkce';
const session = 'motif.lichess.session';
const puzzleScopes = ['puzzle:read', 'puzzle:write'];
export type Connection = { id: string; token: string; scopes?: string[] };
export function hasPuzzleAccess(auth: Connection) {
  return puzzleScopes.every(scope => auth.scopes?.includes(scope));
}
const redirect = () => location.origin + location.pathname;

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function connect() {
  if (!crypto.subtle || location.protocol === 'file:') throw new Error('Open Motif on HTTPS or localhost to connect.');
  const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
  const state = random();
  const verifier = random();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const scope = puzzleScopes.join(' ');
  sessionStorage.setItem(pending, JSON.stringify({ state, verifier, scope }));
  location.assign(host + '/oauth?' + new URLSearchParams({
    response_type: 'code', client_id, redirect_uri: redirect(), state, scope,
    code_challenge_method: 'S256', code_challenge: encode(new Uint8Array(digest)),
  }));
}

export async function request(path: string, init: RequestInit) {
  const res = await fetch(host + path, init);
  if (res.status === 429) throw new Error('Lichess rate limit reached. Wait at least one minute and try again.');
  if (res.status === 401) {
    forget();
    throw new Error('Session expired. Reconnect to Lichess.');
  }
  if (!res.ok) throw new Error('Lichess request failed (HTTP ' + res.status + '). Try connecting again.');
  return res;
}

const params = new URLSearchParams(location.search);
export const returning = params.has('state') && (params.has('code') || params.has('error'));
async function restore(): Promise<Connection | null> {
  if (!returning) return JSON.parse(sessionStorage.getItem(session) || 'null');
  history.replaceState(null, '', location.pathname);
  const saved = JSON.parse(sessionStorage.getItem(pending) || 'null');
  sessionStorage.removeItem(pending);
  if (!saved || saved.state !== params.get('state')) throw new Error('Could not verify sign-in. Please reconnect.');
  const code = params.get('code');
  if (!code || params.has('error')) throw new Error('Lichess sign-in cancelled.');
  const result = await request('/api/token', { method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', client_id, code, code_verifier: saved.verifier, redirect_uri: redirect(),
  }) });
  const { access_token: token, scope = saved.scope ?? '' } = await result.json();
  if (!token) throw new Error('No Lichess token received.');
  const account = await request('/api/account', { headers: { Authorization: 'Bearer ' + token } });
  const { id } = await account.json();
  if (!id) throw new Error('No Lichess account found.');
  const auth = { id, token, scopes: scope.split(' ') };
  sessionStorage.setItem(session, JSON.stringify(auth));
  return auth;
}

// Exchange a single-use code only once, even under StrictMode.
export let connection = restore().catch((error: Error) => error);
export function forget() {
  connection = Promise.resolve(null);
  sessionStorage.removeItem(session);
}
