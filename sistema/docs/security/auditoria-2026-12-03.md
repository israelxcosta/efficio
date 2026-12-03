# Auditoria de segurança — v2026.12.7 (03/12/2026)

Pedido do dono antes de publicar a v2026.12.7 (painel de e-mails): auditoria do zero de todo o código e
do sistema com as skills `auditoria-seguranca`, `security-auditor`, `backend-specialist`,
`security-review`, `find-skills` e o método `superpowers` (agentes em paralelo).

## Como foi feita

**Varreduras automáticas:**

| Verificação | Resultado |
|---|---|
| `pnpm audit --prod` | 0 vulnerabilidades |
| semgrep (`docs/security/sast-rules/semgrep-efficio.yml`) | 19 ocorrências, todas já triadas como falso positivo (constantes em `sql.raw`, redirecionamentos para destinos fixos, testes); nenhuma nova |
| Segredos rastreados (`git ls-files` + padrões de chave) | nenhum |
| Credenciais do demo no build de produção | ausentes |
| `shellcheck -S style` nos scripts do deploy | limpo (também depois da mudança no `backup.sh`) |
| `find-skills` | as skills de fora com muitas instalações são de Firebase/Supabase; nenhuma instalada |

**7 agentes em paralelo**, cada um com o próprio banco e o próprio arquivo de teste:
- login (`security-audit-login.test.ts`);
- permissões e isolamento (`security-audit-authz.test.ts`);
- banco, cifra e LGPD (`security-audit-dados.test.ts`, `dados-lgpd-2026-12-03.md`);
- navegador (`security-audit-web.test.tsx`, `security-audit-html.test.ts`);
- servidor e cadeia de suprimentos (`security-audit-producao.test.ts`);
- teste de invasão com a API rodando (`pentest-scripts/2026-12-03-email-log.mjs`);
- revisão de todo o código desde `bfe41d6` (`security-audit-review.test.ts`, papel `backend-specialist` + `security-review`).

O relatório de permissões está em `authz-tenancy-2026-12-03.md`.

## Achados e correções

Todos foram reproduzidos. Cada correção tem teste: o teste do agente passou a ser de regressão.

