# Auditoria de segurança — 02/12/2026 (versão v2026.12.3)

Escopo: tudo o que mudou desde a v2026.12.2 (commit `74b060a`):
- membros (Sócio, convite com módulos, só o proprietário gerencia);
- e-mail diário de pendências;
- entregas ao cliente (link público `/d/<token>`, e-mail HTML, WhatsApp, modelos);
- Google Drive do escritório (OAuth);
- backup a cada 4 horas;
- migrações 0031–0035.

Roteiro: `.claude/skills/auditoria-seguranca`. Primeiro as varreduras automáticas. Depois 6 agentes em paralelo, cada um com banco e arquivo de teste próprios:
- `security-auth-login`;
- `security-authz-tenancy`;
- `security-postgres-sql` + `security-privacy-lgpd`;
- `security-react-web`;
- `security-producao-vps` + `security-infra-supply-chain`;
- `security-pentest-dast`, com a API rodando em modo produção.

## Resultado

**0 crítico, 0 alto.** Os médios e os baixos foram **todos corrigidos**, cada um com teste de regressão (`CORRIGIDO …` nos arquivos `security-audit-*.test.ts`). Continua aceito apenas o D3, um risco já aceito em 30/11.

Suítes completas verdes:
- API: 838 testes;
- web: 945 testes;
- typecheck limpo.

## Varreduras automáticas

| Verificação | Resultado |
|---|---|
| `pnpm audit --prod` | Nenhuma vulnerabilidade |
| gitleaks (209 commits + cópia de trabalho) | Nenhum segredo. O token falso dos testes novos foi liberado por valor em `.gitleaks.toml` |
| shellcheck `-S style` (deploy) | Limpo |
| Credenciais do demo no build de produção | Ausentes |
| semgrep (regras do projeto) | 3 ocorrências novas, triadas abaixo; o resto é a triagem de `sast-sca-2026-11-19.md` |

Triagem do semgrep:
- `drive/provider.ts`, regra `fetch` dinâmico: os endereços são fixos do Google. **Falso positivo.**
- `drive/routes.ts`, regra `redirect`: o destino é sempre `APP_URL/configuracoes?...`. **Falso positivo.**
- `drive-card.tsx`, regra `location.assign`: agora só navega para `https://accounts.google.com` (W4). **Mitigado.**

## Achados e correções

| # | Gravidade | Achado | Correção |
|---|---|---|---|
| L1 / M2 (authz) / M-2 (pentest) | Média | O `state` do OAuth do Drive podia ser reusado em até 10 min, com o `code` de outra conta Google, e trocava a conta conectada. | O `state` leva o hash de um segredo guardado no cookie `efficio_drive_oauth` (HttpOnly, SameSite=Lax, `Path=/api/public/drive`, 10 min), que o callback confere e apaga. Um `state` emitido antes da conexão atual é recusado (uso único). |
| L2 | Média | OAuth CSRF: o link de consentimento de um atacante ligava o Google da vítima ao espaço dele. | A mesma amarração ao navegador de quem pediu (o cookie). |
| B1 (authz) | Baixa | `state` assinado com o próprio `JWT_SECRET`. | Chave própria: `HMAC(JWT_SECRET, "efficio:drive-oauth-state:v1")`. |
| L3 | Baixa | Módulos liberados no convite não iam para a auditoria. | `member.invited` grava `overrides`; `member.joined` grava a função e os ajustes. |
| W3 / P1 / M1 (authz) | Média | O log de acesso do Caddy gravava o token de `/d/<token>` e de `/api/public/deliveries/<token>`. | A regex do log do site (`Caddyfile`, segundo bloco) passou a mascarar `d` e `api/public/deliveries`. |
| W3b / P2 / M-1 (pentest) | Média | O log da API (pino) gravava o token das entregas. | `sanitizeUrl` mascara `/public/deliveries/<token>`. |
| W4 | Baixa | URLs vindas da API iam direto para a navegação. | `allowedUrl`: só `https:` e host exato (`wa.me`, `chat.whatsapp.com`, `accounts.google.com`). |
| M1 (dados) | Média | O protocolo dos envios (IP truncado, aparelho) não tinha prazo de guarda. | O job diário apaga os eventos de links vencidos há mais de 12 meses e as entregas com mais de 5 anos (`purgeExpiredDeliveries`). |
| M2 (dados) | Média | A política de privacidade não citava o Drive dos anexos e o protocolo, e afirmava que o Drive só recebe arquivos cifrados. | Política atualizada (02/12/2026): Drive do escritório (anexos sem a cifra do sistema, pastas com o nome do cliente), transferência internacional, protocolo dos envios, prazos, eliminação também no Drive. |
| B1 (dados) | Baixa | Excluir o espaço ou a conta não revogava o acesso do Drive no Google. | `prepareWorkspaceDeletion` revoga o acesso (melhor esforço). |
| B-1 (pentest) | Baixa | Quem tem o link podia lotar o protocolo (teto de 1000) e apagar a prova do download. | Acima do teto ainda se grava a primeira abertura e o primeiro download de cada arquivo, e a lista sempre mostra esses primeiros. |
| P3 | Média | Uma falha na cópia externa (rclone) ficava escondida: os backups seguintes do dia mandavam "ok" ao monitor. | A cópia é marcada só quando dá certo (`diarios/.remoto-<data>`); enquanto não sai, cada backup tenta de novo e não manda "ok". |
| P4 | Baixa | Dois backups no mesmo minuto corrompiam o arquivo já conferido. | `flock` no fd 8 e arquivo temporário único (`mktemp`). |
| P5 | Baixa | O backup antes da atualização rodava o `migrate` da imagem nova com a API antiga no ar. | `backup.sh --antes-de-atualizar`: sem `migrate` e sem rclone. |
| P6 | Baixa | 40 cópias cheias poderiam encher o disco do KVM 1. | Diário e semanal viram links do mesmo arquivo (`ln`); o backup aborta sem folga de 2× o último (mínimo 2 GB). |
| P7 | Baixa | O contêiner `migrate` recebia `GOOGLE_CLIENT_SECRET`. | O compose zera as variáveis do Google no `migrate`. |

