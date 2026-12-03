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
    const client = await createClient(ana, { tradeName: `Cliente ${EVIL}` });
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
