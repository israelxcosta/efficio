---
name: auditoria-seguranca
description: Use quando o dono pedir uma auditoria de segurança do Efficio, antes de publicar uma versão em produção, ou depois de mudanças em login, permissões, banco, criptografia, deploy ou dependências. Roteiro para auditar o sistema inteiro com os agentes de segurança em paralelo, as varreduras automáticas e o critério de "pronto para produção".
---

# Auditoria de segurança do Efficio

Objetivo: provar, com testes e comandos, que nada é explorável — não listar boas práticas. Cada achado
tem prova (teste falhando ou comando com saída), gravidade e correção mínima.

## 1. Varreduras automáticas (sempre, antes dos agentes)

Rode na raiz `sistema/` e guarde as saídas para o relatório:

| Verificação | Comando |
|---|---|
| Dependências de produção | `pnpm audit --prod` |
| SAST com as regras do projeto | `semgrep scan --config docs/security/sast-rules/semgrep-efficio.yml --metrics=off apps/api/src apps/web/src packages/shared/src` (instale num venv se faltar) |
| Segredos rastreados | `git ls-files` sem `.env`/`.pem`/`.key` + `git grep -nIE` com padrões de chave (AWS, GitHub, Google, Slack, chave privada) |
| Credenciais do demo fora da produção | `vite build` de produção num diretório temporário e busca pela senha/e-mail do demo no `dist` |
| Scripts do deploy | `shellcheck -S style deploy/scripts/*.sh deploy/db-init/*.sh` |
| Regressão de segurança | suítes completas (`security-*.test.ts`, `web-security-audit.test.tsx`) |
| Tipos | `pnpm -r typecheck` **sem `-s`**, conferindo o código de saída (o `-s` esconde os erros) |
| A API sobe de verdade | `npx tsup` em `apps/api`, migrações (`node dist/migrate.js`) e `node dist/server.js` contra um banco descartável; `/api/health/ready` = ok e nenhum aviso `FSTWRN` no log. O vitest não pega import inexistente (auditoria 03/12/2026) |
| Build do demo | `npx vite build --mode demo --outDir <temporário>` em `apps/web` |

Compare os achados do semgrep com a triagem de `docs/security/sast-sca-*.md`: falso positivo já
triado não é achado novo.

## 2. Agentes em paralelo (um domínio por agente)

Os agentes ficam em `.claude/agents/`. Se o tipo não estiver disponível como subagente, dispare um
`general-purpose` com o conteúdo do arquivo do agente como papel. Todos na **mesma resposta** (rodam em
paralelo), cada um com **banco próprio** e **arquivo de teste próprio**:

| Domínio | Agente | Banco de teste | Arquivo de teste |
|---|---|---|---|
| Login, MFA, sessões, reset | `security-auth-login` | `efficio_sec_login` | `security-audit-login.test.ts` |
| Permissões e isolamento entre escritórios | `security-authz-tenancy` | `efficio_sec_authz` | `security-audit-authz.test.ts` |
| Dados em repouso: RLS, papéis, cifra, backups, LGPD | `security-postgres-sql` + `security-privacy-lgpd` | `efficio_sec_dados` | `security-audit-dados.test.ts` |
| Navegador: XSS, CSP, armazenamento, redirecionamentos | `security-react-web` | — | `apps/web/src/features/security-audit-web.test.tsx` |
| Servidor de produção e cadeia de suprimentos | `security-producao-vps` + `security-infra-supply-chain` | — | `security-audit-producao.test.ts` |
| Ataque de fora (API rodando) | `security-pentest-dast` | `efficio_sec_pentest` (porta própria) | `docs/security/pentest-scripts/` |

Regras para os agentes: **não alteram código de produção** (nem `git checkout`/`stash` nele: para comparar com o HEAD, `git show HEAD:<arquivo>` ou um worktree separado) (só escrevem os próprios testes e o
relatório); teste que prova falha fica falhando; leem os relatórios anteriores para não repetir o que
já foi corrigido. As correções são feitas depois, por quem integra, com o teste do agente virando teste
de regressão.

## 3. Gravidade e critério de "pronto para produção"

- **Crítica**: entra sem senha/MFA, lê ou altera dado de outro escritório, executa código, vaza segredo.
- **Alta**: força bruta viável, token reutilizável, dado pessoal em texto claro, permissão que vaza.
- **Média**: defesa em profundidade faltando (cabeçalho, limite, log com dado pessoal).
- **Baixa**: higiene (mensagem, versão exposta).

**Pronto para produção** só com: 0 crítica, 0 alta, médias corrigidas ou aceitas por escrito pelo dono,
varreduras limpas (ou só falsos positivos triados) e todas as suítes verdes.

## 4. Integração e relatório

1. Junte os relatórios, elimine duplicados e confirme cada achado reproduzindo o teste.
2. Corrija em ordem de gravidade; cada correção com o teste do agente passando e as suítes completas
   verdes (`pnpm typecheck && pnpm test`, com Postgres).
3. Escreva `docs/security/auditoria-AAAA-MM-DD.md` (achados, provas, correções, o que foi verificado e
   está correto, riscos aceitos) e atualize o índice em `docs/security/README.md`.
4. Não declare "seguro" sem a evidência acima: diga o que foi provado e o que não pôde ser testado
   (por exemplo, o servidor real antes de publicado).
