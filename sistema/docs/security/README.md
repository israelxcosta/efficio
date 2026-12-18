# Segurança — auditoria de 19–20/11/2026

> **Atualização de 18/12/2026:** `auditoria-2026-12-15.md` — auditoria rígida e focada nos dados bancários
> (cobrança Bradesco): 0 crítico, 3 altos e 11 médios, todos corrigidos (v2026.12.26).
>
> **Atualização de 14/12/2026:** `auditoria-2026-12-13.md` auditou do zero (8 agentes + varreduras +
> teste de invasão). 0 crítico, 1 alto (backup que falhava com anexos no banco), corrigido; nenhum
> vazamento entre escritórios. Médios e baixos corrigidos com teste, menos 4 decisões do dono
> (cobrança por colaborador e de cliente inativo, custo do scrypt, permissão das recorrentes).

> **Atualização de 08/12/2026:** `auditoria-2026-12-08.md`: 8 agentes (inclui QA financeiro e de gestão e
> teste de invasão focado em vazamento). 0 crítico/alto, nenhum vazamento entre escritórios; médios e
> baixos corrigidos com teste (reajuste pelas datas das vigências, tarefa do certificado, convite e 2ª etapa).

> **Atualização de 03/12/2026:** `auditoria-2026-12-03.md` auditou do zero a v2026.12.7 (painel de
> e-mails), com 7 agentes em paralelo mais as varreduras. Achou 1 crítico: a 12.7 entregue não subia
> por causa de um import errado, e não chegou a ser instalada. Os 7 médios e os baixos foram corrigidos,
> com teste de regressão. Ficaram pendentes o DMARC/CAA (ação do dono no Cloudflare) e o SBOM.
> O roteiro agora exige subir a API compilada antes de entregar.

> **Atualização de 02/12/2026:** `auditoria-2026-12-02.md` auditou a v2026.12.3: membros, e-mail
> diário, entregas ao cliente (link público, e-mail, WhatsApp), Google Drive e backup a cada 4 horas.
> Foram 6 agentes em paralelo, mais as varreduras automáticas. Resultado: 0 crítico/alto. Os 7 médios
> e os baixos foram corrigidos, com teste de regressão. O Drive e os envios agora constam da política
> de privacidade.

> **Atualização de 01/12/2026:** `auditoria-2026-11-30.md` é a auditoria completa com 6 agentes:
> login/2FA, permissões, dados/LGPD, navegador, servidor de produção e teste de invasão. Resultado:
> 0 crítico/alto. Médios: 3 de login, 2 de dados, 2 de servidor e 1 do teste de invasão, todos
> corrigidos. Baixos: corrigidos, menos D3 e PDF com JavaScript (riscos aceitos). Cada achado tem teste de regressão (`security-audit-*.test.ts`).

> **Atualização de 25/11/2026:** `auditoria-2026-11-25.md` revisou o que mudou depois desta auditoria
> (conciliação, Recebimentos, sincronização de tarefas, migrações 0028/0029, painéis): 0 crítico/alto/médio,
> 0 dependência vulnerável, 0 segredo; 2 itens informativos.

Feita por 9 agentes especializados (`.claude/agents/security-*.md`), em paralelo, cada um no seu domínio.

| Relatório | Agente | Resultado |
|---|---|---|
| `threat-model.md` | security-threat-model | 19 ameaças (STRIDE/LINDDUN), plano de testes |
| `pentest-2026-11-20.md` + `pentest-scripts/` | security-pentest-dast | 0 crítico/alto/médio; 2 baixos e 3 informativos (corrigidos, exceto o 409 do cadastro, aceito) |
| `sast-sca-2026-11-19.md`, `sbom.cdx.json`, `sast-rules/` | security-sast-sca | 0 achados; 0 dependências vulneráveis; 0 segredos no histórico |
| `privacidade-lgpd-2026-11-19.md` | security-privacy-lgpd | ROPA + 13 lacunas (altas e médias corrigidas; política atualizada) |

Correções (com testes `apps/api/test/security-*.test.ts` e `apps/web/src/features/web-security-audit.test.tsx`):
- **Autorização** (security-authz-tenancy): observações de cliente ocultas sem `finance`; remover membro exige ter as chaves dele; `/contacts` exige `finance`; `page.reports`/`page.audit` checadas na API; filtro de workspace em todo update/delete; exportação LGPD com onboarding.
- **API** (security-node-api): limite por conta no login; resposta de tempo constante no reset; rate limit por /64 IPv6 e global 300/min; reautenticação (senha/TOTP) para exportar, excluir espaço/conta, trocar senha, desligar 2FA e novos códigos; desafio MFA de uso único; tokens e IPs mascarados nos logs; CSV injection com espaço; magic bytes em logo e anexos (macros e executáveis recusados); webhook com anti-replay; erros 4xx genéricos; `X-Frame-Options: DENY`; onboarding exige Parâmetros salvos.
- **Banco** (security-postgres-sql): migrações 0026/0027 — CHECK de texto cifrado em 13 campos de contatos e nas notas; política pública do onboarding recusa link revogado/vencido; timeout de transação ociosa.
- **Web** (security-react-web): imagens só PNG/JPEG/WebP; link do WhatsApp só com número válido; cabeçalhos anti-framing no dev/preview.
- **Infra** (security-infra-supply-chain): SDK AWS atualizado; log do Caddy sem tokens/IP/UA; job `osv` + SBOM no CI; `.gitignore` na raiz; OIDC do deploy corrigido; backups documentados.

Pendências que dependem do dono:
- Política de privacidade: versão genérica publicada em 20/11/2026 (controlador = o Escritório identificado no contrato; canal pelo e-mail de atendimento; Hostinger + Google Drive/OneDrive). Recomendada revisão por advogado.
- GitHub: marcar os checks `verify`/`audit`/`osv`/`secrets`/`image`/`deploy-kit` como obrigatórios na `main`.
- Produção: a validação das migrações 0026/0027 é automática no `migrate`; `VACUUM FULL` só se o log mostrar linhas cifradas pelo backfill (docs de deploy, seção 11).
- Riscos aceitos/documentados: scrypt abaixo do mínimo OWASP (plano de rehash em `lib/password.ts`); 409 no cadastro aberto (desligado em produção); backups retêm dados por até 365 dias; `pdf-lib` 1.17.1 sem manutenção (ver abaixo).

## Riscos aceitos (auditoria 15/12/2026)

- **I4 — `pdf-lib` 1.17.1 sem manutenção** (último lançamento em 2021; dependências `pako` 1.0.11 e `@pdf-lib/upng` 1.0.1). Usado só no servidor, para gerar o PDF do boleto e do contrato a partir de dados do próprio sistema; não lê PDFs enviados por usuários. Não há versão corrigida para trocar. Mitigações: versão fixada com `integrity` no lockfile e sem scripts de instalação (teste `security-audit-2026-12-15-producao.test.ts`); a única entrada externa que ele decodifica, o logotipo do escritório, passa por limite de bytes e de dimensões (`lib/images.ts`); teto de boletos por PDF e limite de taxa nas rotas de PDF. Reavaliar a cada auditoria (alternativas: `pdfkit`, ou renderizar em outro processo) e se o osv-scanner apontar CVE.
