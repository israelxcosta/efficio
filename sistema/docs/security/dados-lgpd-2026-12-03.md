# Dados em repouso e LGPD — 03/12/2026

Agentes: `security-postgres-sql` + `security-privacy-lgpd`. Escopo: `git diff bfe41d6..HEAD` (HEAD `90b1ce9`). Inclui:
- as migrações 0036–0039;
- o registro de e-mails (`email_log`, `lib/mail-outbox.ts`, `modules/workspaces/email-log.ts`);
- a cadeia de consulta de CNPJ, CEP e CNAE.

Também refiz do zero a verificação de RLS, papéis e grants.

Banco de teste: `efficio_sec_dados`. Teste: `apps/api/test/security-audit-dados.test.ts`, bloco "auditoria 03/12/2026". Resultado: 31 passam, 1 falha esperada (risco aceito antigo) e **2 falhas de propósito** (D2 e D3).

Durante a auditoria, outra sessão estava alterando `mail-outbox.ts`, `routes.ts` e `deliveries/service.ts` na árvore de trabalho. Os achados abaixo valem para o HEAD e para a árvore em 03/12, 17h30.

## Achados

| # | Gravidade | Achado | Prova | Correção mínima |
|---|---|---|---|---|
| D1 | Média | No HEAD, `routes.ts:5-7` importava `emailLogQuerySchema` e `emailLogParamsSchema` de `'zod'`, onde eles não existem (ficam `undefined`). Resultado: o `tsc` falha (TS2614), a rota GET `email-log` fica sem teto de `pageSize` e o `:id` fica sem validação, e o Fastify avisa "querystring schema is missing". | O `tsc --noEmit` no HEAD falha. O teste "REGRESSÃO (Média…)" passa na árvore de trabalho, onde o import **já foi corrigido por outra sessão**. | Importar de `@effinance/shared` (feito na árvore) e manter o teste como regressão. |
| D2 | Média | A política de privacidade (`apps/web/src/features/legal/pages/legal.tsx:83-88,104,124-126`) tem duas lacunas. 1) Não fala do registro de e-mails: destinatário e assunto cifrados, situação, erro, 90 dias, conteúdo por até 7 dias. 2) Diz que só a BrasilAPI recebe o CNPJ. Mas a produção (`setup.ts:99-112`) também manda o CNPJ à CNPJá e à ReceitaWS, e o CEP à ViaCEP. Desde `fallbacks.ts:138-155`, isso acontece sempre que a BrasilAPI diz "não encontrado". | Teste "FALHA (Média): a política…" | §3: um item "Registro de e-mails enviados". §5: CNPJá, ReceitaWS, ViaCEP (e IBGE, que recebe só o código CNAE). §8: "o registro de e-mails é apagado em 90 dias; o conteúdo guardado para nova tentativa, em 7". Acrescentar a linha correspondente ao ROPA. |
| D3 | Baixa | O banco aceita `email_log.recipient`, `subject` e `payload` em texto claro numa linha **com** `workspace_id`. Não há CHECK de formato, ao contrário de todos os outros campos cifrados (mesma classe do antigo `mfa_secret_enc`). | Teste "FALHA (Baixa)…": um INSERT como login da API passa. | Nova migração com `CHECK (workspace_id is null or (recipient ~ '^v1[.]…' and subject ~ '^v1[.]…' and (payload is null or payload ~ '^v1[.]…')))` e `CHECK (workspace_id is not null or payload is null)`. |

Fora do escopo (funcional, não é segurança): o SMTP de produção reduz o erro a "Falha ao enviar e-mail por SMTP (código resposta)" (`mailer-smtp.ts:49-53`). Por isso `isQuotaError` (`mail-outbox.ts`) nunca enxerga "4.7.28", e um erro de cota espera 10 min em vez de ≥ 2 h. Correção sugerida: decidir pelo `responseCode` (421/450/452) ou deixar o código enhanced no texto.

## As perguntas do registro de e-mails

