# Autorização e isolamento entre escritórios — 03/12/2026

Agente `security-authz-tenancy`. Escopo: auditoria do zero de BOLA, BFLA e BOPLA em todas as rotas, com foco no que mudou desde `bfe41d6`:
- registro de e-mails (`email_log`, fora do RLS);
- entregas;
- e-mail diário;
- foto de membro;
- regras "só do proprietário".

Teste: `apps/api/test/security-audit-authz.test.ts`, bloco "auditoria 03/12/2026". Banco: `efficio_sec_authz`.

Resultado da suíte: **31 de 32 passam; falta 1, o achado M1, que continua falhando de propósito.**

Durante a auditoria, outra pessoa mexeu na cópia de trabalho: `workspaces/routes.ts`, `deliveries/service.ts` e `lib/mail-outbox.ts`. Essas mudanças corrigiram B1, B2 e M2, que falhavam no commit `90b1ce9`. Os testes desses três ficam como regressão.

## Achados

| # | Gravidade | Achado | Prova | Onde | Correção mínima |
|---|---|---|---|---|---|
| M1 | Média | `summary.sentToday` conta os e-mails do **servidor inteiro**. O dono de qualquer escritório pede "esqueci a senha" para um e-mail qualquer e lê o contador: ele sobe 1 só quando a conta existe. Isso desfaz a resposta igual e no mesmo tempo da rota (CWE-208). O contador também mostra o volume de envios dos outros escritórios. | Teste `ACHADO M1`: `{ desconhecido: 0, existente: 1 }`. | `apps/api/src/modules/workspaces/email-log.ts:46` (sem filtro de `workspace_id`) | Contar só o escritório (`eq(emailLog.workspaceId, workspaceId)`). Se a cota compartilhada precisar aparecer, mostrar só uma faixa ("abaixo de 80%" ou "perto do limite"), sem contar os e-mails de conta (`workspace_id` nulo). |
| M2 | Média (corrigido na cópia de trabalho) | "Concluir com envio" na tarefa de outra pessoa: o e-mail ia ao cliente e só depois vinha o 403 de `changeTaskStatus`. Resultado: nenhum registro, nenhuma auditoria e um link que não abre. | Antes da correção: `{ emailsAoCliente: 1, entregasGravadas: 0 }`. | `deliveries/service.ts`: a conclusão vinha depois do envio | A conclusão agora vem antes do envio. |
| B1 | Baixa (corrigido na cópia de trabalho) | `emailLogQuerySchema` e `emailLogParamsSchema` eram importados de `zod` e chegavam como `undefined`. As rotas ficavam sem schema: sem limite de `pageSize`, `id` sem validação, e o typecheck quebrava (TS2614). | `tsc` no commit `90b1ce9` e o aviso FSTWRN001 do Fastify. | `workspaces/routes.ts:5-7` | O import agora vem de `@effinance/shared`. |
| B2 | Baixa (corrigido na cópia de trabalho) | Uma nova tentativa ou um "Reenviar" do e-mail diário chegava a quem já tinha sido removido do escritório, com tarefas e nomes de clientes. | Antes da correção: 1 e-mail ao ex-membro. | `lib/mail-outbox.ts` (`retryDue`) | `stillWanted`: só envia se a pessoa ainda é membro e tem `daily_digest` ligado. |

## Riscos sem teste (para decisão do dono)

- **Cota de e-mail compartilhada:** um escritório, ou o "esqueci a senha" chamado de vários IPs, pode gastar as 2.000 mensagens por dia da conta Google. Os envios dos outros escritórios passam a falhar. Não há limite por escritório; o único limite é 30 por minuto por membro. **Baixa** com o cadastro aberto ao público fechado.
- **Foto de membro:** `PUT/DELETE /workspaces/current/members/:userId/photo` muda a foto global da pessoa. Isso aparece também nos outros escritórios dela. O comportamento é intencional e está documentado. Um membro de outro escritório recebe 404; o Sócio recebe 403.

## Verificado e correto (com teste)

- **Inventário de rotas:** são 280 rotas. Todas, fora da lista pública, respondem 401 sem sessão. A lista pública: health, login e cadastro, refresh, MFA, esqueci a senha e redefinição, `public/*`, convite, webhooks e planos. As rotas de cobrança respondem 404 com a cobrança desligada.
- **`email_log` entre escritórios:**
  - a lista e todos os filtros de B não trazem linhas de A;
  - "Reenviar" com o id de A é recusado (422) e a linha não muda;
  - o contrário também vale: A não alcança as linhas de B.
- **`email_log` por papel:** Sócio, Administrador e Colaboradora recebem 403 para listar e para reenviar, mesmo com o ajuste `members: true`, que é descartado.
- **BOLA nas rotas que a varredura ainda não cobria:** foto, papel, permissões, e-mail diário, remoção de membro, revogação de convite e encerramento de sessão (`DELETE /auth/sessions/:id`). Com ids de A, B recebe 404 em todas, e não muda nada em A: tabelas com RLS, `workspace_members`, `user_photos` e convites.
- **Listas novas de B:** registro de e-mails, modelos de envio, Drive, retenção da auditoria e Open Finance. Nenhuma traz dado de A.
- **E-mail diário:**
  - quem está em dois escritórios recebe um e-mail por escritório;
  - cada e-mail traz só as próprias tarefas daquele escritório, com o `workspaceId` certo no registro;
  - as tarefas dos colegas não aparecem.
- **Suíte anterior, ainda verde:**
  - BOLA em mais de 120 rotas com id, e em filtros com ids de A;
  - BFLA por chave;
  - BOPLA das tarefas;
  - entregas e link público;
  - Drive (`state` de uso único).
- **Regras "só do proprietário":** já cobertas por `owner-only.test.ts` e conferidas no código:
  - `office`, `deleteTasks` e `members` nunca concedidos;
  - `canEditTask` em campos, situação e subtarefas;
  - departamentos.
