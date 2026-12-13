# Boletos Bradesco em lote (CNAB 400) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gerar o arquivo de remessa CNAB 400 do Bradesco com um boleto por cliente e vencimento (soma de tudo o que está a receber em aberto, com a descrição de cada valor), para o dono importar no Net Empresa e baixar os PDFs lá; importar o retorno para dar baixa automática.

**Architecture:** Módulo `boletos` na API (Fastify + Drizzle, RLS por escritório), com um núcleo puro `cnab400-bradesco.ts` (montar e ler os registros de 400 posições, sem imports do Node: o demo roda no navegador). Os boletos guardam os lançamentos que somaram (`boleto_items`); o retorno usa `setPaid` dos lançamentos para a baixa. Tela nova Financeiro › Boletos e aba Configurações › Cobrança.

**Tech Stack:** TypeScript, Fastify 5, Drizzle, PostgreSQL 16 (RLS), Zod (`packages/shared`), React 19 + TanStack Query, Vitest.

**Spec:** `sistema/docs/produto/boletos-bradesco-2026-12-13.md` (layout, posições e decisões do dono).

## Global Constraints

- Dinheiro em centavos inteiros; datas `YYYY-MM-DD` no banco e `DDMMAA` no arquivo.
- Registros com exatamente 400 caracteres em ASCII, `\r\n` no fim de cada registro (inclusive o trailer) e o caractere `\x1A` no fim do arquivo; só maiúsculo sem acento; numérico à direita com zeros, alfanumérico à esquerda com brancos, cortado no tamanho.
- Mensagens do tipo 2: linha com menos de 41 posições preenchidas é completada com `.` até a posição 41 (manual, Nota 1).
- Banco `237`, carteira padrão `09`, espécie `12` (duplicata de serviço), aceite `N`.
- Multa padrão `200` bps (2%), juros padrão `100` bps ao mês (1%); juros por dia = `round(valor × jurosBps / 10000 / 30)`.
- Desconto só quando há honorário com `feeDiscountBps` no boleto: `round(valorDoHonorário × bps / 10000)` somado por item, data limite = vencimento.
- Nosso número: 11 dígitos, sequencial por escritório, nunca reutilizado; DV módulo 11 base 7 sobre `carteira(2) + nossoNumero(11)`; resto 0 → `0`, resto 1 → `P`, senão `11 − resto`.
- Nome do arquivo `CBDDMM` + sequência do dia (2 dígitos) + `.REM` (`.TST` no arquivo de teste); nº sequencial da remessa (header 111–117) nunca se repete.
- Fonte das posições: manual Bradesco de março/2023, conferido; DVs do manual: carteira `19` + `2` → `8`, `1` → `P`, `6` → `0`.
- Cliente = razão social (`contacts.name`). UI em pt-BR, código em inglês. Telas sem textos explicativos (CLAUDE.md).
- Toda tabela nova: `workspace_id`, RLS ENABLE + FORCE, política `tenant_isolation`, `GRANT` a `effinance_app`; entra em `test/db-roles.ts` (TENANT_TABLES) e na exportação LGPD.
- Rotas: `financeOnly(app)`; salvar a configuração exige a permissão `office`.
- Módulos da API sem imports exclusivos do Node (o demo os roda no navegador).

## Review Focus

- Cliente com dados de cadastro faltando (sem CPF/CNPJ, sem CEP, sem endereço) → a prévia mostra o boleto bloqueado com o motivo e a remessa não o inclui (Task 3).
- Nome, endereço ou descrição com acento, `ç`, `&` ou maior que o campo → sai sem acento, maiúsculo e cortado, e a linha continua com 400 posições (Task 1).
- Retorno importado duas vezes, ou de outro escritório/conta → nada é baixado duas vezes; arquivo repetido → 409; código da empresa diferente → 422 (Task 5).
- Valor pago no retorno menor que o total menos o desconto → o boleto fica "Pago com diferença" e os lançamentos não são baixados sozinhos (Task 5).
- Lançamento de um boleto ativo editado (valor, data, cliente) ou excluído → 422 com o número do boleto; depois da baixa do boleto, volta a editar (Task 4).

---

### Task 1: Núcleo CNAB 400 Bradesco (montar e ler)

