# Auditoria antes de publicar — 08/12/2026

Escopo: tudo o que mudou desde a auditoria de 03/12 (`abb9774..HEAD`): vigências com datas próprias
(migração 0041), Tabela de serviços e renovação do certificado digital (0042), login pelo convite, nome
interno pela razão social. Pedido do dono, com foco extra em vazamento de dados.

## Como foi feita
- **Varreduras automáticas:**
  - `pnpm audit --prod`: 0 vulnerabilidades;
  - semgrep: os mesmos 13 pares regra/arquivo já triados como falso positivo, nada novo;
  - nenhum segredo nos arquivos; `shellcheck` limpo.
- **8 agentes em paralelo:**
  - login e convite (`security-audit-login.test.ts`);
  - permissões e isolamento (`security-audit-authz.test.ts`);
  - banco, migrações e LGPD (`security-audit-dados.test.ts`);
  - navegador e telas novas (`security-audit-web.test.tsx`, `security-audit-html.test.ts`, com a skill `vercel-react-best-practices`);
  - teste de invasão com a API rodando, com foco em vazamento (`pentest-scripts/2026-12-08-*.mjs`);
  - revisão do código novo (`security-audit-review.test.ts`);
  - QA financeiro (`qa-financeiro-2026-12-08.test.ts`);
  - QA de gestão (`qa-gestao-2026-12-08.test.ts`).

**Resultado:** nenhum achado crítico nem alto, e nenhum vazamento entre escritórios. O teste de
invasão tentou ler dados de outro escritório, dados financeiros sem permissão, dados pessoais em
respostas, erros e logs, e enumerar contas e clientes: tudo resistiu.

## Achados e correções (cada um com teste)

| Achado | Gravidade | Correção |
|---|---|---|
| Reajuste anual em lote escolhia os clientes pelo aniversário do contrato e ignorava as datas editadas (cliente sumia da lista, meses sem vigência, vigência retroativa; a prévia mostrava datas diferentes das gravadas) | Média/Alta | O reajuste segue a vigência mais recente (`nextFeePeriod`): a prévia mostra exatamente o que é gravado. Cliente com vigência vencida há tempo continua listado como "sem vigência anterior". |
| Corrigir a data do certificado criava uma tarefa nova a cada data (inundação) | Média | Uma tarefa aberta por cliente: a correção atualiza o prazo e a descrição dela. |
| Colaborador sem acesso ao financeiro gera contas a receber ao concluir tarefas com preço, sem rastro | Média (decisão do dono) | A conta a receber leva, em observação cifrada, a tarefa e quem concluiu. A regra "concluiu, cobra" segue o pedido do dono; restringir fica para decisão dele. |
| Excluir a vigência criada no meio do ano deixava a anterior encerrada antes (meses sem honorário) | Média | A exclusão devolve os 12 meses da anterior. |
| Vencimento da cobrança de serviço podia não coincidir com o do honorário | Média | Usa o vencimento real do próximo honorário (competência anterior, depois a do mês). |
| Prazo da tarefa do certificado caía em sábado ou feriado | Média | Dia útil anterior, nunca antes de hoje. |
| Tarefa do certificado num departamento diferente do de quem a recebe | Média | Fica no departamento do responsável (Societário quando a pessoa não tem departamento). Com vários membros, vai para quem tem menos tarefas abertas. |
| Com 2ª etapa ligada, só a senha já aceitava o convite (antes do código) | Baixa | O convite é aceito só depois do código (`/mfa/verify`). |
| Link de convite já usado mostrava e-mail, nome e "tem conta" para sempre | Baixa | Mostra só "Convite já utilizado" e a equipe; depois de vencido, 404. |
| Tarefa com preço criada já concluída não cobrava | Baixa | Cobra como uma conclusão. |
| Exportação LGPD sem as tabelas da 0042 | Baixa | Incluídas. |
| Contrato em 29/02: vigências criadas sem datas perdiam o dia 29 | Baixa | Seguem o calendário do contrato enquanto as datas são padrão. |
| Datas calculadas além de 2199 | Info | Validadas. |
| Gatilho do certificado não rodava ao salvar um documento sozinho | Baixa | Roda também nas rotas de documento único. |
| Busca do departamento só por "Societ…" no começo do nome | Baixa | Qualquer posição. |
| Nome fantasia ainda usado em ordenações, histórico, telas e na descrição da cobrança | Baixa | Razão social em todo uso interno. |
| Telas: dica após redefinir senha pelo convite; convite usado com outro e-mail; Tabela de serviços com estado de envio compartilhado | Baixa | Corrigidos. |
| 14 testes do CI esperavam o nome fantasia (o CI do GitHub ficou vermelho) | — | Testes alinhados à regra da razão social. |

## Aceitos e pendentes
- **Prévia do convite pendente com `hasAccount`:** o dono de outro escritório só sonda se receber o link. Em produção o link vai ao e-mail convidado. Risco baixo, aceito.
- **Departamento e categoria do certificado criados por quem salva documentos sem a permissão de cadastros:** nomes fixos e efeito só no próprio escritório. Aceito.
- **Cobrança de cliente inativo ao concluir:** comportamento mantido (ex.: baixa de empresa). Decisão do dono.
- **Pendências anteriores:** DMARC/CAA (ação do dono no Cloudflare), SBOM e E5, como em `auditoria-2026-12-03.md`.

## Evidência
Ver o commit desta auditoria. Antes de entregar, rodam:
- suítes completas da API e do web, e typecheck;
- builds de produção e do demo;
- a API compilada iniciada de verdade, conforme o roteiro `auditoria-seguranca`.
