# Auditoria de segurança completa — 30/11 a 01/12/2026

Roteiro: skill `.claude/skills/auditoria-seguranca`. Foram 6 agentes em paralelo, cada um com banco e
arquivo de teste próprios, mais as varreduras automáticas. Todo achado tem um teste que falhava antes da
correção e hoje passa. Esses testes ficam como regressão.

## Resultado

| Domínio | Agente | Crítica | Alta | Média | Baixa | Teste |
|---|---|---|---|---|---|---|
| Login, 2FA, sessões, reset | security-auth-login | 0 | 0 | 3 | 3 | `apps/api/test/security-audit-login.test.ts` |
| Permissões e isolamento | security-authz-tenancy | 0 | 0 | 0 | 2 | `apps/api/test/security-audit-authz.test.ts` |
| Dados em repouso e LGPD | security-postgres-sql + privacy-lgpd | 0 | 0 | 2 | 4 | `apps/api/test/security-audit-dados.test.ts` |
| Navegador | security-react-web | 0 | 0 | 0 | 3 | `apps/web/src/features/security-audit-web.test.tsx` |
| Servidor e cadeia de suprimentos | security-producao-vps + infra | 0 | 0 | 2 | 8 | `apps/api/test/security-audit-producao.test.ts` |
| Teste de invasão (API rodando) | security-pentest-dast | 0 | 0 | 1 | 1 | `docs/security/pentest-scripts/2026-11-30-*` (344 verificações) |

**Nenhum achado crítico ou alto.** Todos os médios foram corrigidos. Dos baixos, só um ficou como risco
aceito (D3).

Varreduras de 30/11:
- `pnpm audit --prod`: 0 vulnerabilidades.
- semgrep com as regras do projeto: só os falsos positivos já triados.
- Segredos no git: 0.
- Build de produção: sem as credenciais do demo.
- `shellcheck -S style`: limpo.

## Achados e correções

### Login (security-auth-login)

| # | Achado | Grav. | Correção |
|---|---|---|---|
| A1 | Com 2FA, a reautenticação só por senha (desligar 2FA) carimbava a sessão; em seguida dava para gerar códigos de recuperação sem o TOTP | Média | Só a verificação completa carimba a sessão (`auth/step-up.ts`) |
| A2 | Orçamentos de tentativas por conta não eram atômicos: uma rajada paralela (vários IPs) testava 60 senhas ou 40 códigos | Média | Uma tentativa por vez por conta, com `pg_try_advisory_xact_lock`; a segunda simultânea recebe 429 (`lib/attempt-lock.ts`, usada no login, no 2FA e na reautenticação) |
| A3 | Senhas comuns que cabem na regra eram aceitas (`senha123456`, `qwerty123456`) | Média | Lista de palavras e padrões de teclado (`shared/utils/common-passwords.ts`) no cadastro, troca e redefinição |
| A4 | Troca de senha, redefinição e 2FA desligado não avisavam o titular | Baixa | E-mail de aviso com data e hora e o link de redefinir (`auth/routes.ts`) |
| A5 | Sessão durava 90 dias, com refresh de 30 dias | Baixa | Sem uso por 24 h, pede login de novo; no máximo 7 dias por login (`auth/sessions.ts`) |
| A6 | O login confirmava a senha de um membro removido (mensagem diferente) | Baixa | Mesma resposta da senha errada, antes do desafio de 2FA |

### Permissões (security-authz-tenancy)

| # | Achado | Grav. | Correção |
|---|---|---|---|
| Z1 | 11 UPDATE/DELETE financeiros filtravam só pelo `id`; dependiam só do RLS | Baixa | `workspace_id` em todos (contas, categorias, cartões, metas, clientes, honorários, transferências) |
| Z2 | Um membro gravava `requestChannel: 'portal'`, o que forjava "pedido pelo cliente" | Baixa | `portal` reservado ao portal futuro (`MEMBER_REQUEST_CHANNELS`); membro recebe 400 |

