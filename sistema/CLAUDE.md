# Efficio — Sistema financeiro (base Effinance)

Sistema financeiro da empresa (pt-BR): clientes com honorários, fornecedores, contas a pagar/receber
e relatórios. Construído sobre o Effinance (pacotes `@effinance/*` mantidos). Monorepo pnpm:

- `packages/shared` — contrato: schemas Zod (`schemas.ts`), tipos de resposta (`types.ts`),
  catálogos (`constants.ts`: bancos, bandeiras, ícones, cores) e utilitários (datas, dinheiro,
  CPF/CNPJ, fatura, recorrência). **Altere o contrato primeiro.**
- `apps/api` — Fastify 5 + Drizzle + PostgreSQL. Ver `docs/api.md`.
- `apps/web` — React 19 + Vite + Tailwind v4 + TanStack Query. Ver `docs/design-system.md`.
  `--mode demo` (`src/demo/`) roda as rotas da API no navegador sobre PGlite: mantenha os módulos
  de `apps/api/src/modules` livres de imports exclusivos do Node (exceto `lib/password`, trocado por alias).

## Visão geral do código

Escritório de contabilidade: o web (React) fala com a API (Fastify) sob `/api`; cada requisição de
domínio roda numa transação com RLS do espaço (`workspace_id`) e dados pessoais cifrados por campo.
O demo roda os mesmos módulos da API no navegador sobre PGlite.

**Stack**: TypeScript, pnpm, Fastify 5, Drizzle, PostgreSQL 16 (RLS), React 19, Vite, Tailwind v4,
TanStack Query, Recharts, Zod.
**Estrutura**: `packages/shared` (contrato) → `apps/api` (módulos por domínio, migrações em
`drizzle/`) e `apps/web` (`features/<domínio>`, design system em `components/`).

Mapa detalhado (módulos, fluxo de uma requisição, armadilhas e onde mexer para cada tarefa):
[docs/CODEBASE_MAP.md](docs/CODEBASE_MAP.md).

## Agentes por função (`.claude/agents/`)

- `backend-senior` — API, banco, regras financeiras, testes de integração.
- `frontend-specialist` — telas, componentes, formulários, gráficos.
- `ui-saas-designer` — tokens, componentes e revisão visual (estilo Graniq em azul-marinho).
- `especialista-escritorio-contabil` — produto e domínio contábil: rotina do escritório, legislação e
  prazos, concorrentes e priorização do roteiro (só analisa; não edita código).
- `especialista-onboarding-cliente` — conteúdo do onboarding do cliente: obrigações por regime, prazos
  legais e internos, DP/eSocial, CCT e multas, em linguagem simples.
- `designer-apresentacoes` — diagramação de apresentações/onboarding em slides 16:9, celular e PDF.
- `especialista-sistemas-gestao-contabil` — sênior em softwares de gestão contábil (Gestta, Acessórias, Onvio,
  SIEG, Veri): o que falta na operação do escritório (só analisa).
- `especialista-bpo-financeiro` — sênior em BPO financeiro (pagar/receber do cliente, conciliação, DRE, bancos
  com API de boleto/Pix): o Efficio como plataforma de BPO (só analisa).
- `especialista-portal-cliente-contabil` — sênior em sistemas contábeis e portais do cliente (Onvio, Gestta,
  Acessórias): projeta o portal do Efficio (acesso, documentos, calendário, pendências, solicitações, admissão).
- `especialista-design-sistemas` — sênior em design de sistemas e produto SaaS B2B: brainstorm de soluções
  (ideias seguras, boas e ousadas) para telas, fluxos e automações (só propõe).
- `especialista-gestao-escritorio-receita` — sênior em gestão do negócio contábil: precificação, rentabilidade,
  CRM comercial, retenção e NPS (só analisa).

Otimização (medem antes e depois; na primeira rodada só propõem — roteiro na skill
`.claude/skills/otimizacao-sistema`):

- `otimizacao-backend-postgres` — desempenho da API, consultas, índices, jobs e memória no VPS KVM 1.
- `otimizacao-frontend-react` — bundle, renderizações, listas longas e consultas das telas.
- `arquiteto-qualidade-codigo` — dívida técnica, duplicação, código morto, testes e refatoração segura.

Verificação de lógica (testes de cenário + relatório com prova; não alteram código de produção):