**Files:**
- Create: `apps/api/src/modules/boletos/cnab400-bradesco.ts`
- Test: `apps/api/test/cnab400-bradesco.test.ts` (unitário, sem banco)

**Interfaces:**
- Produces:
  - `bradescoNossoNumeroDv(carteira: string, nossoNumero: number): string`
  - `cnabText(value: string, size: number): string` (sem acento, maiúsculo, à esquerda, brancos)
  - `cnabNumber(value: number | string, size: number): string` (à direita, zeros)
  - `boletoMessages(items: { description: string; amount: number }[]): { lines: [string, string, string, string]; summary: string }` (4 linhas de até 80; itens "DESCRIÇÃO R$ 1.234,56" separados por " · "; se não couber, a última linha termina com "+N ITENS"; `summary` ≤ 60 para a 2ª mensagem do tipo 1, ex.: "HONORARIO, EMPREGADOS E 1 SERVICO")
  - `buildRemessa(input: RemessaInput): string` com
    `RemessaInput = { company: { code: string; name: string }; account: { agency: string; account: string; accountDv: string; carteira: string }; issuer: 'company' | 'bank'; sequence: number; date: ISODate; fineBps: number; interestMonthlyBps: number; boletos: RemessaBoleto[] }` e
    `RemessaBoleto = { occurrence: '01' | '02'; nossoNumero: number; documentNumber: string; dueDate: ISODate; issueDate: ISODate; amount: number; discount: number; payer: { document: string; name: string; address: string; zipCode: string }; firstMessage: string /* ≤ 12, ex.: "REF 11/2026" */; summary: string; messages: [string, string, string, string] }` e `RemessaInput.test?: boolean`
  - `remessaFileName(date: ISODate, daySequence: number, test?: boolean): string`
  - `parseRetorno(text: string): Retorno` com `Retorno = { companyCode: string; date: ISODate; items: RetornoItem[] }` e `RetornoItem = { nossoNumero: number; occurrence: string; occurrenceDate: ISODate; creditDate: ISODate | null; amount: number; paid: number; discount: number /* 241–253 */; interest: number /* juros de mora 267–279 */; fee: number /* tarifa 176–188 */; reasons: string[] /* 319–328 em pares, sem "00" */ }` (aceita `\r\n` ou `\n`, ignora `\x1A` e linhas vazias; registros tipo 3 e 4 ignorados)

- [ ] **Step 1: Write the failing tests**

```ts
it('DV do nosso número: exemplo do manual e os casos 0 e P', () => {
  expect(bradescoNossoNumeroDv('19', 2)).toBe('8');
  expect(bradescoNossoNumeroDv('19', 1)).toBe('P');
  expect(bradescoNossoNumeroDv('19', 6)).toBe('0');
});
it('remessa: header, detalhe tipo 1, mensagens tipo 2 e trailer com 400 posições e CRLF', () => {
  const file = buildRemessa(sample); // 1 boleto R$ 1.350,00, desconto R$ 60,00, multa 200, juros 100
  expect(file.endsWith('\r\n\x1A')).toBe(true);
  const lines = file.slice(0, -1).split('\r\n'); expect(lines.at(-1)).toBe('');
  expect(lines.slice(0, -1).every((l) => l.length === 400)).toBe(true);
  expect(lines[0].slice(0, 26)).toBe('01REMESSA01COBRANCA       ');
  expect(lines[0].slice(76, 94)).toBe('237BRADESCO       ');
  expect(lines[0].slice(108, 117)).toBe('MX0000007');
  const d = lines[1];
  expect(d.slice(21, 24)).toBe('009'); expect(d.slice(65, 70)).toBe('20200');
  expect(d.slice(70, 82)).toBe('00000000123' + bradescoNossoNumeroDv('09', 123));
  expect(d[92]).toBe('2'); expect(d.slice(108, 110)).toBe('01');
  expect(d.slice(126, 139)).toBe('0000000135000'); expect(d.slice(147, 150)).toBe('12N');
  expect(d.slice(160, 173)).toBe('0000000000045'); // 135000 × 1% / 30 = 45
  expect(d.slice(179, 192)).toBe('0000000006000');
  expect(d.slice(218, 220)).toBe('02');
  expect(d.slice(234, 274)).toBe(cnabText('Padaria Pão Dourado Ltda', 40)); // 'PADARIA PAO DOURADO LTDA…'
  expect(d.slice(326, 334)).toBe('01310100'); // CEP 327–331 + sufixo 332–334
  expect(d.slice(334, 394).trim()).toBe(sample.boletos[0].summary); // 2ª mensagem (60)
  expect(lines[2][0]).toBe('2'); expect(lines[2].slice(1, 81)).toBe(sample.boletos[0].messages[0].padEnd(80));
  expect(lines[2].slice(366, 394)).toBe(d.slice(21, 37).slice(1) + d.slice(70, 82)); // carteira, agência, conta, dígito, nosso número + DV
  expect(lines[3][0]).toBe('9'); expect(lines.map((l) => l.slice(394, 400)).slice(0, 4)).toEqual(['000001', '000002', '000003', '000004']);
});
it('pedido de baixa: ocorrência 02 e sem mensagens', ...);
it('sem desconto: data limite e valor do desconto zerados', ...);
it('textos com acento, & e longos saem em ASCII maiúsculo cortado no campo', ...);
it('mensagens: 4 linhas de até 80, cada uma com ao menos 41 posições (completa com "."); excesso vira "+N ITENS"', ...);
it('arquivo de teste: nome .TST e no máximo 10 boletos (11 → erro)', ...);
it('retorno: lê confirmação 02 com tarifa, rejeição 03 com motivos e liquidação 06 com juros de mora, desconto e data do crédito', ...);
it('nome do arquivo: CB1312 + 01 + .REM', () => expect(remessaFileName('2026-12-13', 1)).toBe('CB131201.REM'));
```