Verificado e correto, com teste:
- Cerca de 100 rotas e 31 corpos com ids de outro escritório: nenhum vazamento nem 5xx.
- 50 listagens com 11 filtros cruzados: nenhuma traz dado de outro escritório.
- 52 funções devolvem 403 sem a chave.
- Campos protegidos (autoria, conclusão, `workspaceId`) são descartados.

### Dados e LGPD (security-postgres-sql + security-privacy-lgpd)

| # | Achado | Grav. | Correção |
|---|---|---|---|
| D1 | Cliente inativado continuava com senhas de portais e CPF do responsável, mesmo anos depois | Média | Inativado por transferência de contabilidade: os acessos são apagados na hora. Passados 5 anos de inativo (prazo fiscal), a rotina diária apaga acessos, CPF, e-mail e telefone do responsável (`purgeInactiveClientData`) |
| D2 | Excluir cliente não deixava registro, e uma restauração de backup o trazia de volta | Média | Auditoria `client.deleted` (só o id). O `restaurar.sh` refaz no banco restaurado as exclusões posteriores ao backup |
| D3 | O AAD da cifra não amarra o valor à linha: quem escreve direto no banco copia a senha de um cliente para outro do mesmo escritório | Baixa | **Risco aceito**: exige escrita direta no banco; a correção pede uma cifra v2 com recifragem total. Teste `it.fails` acusa quando for corrigido |
| D4 | CHECKs de texto cifrado das tarefas (0013) nunca eram validados | Baixa | Em `DEFERRED_CHECKS` (validados no `migrate`) |
| D5 | `users.mfa_secret_enc` aceitava a semente do 2FA em texto claro | Baixa | Migração 0030: CHECK do formato cifrado |
| D6 | A exportação LGPD não trazia os reajustes de honorários | Baixa | `feeAdjustments` (com itens) na exportação |

### Navegador (security-react-web)

| # | Achado | Grav. | Correção |
|---|---|---|---|
| W1 | O título da aba do onboarding público trazia o CPF da razão social de MEI (histórico, nome do PDF) | Baixa | Título sem o CPF (`displayCompanyName`) |
| W2 | `?fatura=` e `/relatorios/cliente/:id` iam direto para o caminho da API (`2026-11%2Fpay`) | Baixa | Só `AAAA-MM` e uuid chegam à API |

Informativos, não corrigidos:
- A CSP permite `worker-src blob:` sem uso.
- A marca d'água do contrato não passa por `safeImageSrc`; a API já valida a imagem.

### Servidor de produção (security-producao-vps + security-infra-supply-chain)

| # | Achado | Grav. | Correção |
|---|---|---|---|
| M1 | Docker Engine, containerd e runc fora das atualizações automáticas; o guia dizia o contrário | Média | Origem Docker no unattended-upgrades; guia corrigido (pacote novo ao menos 1×/mês) |
| M2 | Chave SSH criada sem frase-senha ("Enter em tudo") | Média | Guias mandam criar a frase-senha e usar o ssh-agent do Windows |
| B1 | SSH sem restrição de algoritmos | Baixa | Kex/Ciphers/MACs modernos; `install.sh` confere com `sshd -T` |
| B2 | Log do PostgreSQL gravava parâmetros (dados pessoais) de consultas lentas | Baixa | `log_parameter_max_length=0` |
| B3 | Senhas do banco na linha de comando do psql na primeira subida | Baixa | `\getenv` dentro do SQL |
| B4 | Erros 5xx do Caddy saíam sem o filtro (token na URL, IP inteiro, User-Agent) | Baixa | Mesmo filtro no log padrão; o build da imagem roda `caddy validate` (configuração inválida não chega ao ar) |
| B5 | Sem limite de CPU (1 vCPU dividida com o SSH) | Baixa | `cpus` em db, api e caddy |
| B6 | Portas também em IPv6: a API veria o gateway do Docker no lugar do IP real | Baixa | Portas só em IPv4 (o guia não cria AAAA) |
| B7 | Sem procedimento para trocar segredos; o rclone pode apagar as cópias do Drive | Baixa | Guia 9.5 "Trocar senhas e chaves"; conta Google só para backups e backups do painel Hostinger como camada fora do servidor |
| B8 | Guia curto: atualização sem `efficio@`, sem DMARC, sem SHA-256 do pacote | Baixa | Guia corrigido (SPF/DKIM/DMARC, `Get-FileHash`, `scp efficio@`) |

