// Auditoria do navegador (security-react-web, 03/12/2026): HTML gerado no servidor que um cliente de
// e-mail renderiza — o e-mail diário de pendências (digestHtml) — com nomes digitados por usuários
// (tarefa, cliente, membro, escritório). O e-mail de entrega e a página pública já são cobertos por
// security-audit-web-email.test.ts e pelo teste do web (não repetidos aqui).
//
// Também a rota nova Configurações › E-mails: o import dos esquemas veio de 'zod' em vez de
// '@effinance/shared' (HEAD 90b1ce9): os dois testes E1 falhavam; passam com a correção na cópia de trabalho.
//
//   PGPASSWORD=postgres TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/efficio_sec_web \
//     npx vitest run test/security-audit-html.test.ts

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as zod from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import { buildDigest, runDailyDigest } from '../src/jobs/daily-digest';
import { MemoryMailer } from '../src/lib/mailer';
import { createTestApp, registerUser, resetDb } from './helpers';
import { createClient, office } from './task-helpers';

const SHORT = `<img src=x onerror=alert(1)>`;
const EVIL = `"><img src=x onerror=alert(1)><script>alert(2)</script><a href='javascript:alert(3)'>x</a>&amp;`;
/** The tag skeleton of an HTML document: every `<tag` and `</tag` in order (attributes included). */
const skeleton = (html: string) => html.match(/<\/?[a-zA-Z][^>]*>/g)!.map((t) => t.replace(/>[^<]*$/, '>'));
/** Tags only, without attribute values (the text inside attributes changes with the input). */
const tagNames = (html: string) => (html.match(/<\/?[a-zA-Z][a-zA-Z0-9]*/g) ?? []).join(' ');

const silentLog = () => ({ info: () => {}, warn: () => {}, error: () => {} });
const TUESDAY_8AM = new Date('2026-10-20T11:00:00Z');