Fixture do retorno: montar as linhas no próprio teste com as posições do spec (header `02RETORNO01COBRANCA`, código da empresa 027–046; detalhe 071–082 nosso número + DV, 109–110 ocorrência, 111–116 data, 153–165 valor, 176–188 tarifa, 241–253 desconto, 254–266 pago, 267–279 juros de mora, 296–301 crédito, 319–328 motivos).

- [ ] **Step 2: Run to verify it fails**
Run (em `apps/api`): `npx vitest run test/cnab400-bradesco.test.ts`
Expected: FAIL (módulo inexistente).

- [ ] **Step 3: Implement the module** com as posições exatas do spec (tabelas Header, Detalhe, Mensagens, Trailer, Retorno). Sem acento via `normalize('NFD').replace(/[̀-ͯ]/g, '')` e depois `[^A-Z0-9 .,/&()-]` → espaço. Detalhe 038–062 = `EF` + nosso número. 335–394 em branco. Uma linha tipo 2 só quando houver mensagem.

- [ ] **Step 4: Run to verify it passes** — mesmo comando, PASS.

- [ ] **Step 5: Commit** `git commit -m "Boletos: núcleo CNAB 400 Bradesco (remessa, mensagens, retorno)"`

---

### Task 2: Banco, contrato e configuração de cobrança

**Files:**
- Create: `apps/api/drizzle/0044_boletos.sql` (gerado com `npx drizzle-kit generate --name boletos` e completado à mão com RLS, políticas e grants no padrão da 0042)
- Modify: `apps/api/src/db/schema.ts` (tabelas abaixo), `packages/shared/src/schemas.ts`, `packages/shared/src/types.ts`, `packages/shared/src/constants.ts`
- Create: `apps/api/src/modules/boletos/settings.ts`, `apps/api/src/modules/boletos/routes.ts` (registrado em `src/routes.ts` como `/boletos`)
- Modify: `apps/api/test/db-roles.ts` (TENANT_TABLES), `apps/api/test/finance-access.test.ts` (FINANCE_MODULES += `'boletos'`), `apps/api/src/modules/workspaces/export.ts`
- Test: `apps/api/test/boletos.test.ts` (novo, cresce nas próximas tasks)