O checklist de verificação do servidor no ar está no relatório do agente e na seção 12 do
`deploy-hostinger.md`.

### Teste de invasão (security-pentest-dast)

API em modo produção (porta própria, 2FA obrigatório, cadastro fechado, e-mail real para uma caixa de
teste), dois escritórios e quatro papéis. Foram 344 verificações.

| # | Achado | Grav. | Correção |
|---|---|---|---|
| M-1 | Com o cadastro fechado, um Colaborador criava espaço próprio e mandava convites pela caixa do escritório (phishing com SPF/DKIM válidos); removido, continuava com sessão | Média | Com o cadastro fechado, só quem já é proprietário cria outro espaço (403 para os demais). Removido sem outro espaço, perde as sessões na hora |
| L-1 | O filtro de executáveis em ZIP era contornável (`evil.exe.`, `evil.exe `, ZIP dentro de ZIP, `.7z`/`.rar`) | Baixa | Nome normalizado (pontos e espaços finais) e compactados dentro do ZIP recusados |
| I-4 | O nome do espaço aceitava CR/LF (o assunto já era saneado) | Info | Recusado no esquema |
| I-1 | Logo PNG poliglota aceito | Info | Sem mudança: sai como data URL em `<img>` (já aceito em 20/11, P-4) |
| I-2 | Conciliação fora da trilha de auditoria | Info | Sem mudança (igual aos demais lançamentos) |
| I-3 | Quem tem a senha bloqueia o 2FA do dono por 15 min (orçamento de falhas) | Info | Escolha de desenho, documentada |

PDF com JavaScript (parte do L-1) fica como risco aceito. O JavaScript pode vir comprimido (a busca por
`/JS` seria fácil de contornar), formulários oficiais às vezes usam JavaScript, e o download já sai
como anexo, com `nosniff` e CSP `sandbox`.

Resistiu:
- **BOLA**: 99 rotas e 20 referências cruzadas.
- **BFLA e mass assignment**: 23 rotas.
- **Login e sessão**: sem enumeração (tempos iguais), JWT `none`/HS512/alterado recusados, rotação
  com detecção de reuso, P-1 de 20/11 continua corrigido.
- **Injeção**: SQLi (scripts próprios e sqlmap), CSV, CRLF e Host header.
- **Consumo de recursos**: paginação, horizontes, corpo de 2 MB, JSON com 500 mil níveis.
- **Rotas públicas** e **CORS/CSRF**.
- **Funções novas**: conciliação, Recebimentos e sincronização de tarefas.

## Riscos aceitos e o que não pôde ser testado

- **D3** (acima) e **PDF com JavaScript** (teste de invasão, L-1).
- **Senhas do banco no `docker inspect` do contêiner db**: usadas só na primeira subida. Quem lê o
  inspect já é root no servidor.
- **Chave mestra no mesmo disco do servidor** (modelo escolhido para a Hostinger): os snapshots da
  Hostinger contêm tudo. Por isso a verificação em duas etapas na conta Hostinger é obrigatória.
- **Não testado aqui**: o servidor real (TLS, firewall, SSH, cabeçalhos no ar) e o próprio Caddy
  rodando (o binário não pôde ser baixado neste ambiente; o `caddy validate` no build cobre a sintaxe).
  Depois de publicar, rode o checklist da seção 12 do guia e confira nota A em ssllabs.com e
  securityheaders.com.
- **Nenhum sistema é "impenetrável"**: o que esta auditoria prova é que os ataques testados (força
  bruta, sessão, 2FA, isolamento entre escritórios, injeção, XSS, desvio de caminho, configuração do
  servidor) estão barrados, com teste automático que acusa uma regressão.
