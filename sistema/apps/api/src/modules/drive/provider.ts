// Google Drive of the office (owner, 02/12/2026): each task attachment is copied to
// `EFFICIO CONTABILIDADE/<CLIENTE>/<DEPARTAMENTO>/<ANO>/<MM - MÊS>` of the account the owner connected.
// OAuth with the narrowest scope (`drive.file`: only the files and folders the app itself creates), the
// refresh token encrypted in the database. Plain `fetch` (no SDK); tests use the in-memory provider.

export interface DriveTokens {
  refreshToken: string;
  email: string | null;
}

export interface DriveProvider {
  readonly name: 'google' | 'fake';
  /** Where the browser goes to authorize (Google's consent screen). */
  authUrl(state: string, redirectUri: string): string;
  /** Code of the callback → refresh token and the account's e-mail. */
  exchangeCode(code: string, redirectUri: string): Promise<DriveTokens>;
  /** A short-lived access token from the refresh token. */
  accessToken(refreshToken: string): Promise<string>;
  /** Folder `name` under `parentId` (null = the Drive's root): the existing one or a new one. */
  ensureFolder(accessToken: string, name: string, parentId: string | null): Promise<string>;
  /** False when the folder was deleted or is in the trash (itself or through a parent). */
  folderUsable(accessToken: string, folderId: string): Promise<boolean>;
  /** Uploads a file under `parentId`; returns its id. */
  upload(accessToken: string, file: { name: string; mimeType: string; bytes: Uint8Array; parentId: string }): Promise<string>;
  /** Best effort: revokes the grant on disconnect. */
  revoke(refreshToken: string): Promise<void>;
}

/** An error of the provider that means the grant is gone (revoked, expired): the owner must reconnect. */
export class DriveAuthError extends Error {}

const FOLDER = 'application/vnd.google-apps.folder';
export const DRIVE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'];