- `qa-logica-gestao` — recorrentes e tarefas por regime, fluxos/processos, séries, prazos e feriados, Início.
- `qa-logica-financeiro` — contas fixas e parceladas, honorários e reajustes, juros/multa, cartão, saldos.

Segurança (auditoria + correção com teste de regressão, um por linguagem/camada):

- `security-node-api` — TypeScript/Node (Fastify): auth, sessões, MFA, tenancy, cripto, webhooks.
- `security-react-web` — TypeScript/React/HTML/CSS: XSS, CSP, tokens, redirects, estados de permissão.
- `security-postgres-sql` — SQL/PostgreSQL/Drizzle: RLS, papéis, migrações, cripto em repouso.
- `security-infra-supply-chain` — Docker/YAML/pnpm/AWS: dependências, segredos, deploy.
- `security-authz-tenancy` — autorização e isolamento multi-tenant (BOLA/BFLA/BOPLA, permissões por chave).
- `security-threat-model` — modelagem de ameaças (STRIDE, LINDDUN, casos de abuso); só documenta.
- `security-pentest-dast` — teste de invasão local (WSTG, API Top 10); reporta com prova, não corrige.
- `security-sast-sca` — SAST (semgrep), dependências (osv), segredos (gitleaks), IaC e SBOM; reporta.
- `security-privacy-lgpd` — privacidade/LGPD: ROPA, criptografia por campo, retenção, direitos do titular.
- `security-auth-login` — login seguro: senha, força bruta, MFA, sessões/refresh, reset, convites; prova com teste.
- `security-producao-vps` — servidor de produção (Hostinger/Ubuntu/Docker/Caddy): SSH, portas, TLS, segredos, backups.

Roteiro da auditoria completa (varreduras + agentes em paralelo + critério de produção): skill
`.claude/skills/auditoria-seguranca`.

## Regras

- **REMESSA BRADESCO TRAVADA (decisão do dono, 18/12/2026): NUNCA altere `apps/api/src/modules/boletos/cnab400-bradesco.ts`
  nem o que `boletos/service.ts` passa para `buildRemessa`.** O arquivo de remessa CNAB 400 foi homologado pelo
  Bradesco e aceito no Net Empresa em 18/12/2026 (CB181201.REM, já sem o 0x1A depois do trailer). O teste `apps/api/test/remessa-aprovada.test.ts` falha se o arquivo mudar em qualquer byte ou se a
  remessa deixar de sair idêntica ao `CB151201.REM` aprovado. Coisas novas (leitura de retorno, validações, PDF)
  vão em outros arquivos. Só o dono autoriza mexer, e aí o banco precisa homologar de novo.

- **Copiar só números** (decisão do dono, 19/12/2026): toda ação de copiar um dado numérico do sistema (CPF/CNPJ,
  inscrições, telefone, CEP, linha digitável, nosso número, agência/conta) copia só os dígitos, sem pontos, barras
  ou traços. Links, e-mails e textos copiam como estão.
- Dinheiro em centavos inteiros; datas de calendário como `YYYY-MM-DD`.
- Clientes e fornecedores são `contacts` com `kind`; cliente com lançamentos não pode ser excluído
  (só inativado). Vigências de honorários são anuais a partir do início do contrato (`feePeriod`).
  Ver `docs/api.md` → "Clientes, honorários e fornecedores".
- Toda query do backend filtra pelo espaço (`workspace_id`); o RLS é a segunda barreira. Tabelas
  financeiras só são acessíveis dentro de `withTenant`/`req.db` (o login da API não tem acesso direto).
- UI em pt-BR; código em inglês.
- **Telas sem textos explicativos** (decisão do dono, 25/11/2026): formulários e cadastros mostram só
  rótulo, valor, erro e avisos de estado (bloqueado, atrasado). Nada de dicas fixas sob os campos,
  parágrafos de ajuda, prévias ou resumos didáticos: o que cada coisa faz vai para o manual do sistema.
- **Portal do cliente (futuro):** ainda não existe, mas toda função de tarefas, cadastros, processos e
  cobrança deve nascer pronta para o cliente solicitar e acompanhar pelo portal (quem pediu/canal,
  visível ao cliente × interno, amarrado ao `client_id`). Ver `docs/roadmap.md` → "Diretriz permanente".
- Antes de concluir: `pnpm typecheck && pnpm test` (API precisa de Postgres; veja README).
- Migração nova: reinicie o `vite --mode demo`, senão o demo no navegador não a aplica.