| # | Gravidade | Achado | Correção |
|---|---|---|---|
| C1 | **Crítica** | A v2026.12.7 entregue não subia. Em `workspaces/routes.ts`, os esquemas do registro de e-mails eram importados de `zod` em vez de `@effinance/shared`. O Node parava com `SyntaxError` e o build do demo falhava. Os testes passavam porque o vitest troca o import por `undefined`, e as rotas ficavam sem validação. O typecheck acusava o erro, mas `pnpm -s typecheck \| head` escondia a saída e o código de saída. | Import corrigido. As rotas validam de novo: `?day=2026-02-30`, `pageSize` acima de 100 e `:id` inválido dão 400. **O roteiro passou a exigir subir a API compilada** (§ "Lições"). O pacote 12.7 anterior foi descartado e nunca chegou a ser instalado. |
| M-R1 | Média | O mesmo e-mail saía duas vezes quando "Reenviar" e o timer de 60 s (ou dois "Reenviar") rodavam juntos. | `retryDue` reserva cada linha de forma atômica: `UPDATE … status='sending' WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`. |
| M-R2 | Média | Um e-mail na fila em memória, perdido num reinício, ficava "enviando" para sempre: nunca era refeito nem contado como falha. | `recoverStale`: linhas `sending` com mais de 15 min, fora do processo, voltam à fila (se o conteúdo foi guardado) ou viram falha. No desligamento, a API espera até 10 s pela fila. |
| M-R3 / L5 | Média | As entregas esperavam a fila de e-mails dentro da transação, e o registro pedia outra conexão do mesmo pool. Cerca de 10 entregas simultâneas travavam a API inteira, login incluído. | O registro de e-mails tem pool próprio (2 conexões). Prioridade: o que alguém espera na tela passa à frente do lote e desiste em 20 s (abaixo do limite de 30 s da transação). Fila com teto de 5.000. |
| L4 | Média | O e-mail de redefinição de senha ficava atrás de entregas em massa (atrasava ou vencia). | Fila própria para segurança, à frente de tudo, e reserva no limite diário. |
| E1 / F2 | Média | O limite diário do Google (2.000 em 24 h, para a conta inteira) só aparecia na tela. Um membro esgotava a conta e parava a redefinição de senha de todos. | O `OutboxMailer` aplica o limite. A rotina para em 90%: o e-mail diário espera 2 h, a entrega falha com a mensagem na tela. O resto fica para convites, avisos e segurança. `MAIL_DAILY_LIMIT` foi para o compose e o `.env.example`. |
| A-M1 | Média | "Enviados hoje" contava o servidor inteiro. Com isso, o dono de um escritório descobria se um e-mail tem conta (pelo "esqueci a senha") e via o volume dos outros. | A contagem passou a ser só do escritório. A cota da conta aparece apenas como "perto do limite" (`accountNearLimit`). |
| D2 | Média | A política de privacidade não citava o registro de e-mails e dizia que só a BrasilAPI recebe o CNPJ. | Política (§3, §5, §8) e ROPA atualizados: registro de e-mails, CNPJá, ReceitaWS, ViaCEP, IBGE e prazos de 90 e 7 dias. |
| E6 | Média | Os guias não pediam verificação em duas etapas no Cloudflare nem no admin.google.com. | Guias e checklist atualizados. |
| B1 / R4 / A-M2 | Baixa | "Concluir com envio" na tarefa de outra pessoa mandava o e-mail ao cliente antes do 403, com um link morto. | A tarefa é concluída antes do envio. |
| B2 | Baixa | A nova tentativa do e-mail diário chegava a quem saiu do escritório ou desligou o e-mail. | `stillWanted` confere o membro antes de reenviar. |
| B3 | Baixa | Uma falha ao registrar "enviado" era tratada como falha de envio (o e-mail saía de novo). | Erro de envio e erro de registro separados. |
| D3 | Baixa | O banco aceitava texto claro no `email_log` de um escritório. | Migração 0040: CHECK de texto cifrado e "sem conteúdo quando não há escritório". |
| F3 | Baixa | "Reenviar" não tinha limite de taxa próprio. | 10 por minuto. |
| F4 | Baixa | Uma data impossível em `?day=` dava 500. | `isoDateSchema` (data de calendário real). |
| — | Baixa | O SMTP reduzia o erro a "código 421", e o erro de cota (4.7.28) esperava só 10 min. | O SMTP guarda o código estendido (`4.7.28`, `5.4.5`), e a cota espera 2 h. |
| — | Baixa | Assunto em claro em e-mails sem escritório. | Só os assuntos fixos de segurança ficam em claro; os demais viram "E-mail do sistema". |
| E2 | Baixa | `MAIL_DAILY_LIMIT` não chegava à API. | Incluído no compose. |
| E4 | Baixa | O backup das 02:30 durante o `atualizar.sh` rodava o `migrate` da imagem nova. | `backup.sh` usa a mesma trava (`flock`) do `atualizar.sh`. |
| E7 / E10 | Baixa | O guia curto mandava usar o DNS do registro.br com SPF `~all` e DMARC `quarantine`. O roteiro de voltar versão só servia para git. | Guias apontam para o Cloudflare e `infra-dns-email.md`, e há um passo de voltar versão por ZIP. |

## Depois da auditoria (mesmo dia)

**Falhas causadas pelas correções e já resolvidas** (vistas na suíte completa):
- A conferência do limite diário consultava o banco antes de entregar a mensagem, e o e-mail de
  redefinição de senha passou a sair depois da resposta. Agora ela usa a contagem guardada, recontada
  em segundo plano a cada minuto, e não atrasa nenhum envio.
- O teste do limite diário (E1) pegava linhas de outros arquivos de teste. Agora começa com o registro vazio.

**Erro relatado pelo dono, corrigido:** a pessoa removida da equipe e convidada de novo não conseguia
voltar. A conta dela continuava existindo, então:
- "Criar conta" dizia "e-mail em uso";
- "Entrar" era recusado como senha errada, já que ela não está em nenhum espaço. Essa recusa é a proteção A6.

Correção:
- a página do convite reconhece a conta (`hasAccount`) e mostra só "Entrar" e "Esqueci minha senha";
- entrar a partir da página do convite, com um convite válido para aquele e-mail, aceita o convite antes da 2ª etapa;
- sem convite, a pessoa removida continua barrada;
- convite já usado abre com "Você já faz parte".

