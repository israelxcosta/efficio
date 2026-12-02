// Auditoria 02/12/2026 (security-react-web): o HTML do e-mail de entrega (modules/deliveries/email.ts) e o
// token do link público nos logs da API. Testes unitários puros (sem banco); "FALHA" prova um problema e fica
// vermelho até a correção.

import { describe, expect, it } from 'vitest';
import { DEFAULT_DELIVERY_TEMPLATES, fillDeliveryTemplate } from '@effinance/shared';
import { deliveryEmailHtml, deliveryEmailText, type DeliveryEmailInput } from '../src/modules/deliveries/email';
import { deliveryMessages } from '../src/modules/deliveries/service';
import { sanitizeUrl } from '../src/lib/log';

const PAGE = 'https://efficio.com.br/d/Q2xpZW50ZV9kb2N1bWVudG9zX2RlXzMwX2RpYXNfeHl6';
const ID = '44444444-4444-4444-8444-444444444444';
const EVIL = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "' onmouseover='alert(1)",
  '<a href="javascript:alert(1)">clique</a>',
  '</div></td></tr></table><form action="https://evil.example"><input name=senha>',
  '<style>*{display:none}</style>',
  '<!-- x --><base href="https://evil.example/">',
  '&lt;script&gt;',
].join(' \n ');

function input(over: Partial<DeliveryEmailInput> = {}): DeliveryEmailInput {
  return {
    officeName: EVIL,
    title: EVIL,
    clientName: EVIL,
    competence: EVIL,
    message: EVIL,
    signature: EVIL,
    pageUrl: PAGE,
    expires: EVIL,
    files: [
      { id: ID, name: `${EVIL}.pdf`, sizeBytes: 2048 },
      { id: '55555555-5555-4555-8555-555555555555', name: 'javascript:alert(1).pdf', sizeBytes: 10 },
    ],
    ...over,
  };
}

/** The tags the template writes; anything else came from data. */
const TEMPLATE_TAGS = new Set(['!doctype', 'html', 'head', 'meta', 'title', 'body', 'div', 'table', 'tr', 'td', 'a', 'sup', 'br']);

describe('auditoria 02/12/2026 — HTML do e-mail de entrega', () => {
  const html = deliveryEmailHtml(input());

  it('OK: nenhum campo (escritório, tarefa, cliente, competência, mensagem, assinatura, validade, arquivo) injeta tag', () => {
    const tags = [...html.matchAll(/<\/?([a-z!][a-z0-9]*)/gi)].map((m) => m[1]!.toLowerCase());
    expect(tags.filter((t) => !TEMPLATE_TAGS.has(t))).toEqual([]);
    // Exactly the template's structure: 2 file buttons + the fallback link.
    expect(html.match(/<a\b/g)).toHaveLength(3);
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(html).not.toMatch(/<(script|img|form|input|style|base)\b/i);
    // Real tags only (data has `<` escaped): no event handler attribute in any of them.
    expect((html.match(/<[^>]*>/g) ?? []).filter((tag) => /\son[a-z]+\s*=/i.test(tag))).toEqual([]);
  });

  it('OK: todo href é o link do escritório (com ?baixar=<id>); nenhum dado vira URL ou atributo', () => {
    const hrefs = [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
    expect(hrefs).toEqual([`${PAGE}?baixar=${ID}`, `${PAGE}?baixar=55555555-5555-4555-8555-555555555555`, PAGE]);
    // Attribute values only carry fixed styles, the escaped link and template constants.
    for (const m of html.matchAll(/\s([a-z-]+)="([^"]*)"/gi)) {
      expect(m[2], m[1]).not.toMatch(/alert|evil\.example|javascript:/i);
    }
  });

  it('OK: quebra de linha da mensagem vira <br> depois do escape (não abre brecha)', () => {
    const one = deliveryEmailHtml(input({ message: 'a\n<b>x</b>\r\nc' }));
    expect(one).toContain('a<br>&lt;b&gt;x&lt;/b&gt;<br>c');
  });

  it('OK: o texto alternativo é texto puro (vai em text/plain)', () => {
    expect(deliveryEmailText(input())).toContain('<script>');
  });

  it('OK: assunto numa linha só (CR/LF/U+2028 de cliente, tarefa ou arquivo não injetam cabeçalho)', () => {
    const m = deliveryMessages(DEFAULT_DELIVERY_TEMPLATES, { '{tarefa}': 'Folha\r\nBcc: spy@evil.example', '{competencia}': 'nov\u2028X-Header: 1' });
    expect(m.subject).not.toMatch(/[\r\n\u2028\u2029]/);
  });

  it('OK: o preenchimento das chaves é de uma passada (um nome "{link}" não puxa o link/token)', () => {
    expect(fillDeliveryTemplate('{cliente}', { '{cliente}': '{link} {validade}', '{link}': PAGE })).toBe('{link} {validade}');
  });
});

describe('auditoria 02/12/2026 — token do link de entrega nos logs da API', () => {
  it('CORRIGIDO W3b (Média, CWE-532): sanitizeUrl não mascara /api/public/deliveries/<token> (lib/log.ts:41-49)', () => {
    // Mesmo problema do log de acesso do Caddy: o caminho da requisição vai para o log da API com o token
    // de 30 dias, que abre e baixa os documentos do cliente sem login.
    const token = 'Q2xpZW50ZV9kb2N1bWVudG9zX2RlXzMwX2RpYXNfeHl6';
    expect(sanitizeUrl(`/api/public/deliveries/${token}`)).not.toContain(token);
    expect(sanitizeUrl(`/api/public/deliveries/${token}/files/${ID}`)).not.toContain(token);
  });
});