**Tabelas:**
- `billing_settings` (1 por escritório, `unique(workspace_id)`): `agency text(4)`, `agency_dv text(1)`, `account text(7)`, `account_dv text(1)`, `carteira text default '09'`, `company_code text(20)`, `issuer text check in ('company','bank') default 'company'`, `account_id uuid` (FK composta para `accounts`), `next_nosso_numero bigint default 1`, `next_remessa_seq int default 1`, `fine_bps int default 200 check 0..2000`, `interest_monthly_bps int default 100 check 0..1000`, `updated_at`.
- `boletos`: `id`, `workspace_id`, `client_id` (FK composta `contacts`), `nosso_numero bigint` (`unique(workspace_id, nosso_numero)`), `due_date date`, `amount bigint check > 0`, `discount bigint default 0`, `status text check in ('sent','registered','rejected','paid','paid_divergent','cancel_requested','canceled')`, `remessa_id uuid`, `reasons text[]`, `paid_at date`, `paid_amount bigint`, `created_at`.
- `boleto_items`: `boleto_id` (FK cascade), `transaction_id` (FK composta `transactions`, on delete restrict), `amount bigint`, `description text`; `unique(transaction_id) where active` não cabe em índice parcial com join → guardar `active boolean default true` em `boleto_items`, `unique(workspace_id, transaction_id) where active`.
- `boleto_files`: `id`, `workspace_id`, `kind text check in ('remessa','retorno')`, `name text`, `sequence int`, `content text`, `sha256 text` (`unique(workspace_id, kind, sha256)`), `summary jsonb`, `created_by_name text`, `created_at`.

**Contrato (`packages/shared`):**
- `BOLETO_STATUSES` e `BOLETO_STATUS_LABELS` (`sent: 'Enviado ao banco'`, `registered: 'Registrado'`, `rejected: 'Rejeitado'`, `paid: 'Pago'`, `paid_divergent: 'Pago com diferença'`, `cancel_requested: 'Baixa pedida'`, `canceled: 'Baixado'`).
- `billingSettingsInputSchema`: `agency` `/^\d{4}$/`, `agencyDv` `/^[0-9X]$/`, `account` `/^\d{1,7}$/`, `accountDv` `/^[0-9P]$/`, `carteira` `/^\d{2}$/`, `companyCode` `/^\d{20}$/`, `issuer`, `accountId` id, `nextNossoNumero` int 1..99_999_999_999, `fineBps` 0..2000, `interestMonthlyBps` 0..1000.
- `BillingSettings` (resposta; `configured: boolean`).

- [ ] **Step 1: Failing tests** em `boletos.test.ts`: `GET /boletos/settings` sem configuração → `{ configured: false, fineBps: 200, interestMonthlyBps: 100, carteira: '09', issuer: 'company' }`; `PUT` pelo dono grava e devolve `configured: true`; colaborador sem finance → 403; editor com finance sem `office` → 403 no PUT; conta (`accountId`) de outro escritório → 404; `companyCode` com 19 dígitos → 400. Em `db-roles`: as 4 tabelas com RLS FORCE e política.
- [ ] **Step 2: Run** `npx vitest run test/boletos.test.ts test/db-roles.test.ts test/finance-access.test.ts` → FAIL.
- [ ] **Step 3: Implement** migração, schema, contrato, `getBillingSettings(db, ws)` / `saveBillingSettings(db, ws, input)` e as rotas `GET/PUT /boletos/settings` (PUT com `requirePermission('office')`, mesmo helper das rotas de Envios). Exportação LGPD inclui as 4 tabelas (sem `content` dos arquivos).
- [ ] **Step 4: Run** → PASS; `pnpm -r typecheck` sem erros.
- [ ] **Step 5: Commit** `"Boletos: tabelas (0044), contrato e configuração de cobrança"`

---

### Task 3: Prévia e geração da remessa

**Files:**
- Create: `apps/api/src/modules/boletos/service.ts`
- Modify: `apps/api/src/modules/boletos/routes.ts`, contrato em `packages/shared`
- Test: `apps/api/test/boletos.test.ts`

**Interfaces:**
- Consumes: Task 1 (`buildRemessa`, `boletoMessages`, `bradescoNossoNumeroDv`, `remessaFileName`), Task 2 (tabelas, `getBillingSettings`).
- Produces:
  - `boletoPreviewQuerySchema = { from: ISODate; to: ISODate; clientIds?: string[] }` (até 400 dias)
  - `previewBoletos(ctx, query): Promise<BoletoPreviewResponse>` com `BoletoPreviewResponse = { items: BoletoPreview[]; total: number }` e `BoletoPreview = { key: string /* clientId:dueDate */; client: { id: string; name: string }; dueDate: ISODate; amount: number; discount: number; lines: { transactionId: string; description: string; amount: number }[]; problems: ('no_document' | 'no_zip' | 'no_address')[] }`
  - `generateRemessaSchema = { from; to; clientIds?; keys: string[] /* grupos escolhidos na prévia */ }`
  - `generateRemessa(ctx, input): Promise<{ fileId: string; name: string; boletos: number; total: number }>`
  - `GET /boletos/files/:id/download` → `text/plain; charset=us-ascii`, `Content-Disposition: attachment; filename=<name>`