O e-mail de convite passou a ser em HTML, no visual dos outros e-mails. Teste: `invite-again.test.ts`
(inclui convite de outra pessoa e login sem convite, que continuam recusados).

## Riscos aceitos e pendências

**Do dono, no painel do Cloudflare** (E8, Baixa): tirar o `pct=50` do DMARC e criar o registro CAA
`0 issue "letsencrypt.org"`. Instruções em `docs/infra-dns-email.md`. O teste fica como falha esperada até a mudança.

**Pendente (E9, Baixa):** gerar o SBOM de novo com o cdxgen. A geração foi bloqueada pela permissão do
ambiente desta auditoria. `pnpm audit` está limpo, e o lockfile tem react-router 8.5.3.

**Aceitos:**
- E5: o contêiner `migrate` recebe variáveis que não usa (igual ao P7). Ele fica parado e sem portas.
- Cota compartilhada sem teto por escritório: hoje há um escritório por servidor, e o limite de 90% protege a reserva de segurança.
- Com vários destinatários numa entrega, se o 2º envio falhar, o 1º já saiu. Raro, e o erro aparece na tela.

## Verificado e correto
- **Permissões e isolamento:**
  - todas as 280 rotas, fora as públicas, exigem sessão;
  - o registro de e-mails de outro escritório dá 422 e não aparece na lista;
  - Sócio, Administrador e Colaborador recebem 403;
  - as rotas novas com id não alcançam outro escritório.
- **Banco:**
  - RLS com ENABLE + FORCE em toda tabela de escritório (e as 7 tabelas de identidade documentadas);
  - sem SUPERUSER nem BYPASSRLS;
  - grants do `email_log` iguais nos três lugares;
  - cascata ao excluir o escritório.
- **HTML dos e-mails:** pendências diárias e entregas escapam todo texto digitado (testado com `<img onerror>`, `<script>`, `javascript:`). A aba E-mails mostra tudo como texto.
- **Login:**
  - o reset de senha não grava token nem link (endereço mascarado);
  - "esqueci a senha" continua com tempo constante e limites por conta e por IP;
  - as 20 regressões anteriores passam.
- **Servidor:** Dockerfiles, compose, Caddy, SMTP com TLS verificado, dependências fixadas, backups (sem mudança, testes verdes).

## Evidência final (código do pacote v2026.12.8)
- `pnpm -r typecheck`: código de saída 0.
- **API, suíte completa:** 97 arquivos, 908 testes passando. As 4 falhas esperadas são documentadas: a antiga de dados e E5, E8 e E9. Há 1 teste pulado (shellcheck).
- **Web:** 92 arquivos, 947 testes. Build de produção e build do demo: OK.
- **Testes dos agentes:**
  - login: 25 de 25;
  - permissões: 32 de 32;
  - dados: 33, mais 1 falha esperada;
  - servidor: 83, mais 3 falhas esperadas;
  - HTML: 5 de 5;
  - revisão: 5 de 5;
  - registro de e-mails: 9 de 9;
  - convite de novo: 2 de 2.
- **API compilada (`tsup`) iniciada com `node dist/server.js` num banco novo:**
  - migrações 0000–0040 aplicadas;
  - `/api/health/ready` responde `ok`;
  - nenhum erro nem aviso de schema no log.
- **Varreduras:** `pnpm audit --prod` com 0 vulnerabilidades; semgrep só com falsos positivos já triados; nenhum segredo; `shellcheck` limpo.

**Não testado aqui:** o servidor real e o Google de verdade. A lista do que conferir no servidor está no
relatório do agente de produção, reproduzida no guia (`deploy-hostinger.md`, checklist).

## Lições (incorporadas ao roteiro `auditoria-seguranca`)
1. Rodar `pnpm -r typecheck` sem `-s` e conferir o código de saída (`-s` esconde os erros dos pacotes).
2. Antes de entregar uma versão, compilar a API e subir o servidor (`node dist/server.js` contra um
   banco descartável) e o build do demo. Os testes com vitest não pegam import inexistente.
3. Os agentes nunca dão `git checkout`/`stash` em arquivo de produção. Para comparar com o HEAD, usam
   `git show HEAD:<arquivo>` ou um worktree separado.
