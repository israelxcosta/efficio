# Auditoria de segurança do zero: 13–14/12/2026 (v2026.12.15)

Pedido do dono: análise completa **do zero**, sem aproveitar as anteriores, com agentes por linguagem e
camada, skills de invasão e teste de vazamento de dados.

## Método

- **Varreduras:** `pnpm audit --prod` (0 vulnerabilidades); semgrep com as regras do projeto e as do
  registro público (TypeScript, Node, React, segredos, JWT, SQL): 43 resultados, **todos falsos
  positivos** (triados um a um no relatório do agente de API); nenhum segredo no git.
- **Skills de referência (lidas, não instaladas):** `getsentry/skills@security-review` (OWASP) e
  `usestrix@web-app-penetration-testing`.
- **8 agentes em paralelo**, cada um com banco de teste próprio e sem mexer no código de produção:
  login/MFA, autorização e isolamento entre escritórios, dados em repouso/LGPD, navegador, API Node,
  servidor de produção e cadeia de suprimentos, teste de invasão com a API rodando (vazamento) e modelo
  de ameaças com abuso de lógica de negócio.
- Cada achado tem teste de regressão: `apps/api/test/security-audit-2026-12-13-*.test.ts` e
  `apps/web/src/features/security-audit-2026-12-13-web.test.tsx`. Provas do teste de invasão em
  `docs/security/pentest-scripts/2026-12-13-*.mjs`.

## Resultado

**0 crítico. 1 alto (servidor), corrigido. Nenhum vazamento entre escritórios** (122 chamadas IDOR de um
escritório contra os ids de outro, todas negadas); nenhum dado pessoal em texto claro no banco; RLS
(ENABLE + FORCE) nas 50 tabelas de escritório.

| ID | Gravidade | Achado | Situação |
|---|---|---|---|
| P1 | Alta | `backup.sh`: a conferência (`pg_restore --list`) fechava o cano antes do fim e o backup de um banco com anexos falhava, sem gravar nada | Corrigido: a conferência esvazia o cano; aviso `OnFailure` + marcador `/opt/efficio/BACKUP_FALHOU` |
| N1 | Média | Importação de clientes: cabeçalho com 150 mil colunas travava a API por 13–19 s | Corrigido: no máximo 200 colunas; 10 importações por minuto |
| L1 | Média | `POST /auth/mfa/enable` conferia a senha sem limite por conta (oráculo de senha) | Corrigido: mesmo orçamento da re-autenticação (10 erradas em 15 min → 429, cada falha auditada) |
| L2 | Média | Senhas vazadas com leetspeak (`P@ssw0rd2024`) passavam na política | Corrigido: leetspeak lido como letras e ~80 palavras novas (lista e nomes comuns) |
| L3 | Média | scrypt N=2^14, abaixo do mínimo OWASP | **Decisão do dono** (memória do VPS a cada login) |
| AUTHZ-01 | Média | Colaborador sem vínculo com a tarefa enviava os arquivos dela ao cliente e revogava o link de outra pessoa | Corrigido: enviar exige poder editar a tarefa; revogar, ter criado o envio ou editar a tarefa |
| DADOS-01 | Média | CEP consultado ia inteiro para o log | Corrigido: mascarado como o CNPJ |
| P2 | Média | Log do Caddy gravava o nome do arquivo baixado (`Content-Disposition`) | Corrigido |
| P3 | Média | O servidor podia apagar a cópia de backup de fora (`rclone delete`) | Corrigido no script; **ação do dono**: chave do rclone só de gravação e retenção pelo provedor |
| L-01 | Média | Colaborador cobra cliente **inativo** criando tarefa já concluída | **Decisão do dono** |
| L-02 | Média | Tarefa cancelada ou excluída mantinha a cobrança em aberto | Corrigido: a cobrança não recebida sai junto (recebida fica) |
| L-03 | Média | Colaborador sem acesso ao financeiro gera contas a receber em lote | **Decisão do dono** |
| N2 / L-05 | Baixa | Importação devolvia o SQL e ids internos na mensagem de erro | Corrigido |
| L-04 | Baixa | "+ Empregados" sem teto (taxa × quantidade) | Corrigido: 422 acima do teto de um lançamento |
| L-06 | Baixa | Anexo do Simples em cliente fora do Simples dava 500 | Corrigido: 422 |
| L-07 | Baixa | Limite de 50 documentos por cliente furado com envios simultâneos | Corrigido: trava por cliente |
| DADOS-02 | Baixa | Exportação levava o índice cego do nome do responsável | Corrigido |
| DADOS-03 | Baixa | Comentário e `docs/api.md` prometiam crypto-shredding que não alcança os backups | Corrigido o texto (backups até expirarem) |
| P4 | Baixa | Log do Caddy gravava o CNPJ consultado | Corrigido |
| P5 | Baixa | Monitor do backup desligado por padrão | Corrigido (`OnFailure`); **ação do dono**: `BACKUP_PING_URL` |
| P6 | Baixa | O pacote levava testes, `.claude` e os relatórios de segurança | Corrigido (`export-ignore`) |
| P7 | Baixa | `tini` sem versão fixada na imagem da API | Aceito (pacote assinado do Alpine) |
| W13-1 | Baixa | CSV da API sem aspas em célula com vírgula (fórmula ao abrir com `,`) | Corrigido: aspas e apóstrofo também depois de `,`/`;` |
| W13-2 | Baixa | Sem `errorElement`: erro mostrava mensagem e pilha em inglês | Corrigido: tela "Algo deu errado" com Recarregar |
| W13-3 | Baixa | Gerir série recorrente: a tela exige `page.recurring`, a API só `registry` | **Decisão do dono** |
| P-01 | Baixa | Enumeração de contas no cadastro público | Aceito: o cadastro público fica desligado em produção |

## Ações do dono

1. Instalar a unidade nova do systemd (`efficio-backup-falhou.service`): o `atualizar.sh` mostra o comando.
2. Remoto do rclone só com permissão de gravar, e retenção (ciclo de vida) no provedor (P3).
3. Preencher `BACKUP_PING_URL` (healthchecks.io) (P5).
4. Rodar no servidor as conferências por ssh da seção "Conferir no servidor real" do relatório de produção.
5. Decidir: L-01, L-03, L3 (custo do scrypt) e W13-3.