Regras:
- Entram lançamentos `type = 'income'`, `paid = false`, `contact_id` de cliente (`contacts.kind = 'client'`), `late_fee_of is null`, `credit_card_id is null`, `date` entre `from` e `to`, sem `boleto_items.active`. Agrupar por `(contact_id, date)`.
- Descrição de cada linha: `feeKind = 'fee'` → `Honorário MM/AAAA` (competência); `feeKind = 'employees'` → `Empregados (N) MM/AAAA`; demais → `transactions.description` (descriptografar como a listagem faz).
- Desconto: soma de `round(amount × feeDiscountBps / 10000)` das linhas de honorário.
- Endereço do pagador: `rua, número complemento - bairro` (40, cortado), CEP (8 dígitos), documento só dígitos; 1ª mensagem = `REF MM/AAAA` da competência do honorário (vazia sem honorário); campos cifrados lidos com `ctx.cipher` como em `clients/service.ts › toClient`.
- Gerar: transação única — relê a prévia (o que mudou entre a prévia e o clique vale o estado atual), ignora grupos com `problems`, reserva `next_nosso_numero` e `next_remessa_seq` com `update … returning`, grava `boletos` (`status 'sent'`), `boleto_items` (ativos), `boleto_files` (remessa), inclui também os boletos `cancel_requested` ainda não enviados como ocorrência `02`. Sem configuração → 422 "Configure a cobrança em Configurações › Cobrança". Nenhum grupo válido e nenhuma baixa pendente → 422.

- [ ] **Step 1: Failing tests** (data fixa 2026-10-20; cliente com honorário gerado + empregados + serviço da Tabela de serviços no mesmo vencimento + 1 receita avulsa noutro dia):
  - prévia: 2 grupos; o do honorário soma as 3 linhas com as descrições `Honorário 09/2026`, `Empregados (3) 09/2026`, `Certificado digital - <razão social>`; desconto = 5% do honorário quando a vigência tem desconto, 0 sem;
  - filtro `clientIds` com 1 de 2 clientes → só os grupos dele; cliente de outro escritório em `clientIds` → ignorado (não aparece);
  - cliente sem CEP → `problems: ['no_zip']` e fica fora da remessa;
  - gerar: arquivo com 1 header + (1 tipo 1 + 1 tipo 2) por boleto + trailer; `next_nosso_numero` avança; segundo `generate` do mesmo período → 422 (nada novo);
  - lançamento pago entre a prévia e o gerar → não entra;
  - download do arquivo de outro escritório → 404.
- [ ] **Step 2: Run** `npx vitest run test/boletos.test.ts` → FAIL.
- [ ] **Step 3: Implement** `previewBoletos`, `generateRemessa`, rotas `GET /boletos/preview`, `POST /boletos/remessa`, `GET /boletos/files/:id/download`. Consultas parametrizadas, sem `sql.raw`; agrupamento com `groupBy` de `lib/collections`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `"Boletos: prévia por cliente e vencimento e geração da remessa"`

---

### Task 4: Lista de boletos, pedir baixa e trava dos lançamentos

**Files:**
- Modify: `apps/api/src/modules/boletos/service.ts`, `routes.ts`, `apps/api/src/modules/transactions/service.ts` (`updateTransaction` linha ~363, `deleteTransaction` linha ~782, `setPaid` quando reabre)
- Test: `apps/api/test/boletos.test.ts`

**Interfaces:**
- Produces: `GET /boletos?status&from&to&clientId&page` → `{ items: Boleto[]; total }` com `Boleto = { id; nossoNumero: string /* 11 dígitos + '-' + DV */; client: { id; name }; dueDate; amount; discount; status: BoletoStatus; reasons: string[]; paidAt: ISODate | null; paidAmount: number | null; lines: { transactionId; description; amount }[] }`; `POST /boletos/:id/cancel` → `status 'cancel_requested'`; `assertNotInActiveBoleto(db, ws, transactionIds: string[], change: 'edit' | 'delete'): Promise<void>` em `boletos/service.ts`.