describe('e-mail diário (buildDigest): nomes digitados por usuários nunca viram HTML', () => {
  const base = { today: '2026-10-20', appUrl: 'https://efficio.com.br' } as const;
  const items = (title: string, client: string) => [
    // three of the same client: one grouped line (title = client, sub = the titles)
    { title: `${title} 1`, client, dueDate: '2026-10-15', targetDate: null, priority: 'urgent' as const },
    { title: `${title} 2`, client, dueDate: '2026-10-16', targetDate: null, priority: 'normal' as const },
    { title: `${title} 3`, client, dueDate: '2026-10-17', targetDate: null, priority: 'normal' as const },
    // alone (title + sub = client), today, and in the next 7 days without a client
    { title, client: `${client} B`, dueDate: '2026-10-20', targetDate: null, priority: 'normal' as const },
    { title, client: null, dueDate: '2026-10-23', targetDate: null, priority: 'normal' as const },
  ];

  it('OK: a estrutura de tags com nomes hostis é idêntica à de nomes comuns (nada injetado)', () => {
    const benign = buildDigest({ ...base, name: 'Bruno Carvalho', workspaceName: 'Efficio Contabilidade', items: items('Folha', 'Padaria') })!;
    const evil = buildDigest({ ...base, name: `${EVIL} Carvalho`, workspaceName: `${EVIL} Contabilidade`, items: items(EVIL, EVIL) })!;
    expect(tagNames(evil.html)).toBe(tagNames(benign.html));
    expect(skeleton(evil.html).length).toBe(skeleton(benign.html).length);
    expect(evil.html).not.toMatch(/<script|<img|<a href=['"]?javascript:/i);
    expect(evil.html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;');
    expect(evil.html).toContain('&amp;amp;'); // escaped once, not decoded
    // the only links are the fixed address of the app
    const hrefs = [...evil.html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(new Set(hrefs)).toEqual(new Set(['https://efficio.com.br/tarefas?escopo=minhas']));
    // subject is one line and carries no user text
    expect(evil.subject).not.toMatch(/[\r\n]/);
    expect(evil.subject).not.toContain('<');
  });

  it('OK: atributos style só recebem constantes (nenhum dado do usuário em CSS)', () => {
    const evil = buildDigest({ ...base, name: 'x;color:red', workspaceName: 'y;background:url(https://t.example/p)', items: items('z;}</style>', 'w') })!;
    const styles = [...evil.html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]!);
    expect(styles.some((s) => /url\(|t\.example|color:red/.test(s))).toBe(false);
  });
});

describe('e-mail diário de ponta a ponta: dados do banco (cliente, tarefa, membro, escritório)', () => {
  let app: App;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(app);
  });

  it('OK: o HTML que sai pelo mailer escapa nomes gravados por qualquer membro', async () => {
    const { ana, bruno, pessoal } = await office(app);
    expect((await ana.put('/workspaces/current', { name: `${SHORT} Contábil` })).status).toBe(200);
    // 08/12/2026: o e-mail usa a razão social (1b6540a); o valor hostil vai nos dois nomes.
    const client = await createClient(ana, { name: `Cliente ${EVIL}`, tradeName: `Cliente ${EVIL}` });
    for (const due of ['2026-10-15', '2026-10-16', '2026-10-17']) {
      expect((await ana.post('/tasks', { title: `T ${EVIL} ${due}`, assigneeId: bruno.userId, departmentId: pessoal, clientId: client, dueDate: due })).status).toBe(201);
    }
    expect((await ana.post('/tasks', { title: `Só ${EVIL}`, assigneeId: bruno.userId, departmentId: pessoal, dueDate: '2026-10-20' })).status).toBe(201);

    const mailer = new MemoryMailer();
    await runDailyDigest({ db: app.db, mailer, appUrl: 'https://efficio.com.br', log: silentLog(), now: () => TUESDAY_8AM });
    const mail = mailer.outbox.find((m) => m.to === bruno.email);
    expect(mail?.html).toBeTruthy();
    expect(mail!.html).not.toMatch(/<script|<img|<a href=['"]?javascript:/i);
    expect(mail!.html).toContain('Cliente &quot;&gt;&lt;img');
    expect(mail!.html).toContain('Só &quot;&gt;&lt;img');
    expect(mail!.html).toContain('&lt;img src=x onerror=alert(1)&gt; Contábil');
  });

  it('E1 (Alta; falhava em HEAD 90b1ce9, CWE-20 / disponibilidade): GET /workspaces/current/email-log sem validação — `page=abc` deve dar 400', async () => {
    const owner = await registerUser(app, 'Dona');
    const res = await owner.get('/workspaces/current/email-log?page=abc&status=qualquer');
    expect(res.status).toBe(400);
  });

  it('E1 (falhava em HEAD 90b1ce9): os esquemas da rota de e-mails são importados de "zod", que não os exporta (a API de produção não sobe)', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/modules/workspaces/routes.ts', import.meta.url)), 'utf8');
    const fromZod = /import\s*\{([^}]*)\}\s*from\s*'zod'/.exec(src);
    const names = (fromZod?.[1] ?? '').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]!).filter(Boolean);
    const missing = names.filter((n) => !(n in zod));
    expect(missing).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// auditoria 08/12/2026 — e-mail de convite em HTML (inviteEmailHtml) e o caminho "Esqueci minha senha"
// a partir da página do convite (pessoa removida e convidada de novo).
// ---------------------------------------------------------------------------------------------
import { inviteEmailHtml, inviteEmailText } from '../src/modules/workspaces/invite-email';
import { TEST_PASSWORD } from './helpers';

describe('auditoria 08/12/2026 — e-mail de convite (HTML) e redefinição de senha a partir do convite', () => {
  const base = { officeName: 'Efficio Contabilidade', name: 'Bruno', invitedBy: 'Ana Dona', roleLabel: 'Sócio', url: 'https://efficio.com.br/convite/abc', validDays: 7 };

  it('OK: nome do escritório, do convidado, de quem convida e o papel nunca viram HTML; a estrutura não muda', () => {
    const benign = inviteEmailHtml(base);
    const evil = inviteEmailHtml({ ...base, officeName: `${EVIL} Contábil`, name: EVIL, invitedBy: EVIL, roleLabel: EVIL });
    expect(tagNames(evil)).toBe(tagNames(benign));
    expect(evil).not.toMatch(/<script|<img|<a href=['"]?javascript:/i);
    expect(evil).toContain('&lt;script&gt;alert(2)&lt;/script&gt;');
    expect(evil).toContain('&amp;amp;');
    // <title> e wordmark (primeira palavra do escritório) também escapados
    expect(evil).toMatch(/<title>Convite para a equipe &quot;&gt;&lt;img/);
    const hrefs = [...evil.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(new Set(hrefs)).toEqual(new Set([base.url]));
    // Nenhum dado digitado em CSS.
    const styles = [...inviteEmailHtml({ ...base, officeName: 'x;background:url(https://t.example/p)' }).matchAll(/style="([^"]*)"/g)].map((m) => m[1]!);
    expect(styles.some((s) => /url\(|t\.example/.test(s))).toBe(false);
  });

  it('OK: a URL entra escapada em href e no texto (aspas não fecham o atributo)', () => {
    const html = inviteEmailHtml({ ...base, url: `https://efficio.com.br/convite/x" onclick="alert(1)` });
    expect(html).not.toContain('" onclick="');
    expect(html).toContain('x&quot; onclick=&quot;alert(1)');
    expect(inviteEmailText(base)).toContain(base.url);
  });

  describe('de ponta a ponta', () => {
    let app: App;
    let mailer: MemoryMailer;
    beforeAll(async () => {
      mailer = new MemoryMailer();
      app = await createTestApp({ mailer });
    });
    afterAll(async () => {
      await app.close();
    });
    beforeEach(async () => {
      await resetDb(app);
      mailer.outbox.length = 0;
    });
    const tokenOf = (url: string) => url.split('/convite/')[1]!;

    it('OK: o convite que sai pelo mailer escapa o nome do escritório, de quem convida e do convidado; assunto em uma linha', async () => {
      const ana = await registerUser(app, `Ana ${SHORT}`);
      expect((await ana.put('/workspaces/current', { name: `${SHORT} Contábil` })).status).toBe(200);
      const res = await ana.post('/workspaces/current/invites', { email: 'carla@exemplo.com.br', role: 'editor', name: `Carla ${SHORT}` });
      expect(res.status).toBe(201);
      const mail = mailer.outbox.find((m) => m.to === 'carla@exemplo.com.br')!;
      expect(mail.html).not.toMatch(/<img|<script/i);
      expect(mail.html).toContain('Olá, Carla &lt;img src=x onerror=alert(1)&gt;');
      expect(mail.html).toContain('Ana &lt;img');
      expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt; Contábil');
      expect(mail.subject).not.toMatch(/[\r\n]/);
    });

    it('PROVA do achado web (Média, UX): removida e convidada de novo, a pessoa usa "Esqueci minha senha"; a nova senha funciona, mas o login sem inviteToken (o que a tela faz depois da redefinição) dá 401 como senha errada', async () => {
      const ana = await registerUser(app, 'Ana Dona');
      const email = 'bruno.reset@exemplo.com.br';
      const first = await ana.post('/workspaces/current/invites', { email, role: 'editor', name: 'Bruno' });
      const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { name: 'Bruno', email, password: TEST_PASSWORD, acceptTerms: true, inviteToken: tokenOf(first.body.inviteUrl) } });
      expect(reg.statusCode, reg.body).toBe(201);
      expect((await ana.del(`/workspaces/current/members/${reg.json().user.id}`)).status).toBe(204);
      const again = await ana.post('/workspaces/current/invites', { email, role: 'editor', name: 'Bruno' });
      const inviteToken = tokenOf(again.body.inviteUrl);

      mailer.outbox.length = 0;
      expect((await app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email } })).statusCode).toBe(204);
      for (let i = 0; i < 50 && !mailer.outbox.some((m) => m.to === email); i++) await new Promise((r) => setTimeout(r, 20));
      const link = mailer.outbox.find((m) => m.to === email)!.text.match(/#token=([^\s]+)/)![1]!;
      const NEW = 'outra-senha-forte-456';
      expect((await app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token: link, password: NEW } })).statusCode).toBe(204);

      // A tela de redefinição manda para /login sem `from`: o login vai sem inviteToken → recusado (A6).
      const plain = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: NEW } });
      expect(plain.statusCode).toBe(401);
      // Só voltando ao link do convite (inviteToken no corpo) a pessoa entra.
      const viaInvite = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: NEW, inviteToken } });
      expect(viaInvite.statusCode, viaInvite.body).toBe(200);
    });
  });
});