/** Escapes a value for a Drive query string (`name = '…'`). */
export function driveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** The e-mail claim of an ID token received straight from Google over TLS (no signature check needed). */
function emailOfIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try {
    const payload = JSON.parse(atob(idToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { email?: unknown };
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}

export class GoogleDriveProvider implements DriveProvider {
  readonly name = 'google' as const;
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly http: typeof fetch = (...args) => fetch(...args),
  ) {}

  authUrl(state: string, redirectUri: string): string {
    const q = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: DRIVE_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`;
  }

  private async token(body: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await this.http('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...body }).toString(),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      if (data.error === 'invalid_grant') throw new DriveAuthError('O acesso ao Google Drive expirou ou foi revogado. Conecte de novo.');
      throw new Error(`Google respondeu ${res.status}${typeof data.error === 'string' ? ` (${data.error})` : ''}`);
    }
    return data;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<DriveTokens> {
    const data = await this.token({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
    if (typeof data.refresh_token !== 'string') throw new Error('O Google não devolveu o acesso permanente. Tente conectar de novo.');
    return { refreshToken: data.refresh_token, email: emailOfIdToken(data.id_token) };
  }

  async accessToken(refreshToken: string): Promise<string> {
    const data = await this.token({ refresh_token: refreshToken, grant_type: 'refresh_token' });
    if (typeof data.access_token !== 'string') throw new Error('O Google não devolveu um token de acesso.');
    return data.access_token;
  }

  private async api(accessToken: string, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const res = await this.http(url, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${accessToken}` } });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401) throw new DriveAuthError('O acesso ao Google Drive expirou ou foi revogado. Conecte de novo.');
    if (!res.ok) throw new Error(`Google Drive respondeu ${res.status}`);
    return data;
  }

  async ensureFolder(accessToken: string, name: string, parentId: string | null): Promise<string> {
    const q = [`name = '${driveQueryValue(name)}'`, `mimeType = '${FOLDER}'`, 'trashed = false', `'${driveQueryValue(parentId ?? 'root')}' in parents`].join(' and ');
    const found = await this.api(accessToken, `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q, fields: 'files(id)', pageSize: '1', spaces: 'drive' })}`);
    const existing = (found.files as { id?: string }[] | undefined)?.[0]?.id;
    if (existing) return existing;
    const created = await this.api(accessToken, 'https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, ...(parentId ? { parents: [parentId] } : {}) }),
    });
    if (typeof created.id !== 'string') throw new Error('O Google Drive não devolveu a pasta criada.');
    return created.id;
  }

  async folderUsable(accessToken: string, folderId: string): Promise<boolean> {
    const res = await this.http(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}?fields=trashed`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401) throw new DriveAuthError('O acesso ao Google Drive expirou ou foi revogado. Conecte de novo.');
    if (res.status === 404) return false;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`Google Drive respondeu ${res.status}`);
    return data.trashed !== true;
  }

  async upload(accessToken: string, file: { name: string; mimeType: string; bytes: Uint8Array; parentId: string }): Promise<string> {
    const boundary = `efficio${crypto.randomUUID().replace(/-/g, '')}`;
    const head = new TextEncoder().encode(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: file.name, parents: [file.parentId] })}\r\n--${boundary}\r\ncontent-type: ${file.mimeType}\r\n\r\n`,
    );
    const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(head.length + file.bytes.length + tail.length);
    body.set(head, 0);
    body.set(file.bytes, head.length);
    body.set(tail, head.length + file.bytes.length);
    const created = await this.api(accessToken, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
    });
    if (typeof created.id !== 'string') throw new Error('O Google Drive não devolveu o arquivo enviado.');
    return created.id;
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.http(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({ token: refreshToken })}`, { method: 'POST' }).catch(() => undefined);
  }
}

/** In memory, for tests and development without Google: folders and files kept in maps. */
export class FakeDriveProvider implements DriveProvider {
  readonly name = 'fake' as const;
  readonly folders = new Map<string, { name: string; parentId: string | null }>();
  readonly files = new Map<string, { name: string; mimeType: string; bytes: Uint8Array; parentId: string }>();
  readonly revoked: string[] = [];
  /** Tests: makes the next uploads fail (network, quota). */
  failUploads = false;
  /** Tests: the grant is gone (revoked in the Google account). */
  grantRevoked = false;
  /** Tests: folders in the trash (deleted by the owner in the Drive). */
  readonly trashed = new Set<string>();
  /** Tests: milliseconds each request takes, so concurrent copies interleave as with Google. */
  latencyMs = 0;
  private seq = 0;
  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs));
  }
  trash(id: string): void {
    this.trashed.add(id);
  }
  /** In the trash itself or through a parent folder (as the Drive reports `trashed`). */
  isTrashed(id: string): boolean {
    let current: string | null | undefined = this.files.get(id)?.parentId ?? id;
    while (current) {
      if (this.trashed.has(current)) return true;
      current = this.folders.get(current)?.parentId;
    }
    return false;
  }

  authUrl(state: string, redirectUri: string): string {
    return `https://accounts.example/consent?${new URLSearchParams({ state, redirect_uri: redirectUri })}`;
  }
  async exchangeCode(code: string): Promise<DriveTokens> {
    if (code !== 'good-code') throw new Error('código inválido');
    return { refreshToken: 'fake-refresh-token', email: 'escritorio@efficio.com.br' };
  }
  async accessToken(refreshToken: string): Promise<string> {
    if (this.grantRevoked) throw new DriveAuthError('O acesso ao Google Drive expirou ou foi revogado. Conecte de novo.');
    return `access-${refreshToken}`;
  }
  async ensureFolder(_token: string, name: string, parentId: string | null): Promise<string> {
    await this.wait(); // search request
    for (const [id, f] of this.folders) if (f.name === name && f.parentId === parentId && !this.isTrashed(id)) return id;
    await this.wait(); // creation request
    if (parentId && !this.folders.has(parentId)) throw new Error('Google Drive respondeu 404'); // as Google does
    const id = `folder-${++this.seq}`;
    this.folders.set(id, { name, parentId });
    return id;
  }
  async folderUsable(_token: string, folderId: string): Promise<boolean> {
    await this.wait();
    return this.folders.has(folderId) && !this.isTrashed(folderId);
  }
  async upload(_token: string, file: { name: string; mimeType: string; bytes: Uint8Array; parentId: string }): Promise<string> {
    await this.wait();
    if (!this.folders.has(file.parentId)) throw new Error('Google Drive respondeu 404');
    if (this.failUploads) throw new Error('Google Drive respondeu 503');
    const id = `file-${++this.seq}`;
    this.files.set(id, file);
    return id;
  }
  async revoke(refreshToken: string): Promise<void> {
    this.revoked.push(refreshToken);
  }
  /** Path of a folder or file, from the root (tests). */
  pathOf(id: string): string {
    const parts: string[] = [];
    let current: string | null = this.files.get(id)?.parentId ?? id;
    if (this.files.has(id)) parts.unshift(this.files.get(id)!.name);
    while (current) {
      const f = this.folders.get(current);
      if (!f) break;
      parts.unshift(f.name);
      current = f.parentId;
    }
    return parts.join('/');
  }
}
