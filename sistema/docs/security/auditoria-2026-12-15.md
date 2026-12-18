# Auditoria de segurança "rígida e focada": 15–18/12/2026 (v2026.12.26)

Pedido do dono: auditoria mais rígida porque o sistema passou a guardar **dados bancários** (cobrança
Bradesco CNAB 400: agência, conta, convênio, remessas e retornos com CPF/CNPJ e endereço dos pagadores).
Escolha do dono: "Rígida e focada" (boletos, configuração de cobrança, escritório, contas, lançamentos,
login e permissões); consulta de dependências ao OSV autorizada; atalhos de skills fora do escopo.

## Método

- **Varreduras:** `pnpm audit`, OSV (lockfile), semgrep (regras do projeto e do registro público) e gitleaks
  (histórico inteiro): sem segredo no git; achados de SAST triados um a um.
- **Agentes em paralelo** (cada um com banco de teste próprio): API Node, autorização e isolamento entre
  escritórios, dados em repouso/LGPD, login/MFA, navegador, servidor/cadeia de suprimentos e teste de
  invasão com a API rodando (retorno forjado, injeção no CNAB e no PDF, logo-bomba, IDOR).
- Skill de referência: `security-audit` (Cloudflare), aplicada em profundidade só nas partes sensíveis.
- Cada achado tem teste: `apps/api/test/security-audit-2026-12-15-*.test.ts` e
  `apps/web/src/features/security-audit-2026-12-15-web.test.tsx` (os "FALHA" viraram "CORRIGIDO").
  Provas do teste de invasão em `docs/security/pentest-scripts/2026-12-15-*.mjs`.

## Resultado

**0 crítico. 3 altos e 11 médios, todos corrigidos. Nenhum vazamento entre escritórios** (278 rotas
testadas de um escritório contra os ids de outro). A remessa homologada pelo banco não foi alterada
(`remessa-aprovada.test.ts`).

| ID | Gravidade | Achado | Situação |
|---|---|---|---|
| H1 | Alta | Logo "bomba" (poucos KB, milhões de pixels) derrubava a API ao gerar o PDF do boleto | Corrigido: teto de dimensões no upload; logo antiga grande demais não entra no PDF |
| H2 | Alta | Ações bancárias e concessão de acesso sem pedir a senha de novo | Corrigido: reautenticação em cobrança, remessa, retorno, recusa, baixa (18/12), convites, papéis e permissões |
| H3 | Alta | Conteúdo das remessas/retornos (CPF/CNPJ, endereço) em texto claro no banco | Corrigido: cifrado com a chave do escritório; antigos cifrados aos poucos |
| M1 | Média | Agência, conta e convênio em claro | Corrigido: cifrados (migração 0048) |
| M2 | Média | Retorno aceitava valores absurdos (negativo, NaN, desconto maior que o registrado) | Corrigido: leitura estrita (`retorno-bradesco.ts`); testada com o retorno real de 17/12 |
| M3 | Média | Corrida entre editar um lançamento e gerar a remessa | Corrigido: lançamentos travados (FOR UPDATE) |
| M4 | Média | PDF da remessa sem teto | Corrigido: até 200 boletos e limite próprio por minuto |
| M5 | Média | PDF reimpresso usava a configuração atual, não a registrada no banco | Corrigido: sai do registro da própria remessa |
| M6 | Média | Pagamento de boleto de remessa recusada sumia como "desconhecido" | Corrigido: vira divergente; recusar exige a dona |
| M7 | Média | 2FA podia ser desligado em produção pelo `.env` | Corrigido: a API não sobe com `REQUIRE_MFA=false` em produção |
| M8 | Média | Troca de dados bancários sem aviso | Corrigido: e-mail às donas com os campos alterados |
| M9 | Média | scrypt abaixo do mínimo OWASP | Corrigido: p=5 com troca transparente no login |
| M10 | Média | Aviso de backup falho não era lido | Corrigido: `atualizar.sh` mostra `BACKUP_FALHOU` |
| M11 | Média | Guia prometia retenção do backup remoto que não existia | Corrigido: retenção existe, **desligada por padrão** (o servidor não apaga as cópias de fora, decisão de 14/12); liga com `RCLONE_KEEP_DAYS` |
| Baixas | Baixa | Upload do retorno no navegador, teto de convites em paralelo, reenvio de convite, 409 genérico ao excluir cliente com boleto, valor acima do limite do código de barras, units do backup | Corrigidas |

## Riscos aceitos

- `pdf-lib` 1.17.1 sem manutenção (o PDF é gerado só com dados do próprio escritório; logo com teto).
- Remessas e retornos antigos ficam em claro até a próxima remessa ou retorno (cifrados de 50 em 50).
- Guarda das remessas/retornos por 5 anos (prazo fiscal): sugerida, não pedida.

## Depois da auditoria (18/12/2026)

Alertas novos nas dependências: `vite` (GHSA-p4f5-76q4-ffq7, crítico, ferramenta de build) e `semver`
(GHSA-rfgr-cjwv-66j6): atualizados para 8.3.8 e 7.8.6.