- **O assunto em claro sem escritório vaza dado pessoal? Não.** Hoje só os e-mails `security` saem sem escritório: redefinição de senha e avisos de segurança, com assuntos fixos (`auth/routes.ts:60-78,247`).
  - O destinatário fica mascarado (`j***@domínio`), sem conteúdo (o link com o token nunca é gravado) e sem nome. Provado pelo teste com POST `/auth/password/forgot`.
  - Endurecimento opcional: em `record()` (`mail-outbox.ts`), quando não há escritório, gravar o assunto só se `kind === 'security'`; senão, gravar um rótulo fixo.
- **O `last_error` pode guardar dado pessoal? Na prática, não.**
  - SMTP: só código e resposta (provado com uma resposta do servidor que trazia e-mail, nome e CPF).
  - SES e webhook: passam pelo `errorText`, que mascara qualquer `x@y`, junta tudo numa linha e corta em 300 caracteres.
  - Risco residual teórico: um provedor que devolva um nome sem e-mail. Não há hoje.
- **O grant DELETE é necessário? Sim, só para a limpeza de 90 dias.** A limpeza roda como o login da API (`app.ts`: `runDailyJobs` sem `maintenanceDb`).
  - A cascata da exclusão do escritório não precisa dele. Provado: com DELETE revogado, `delete from workspaces` como login da API ainda apaga as linhas, porque a cascata roda como dono da tabela.
  - Não há TRUNCATE, REFERENCES nem TRIGGER, e o `effinance_app` não tem acesso.
- **E-mails de escritório excluído?** Saem por `ON DELETE CASCADE`. Provado também pela exclusão da conta da dona.
  - A chave do escritório é destruída, então as cópias em backup ficam ilegíveis depois do prazo (risco 8 de 19/11, já declarado).
- **ROPA e documentação:** `docs/api.md:1573` descreve bem o registro. O ROPA (`privacidade-lgpd-2026-11-19.md`) e a política não o citam (D2). Linha proposta para o ROPA:
  - dado: e-mail e assunto (cifrados), tipo, situação, erro e `ref`;
  - titular: equipe e clientes;
  - finalidade: prova de envio e reenvio;
  - base legal: IX (legítimo interesse) e V (contrato);
  - onde: `email_log`;
  - retenção: 90 dias (conteúdo, 7).

Resíduo aceitável: o membro que exclui a conta continua com o e-mail (cifrado) nas linhas de pendências do escritório por até 90 dias, visível à proprietária. Declarar junto com D2.

## Verificado e correto (com teste ou comando)

- **RLS do zero:** toda tabela com `workspace_id`, exceto as 7 de identidade (incluindo `email_log`), tem ENABLE + FORCE e só a política fail-closed. Nenhuma tabela sem `workspace_id` tem RLS ou dado de escritório. Como `effinance_app`: sem espaço não vê nada, com A não vê B, e mover uma linha para B é recusado.
- **Papéis:** sem SUPERUSER ou BYPASSRLS. Funções sem SECURITY DEFINER e com `search_path` fixo. Nenhum grant a PUBLIC. `grants-api.sql`, `db-roles.ts` e `deploy-aws.md` coincidem para `email_log`.
- **Migrações 0036–0039:**
  - nenhuma tabela de escritório nova sem RLS, sem GRANT, sem segredo;
  - a 0037 escreve por escritório com `app.workspace_id`;
  - a 0038 põe `extra_emails` no CHECK de cifra (NOT VALID, que fica em `DEFERRED_CHECKS`) e na exportação (`CONTACT_ALL_ENCRYPTED_FIELDS`).
- **`sql.raw`:** só em `migrate.ts` e `schema.ts` (constantes). Nada novo no diff.
- **Cifra do `email_log`:**
  - destinatário, assunto e conteúdo usam o formato `v1.` com AAD `escritório:email_log:coluna`;
  - outro escritório e outra coluna não decifram;
  - o conteúdo some ao enviar e também na limpeza de 7 dias.
- **Painel:**
  - só a proprietária vê;
  - só linhas do próprio escritório;
  - `sentToday` é a contagem do servidor (a conta de e-mail é compartilhada): só um número, nenhum endereço. Aceitável enquanto houver um escritório por instalação.
- **Backups e restauração:** scripts sem mudança desde a última auditoria. Os testes de 30/11 continuam verdes.