- [ ] **Step 1: Failing tests:** editar valor, data ou cliente de um lançamento num boleto `sent` → 422 com "boleto 00000000123-4"; editar só categoria/observação → 200; excluir → 422; marcar pago à mão → 200 (o boleto continua; o retorno trata); depois de `canceled` (retorno 09) a edição volta a 200; `POST /boletos/:id/cancel` em boleto `paid` → 422; boleto de outro escritório → 404; depois de pedir a baixa, a próxima remessa traz o boleto com ocorrência `02` (mesmo sem grupos novos, a remessa é gerada).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** a trava (boleto ativo = status em `sent`, `registered`, `cancel_requested`), a lista e o pedido de baixa.
- [ ] **Step 4: Run** `npx vitest run test/boletos.test.ts test/transactions.test.ts` → PASS.
- [ ] **Step 5: Commit** `"Boletos: lista, pedido de baixa e trava dos lançamentos"`

---

### Task 5: Importar o retorno e dar baixa

**Files:**
- Create: `apps/api/src/modules/boletos/retorno.ts`
- Modify: `routes.ts`
- Test: `apps/api/test/boletos-retorno.test.ts`

**Interfaces:**
- Consumes: `parseRetorno` (Task 1), `setPaid(db, ws, id, input: SetPaidInput)` de `transactions/service.ts`.
- Produces: `importRetornoSchema = { name: string (≤ 60, termina em .RET/.ret); content: string (≤ 2 MB) }`; `POST /boletos/retorno` → `{ registered: number; rejected: { nossoNumero; client; reasons }[]; paid: number; divergent: number; canceled: number; unknown: number }`.

Regras por ocorrência (só boletos do escritório, achados pelo nosso número):
- `02` → `registered` (de `sent`).
- `03`, `24` → `rejected` + `reasons`; os itens ficam inativos.
- `06`, `15`, `17`, `66` → se `paid ≥ amount − discount`: para cada lançamento `setPaid({ paid: true, paidAt: creditDate ?? occurrenceDate, accountId: settings.accountId, paymentMethod: 'bank_slip' })`; o desconto vai no item de honorário (`discount`); juros = `interest` (mora) e multa = `paid − (amount − discount) − interest` quando positivo, ambos no item de maior valor; status `paid`. Se menor: `paid_divergent`, nada baixado.
- `09`, `10` → `canceled`, itens inativos. `27` (baixa rejeitada) → volta a `registered` com os motivos.
- Outras → contadas em `unknown`, sem efeito.
- O header precisa ter o `company_code` da configuração (senão 422); arquivo com o mesmo SHA-256 → 409; tudo numa transação; grava `boleto_files` (retorno) com o resumo.

- [ ] **Step 1: Failing tests:** gerar remessa de 2 boletos e montar o retorno no teste: confirmação → `registered`; liquidação com juros 300, multa 2700 e desconto 0 num boleto de 3 linhas → as 3 marcadas pagas na data de crédito e na conta configurada, 2 lançamentos de encargo ligados ao maior; liquidação dentro do prazo com desconto 6000 → desconto concedido no honorário; pagamento a menor → `paid_divergent` e nada pago; rejeição → motivos e lançamentos editáveis de novo; mesmo arquivo de novo → 409; `company_code` diferente → 422 e nada muda; retorno com nosso número de outro escritório → `unknown`, nada muda.
- [ ] **Step 2: Run** `npx vitest run test/boletos-retorno.test.ts` → FAIL.
- [ ] **Step 3: Implement** `importRetorno(ctx, input)`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `"Boletos: importar retorno com baixa automática"`

---

### Task 6: Telas — Configurações › Cobrança e Financeiro › Boletos