## Verificado e correto (com teste)

- **Membros:**
  - `members` nunca chega a quem não é dono: nem por convite, nem por ajuste, nem por linha antiga no banco;
  - Sócio, Administrador e Colaborador recebem 403 em convites, permissões, e-mail diário, Drive, auditoria e exportação;
  - campos extras no corpo das requisições são ignorados.
- **Convites:**
  - outro e-mail, convite reusado, revogado ou expirado, ou membro removido: recusado;
  - sem injeção de cabeçalho por nome, assunto ou Reply-To.
- **Entregas (outro escritório e outra tarefa):**
  - tarefa, anexo ou entrega de outro escritório: 404 ou 422;
  - anexo de outra tarefa: 422;
  - destinatário, validade e token do corpo são ignorados, e o e-mail vai só ao endereço do cadastro.
- **Entregas (página pública):**
  - mesma resposta e mesmo tempo para token desconhecido, expirado ou revogado;
  - cabeçalhos `no-store`, `noindex`, `nosniff`, `sandbox` e `no-referrer`;
  - limite de 30/min por IP;
  - nomes de arquivo higienizados.
- **E-mail HTML:** escapa todos os campos, sem atributos ou links montados com dados; o assunto fica numa linha só.
- **Banco:**
  - RLS com FORCE nas 5 tabelas novas; a política pública mostra só a linha ativa daquele hash e não abre outras tabelas;
  - destinatário, grupo do WhatsApp e token do Google gravados cifrados;
  - a exportação não traz `tokenHash` nem refresh token;
  - os nomes viram "Usuário excluído" quando a conta é excluída.
- **Servidor:**
  - backups 0600 dentro de pastas 0700;
  - agendadores com travas separadas (03:00 e 08:00);
  - a API sai para o Google pela rede `borda`, e o banco continua só na rede `interna`;
  - nenhuma dependência nova.

## Riscos aceitos e o que não pôde ser testado

- **D3:** risco aceito na auditoria de 30/11, sem mudança.
- **Revogar o link:** qualquer membro que trabalha na tarefa pode revogar (comportamento pretendido).
- **E-mail em massa:** até 30 entregas por minuto, por membro, ao e-mail do cliente (spam interno). Aceito.
- **Não testado contra o Google real:** sem acesso de rede daqui, testado com o provedor falso. Também não testado no servidor real antes da publicação.

Testes da auditoria:
- `apps/api/test/security-audit-{login,authz,dados,producao,web-email}.test.ts`;
- `apps/web/src/features/security-audit-web.test.tsx`;
- `apps/api/test/{deliveries,drive}.test.ts`;
- `docs/security/pentest-scripts/2026-12-02-*.mjs`.