**Files:**
- Create: `apps/web/src/features/boletos/api.ts`, `apps/web/src/features/boletos/pages/boletos.tsx`, `apps/web/src/features/boletos/components/{generate-tab,boletos-tab,files-tab}.tsx`, `apps/web/src/features/settings/tabs/billing-tab.tsx`
- Modify: `apps/web/src/app/routes.tsx` (rota `/boletos` dentro do `FinanceGate`), `apps/web/src/components/layout/nav.ts` (item "Boletos", ícone `Barcode`, depois de "Contas a receber", keywords `bradesco remessa retorno cnab cobranca`), `apps/web/src/features/settings/pages/settings.tsx` (aba `cobranca` "Cobrança", visível com `canOffice`)
- Test: `apps/web/src/features/boletos/boletos.test.tsx`

**Telas (sem textos explicativos):**
- **Cobrança:** campos da configuração (Agência / Dígito, Conta / Dígito, Carteira, Código da empresa, Emissão: "Empresa (Net Empresa)" / "Banco", Conta de recebimento, Próximo nosso número, Multa %, Juros ao mês %) e Salvar.
- **Boletos › Gerar:** De / Até (padrão: mês seguinte), seletor de empresas (multi, com busca ao digitar), botão Ver prévia; tabela: marcar, Cliente, Vencimento, Itens (expande as linhas com descrição e valor), Desconto, Total; linha bloqueada com selo do problema ("Sem CNPJ/CPF", "Sem CEP", "Sem endereço") e sem marcar; rodapé com quantidade e total marcados; "Gerar remessa" baixa o `.REM`.
- **Boletos › Boletos:** filtros de situação e período, colunas Nosso número, Cliente, Vencimento, Valor, Situação (selo por status), menu "Pedir baixa".
- **Boletos › Arquivos:** remessas e retornos (Nome, Data, Quem, Resumo, Baixar); botão "Importar retorno" (input de arquivo `.ret`, lê como texto) e o resumo do resultado em toast + lista de rejeições.

- [ ] **Step 1: Failing tests:** prévia renderiza agrupada com as descrições e o total; linha com `no_zip` sem checkbox e com "Sem CEP"; aba Cobrança só para `canOffice`; item de menu "Boletos" só com finance; `fetchBoletoPreview` manda `from`, `to` e `clientIds` como `query` (nunca `?` no path).
- [ ] **Step 2: Run** `npx vitest run src/features/boletos` (em `apps/web`) → FAIL.
- [ ] **Step 3: Implement** as telas com os componentes existentes (`SearchSelect`, `Badge`, `PageHeader`, `Card`, `MoneyInput`, `PercentInput`, `WriteGate scope="finance"`).
- [ ] **Step 4: Run** testes do web + `npx tsc --noEmit -p .` → PASS.
- [ ] **Step 5: Commit** `"Boletos: telas de cobrança, geração, lista e arquivos"`

---

### Task 7: Segurança, documentação e entrega

**Files:**
- Modify: `apps/api/test/security-audit-authz.test.ts` (BOLA/BFLA das rotas `/boletos`), `docs/api.md` (seção "Boletos Bradesco (migração 0044)"), `docs/produto/ideias-e-pendencias-2026-12-03.md` (item "Cobrança com boleto" → Pronto), `apps/api/test/tasks-security.test.ts` se a classificação de rotas exigir

- [ ] **Step 1:** testes de autorização: colaborador e editor sem finance → 403 em todas as rotas; escritório B não lê, não gera, não baixa nem importa retorno de A; corpo com `workspaceId` não troca o dono.
- [ ] **Step 2:** suíte completa da API e do web, `pnpm -r typecheck`, builds de produção e demo, servidor compilado subindo (roteiro `auditoria-seguranca`), migração 0044 testada num banco com dados.
- [ ] **Step 3:** botão "Arquivo de teste" em Configurações › Cobrança: gera um `.TST` com até 10 boletos de pagadores fictícios (sem gravar boletos nem avançar o nosso número), para o envio no serviço "Cobrança Teste" do Net Empresa. Teste: nome `CBDDMM01.TST`, 10 detalhes, nada gravado em `boletos`.
- [ ] **Step 4: Commit e pacote** `"Boletos Bradesco: autorização, docs e arquivo de homologação"`; ZIP da versão com os passos de deploy.

## Execution notes

- Agentes do projeto por task: `backend-senior` (Tasks 1–5), `frontend-specialist` (Task 6), `qa-logica-financeiro` (revisão das Tasks 3–5), `security-authz-tenancy` e `security-postgres-sql` (Task 7).
- Agentes não podem fazer checkout/stash de arquivos de produção (regra da sessão).
