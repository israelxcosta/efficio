# Oportunidades de produto — 02/12/2026

Análise de três agentes seniores (só leitura do código e da documentação, fatos de 2026 conferidos na web):
`especialista-sistemas-gestao-contabil`, `especialista-bpo-financeiro` e `especialista-gestao-escritorio-receita`.
Esforço: P ≤ ½ dia · M 1–2 dias · G 3–5 dias · GG > 1 semana. Fato ≠ hipótese: ganhos não medidos são hipóteses.

## Achados do código

- **Não há horas trabalhadas:** as tarefas guardam só horário de agenda (`startTime`/`endTime`). Sem horas, não
  há rentabilidade por cliente nem por colaborador.
- **Prazos:** falta a regra "N-ésimo dia útil" (folha no 5º dia útil, EFD-Contribuições no 10º) e os feriados
  estaduais/municipais (já em "Pendências" do `api.md`).
- **Catálogo por regime:** só obrigações federais; falta ISS/NFS-e, ICMS/GIA/DeSTDA, Caixa Postal/DTE-SN, e
  encerrar PIS/COFINS e EFD-Contribuições na competência 12/2026 (CBS em 2027).
- **Sem CRM nem NPS:** o formulário do site só abre o WhatsApp; o lead não fica gravado.
- **Churn:** reativar apaga a data de saída; os motivos não separam preço/concorrente de insatisfação.
- **Financeiro:** sem anexo/comprovante nos lançamentos, sem aprovação de pagamento, sem DRE nem centro de custo.

## Plano recomendado

### Onda 1 — operação e receita rápida

| # | Item | Impacto | Esforço |
|---|---|---|---|
| 1 | **Pedir documentos ao cliente**: botão Solicitar, "Aguardando cliente", lembrete D+2/D+5 por e-mail/WhatsApp, link para o cliente enviar arquivos (viram anexo), espera fora da meta | A | G |
| 2 | **Prazos legais corretos**: N-ésimo dia útil + feriados estaduais e municipais pela cidade do cliente | A | M |
| 3 | **Catálogo 2026–2027**: ISS/NFS-e, ICMS por UF, Caixa Postal/DTE-SN mensal, parcelamentos, lucros > R$ 50 mil/mês (Lei 15.270/2025), fim de PIS/COFINS em 12/2026, Simples híbrido no cliente; documento "Autorização de Acesso RFB" com vencimento | A | M |
| 4 | **Horas por tarefa** (cronômetro em um clique + lançamento manual) e **custo-hora** do escritório | A | M |
| 5 | **Serviços avulsos cobráveis**: catálogo com preço (IRPF, alteração contratual, certidões, consultoria da Reforma); tarefa "cobrável" gera o recebível ao concluir | A | M |

### Onda 2 — cobrança e inteligência

| # | Item | Impacto | Esforço |
|---|---|---|---|
| 6 | **Cobrança com baixa automática** (`ChargeProvider`): boleto com Pix/cobv + webhook; fatura por link (modelo aprovado); régua D-3/D0/D+3/D+10 | A | G |
| 7 | **Rentabilidade** por cliente e por colaborador (recebido − horas × custo-hora), ranking e "dados insuficientes" no início | A | M |
| 8 | **Leitura de guias em PDF** (DAS, DARF DCTFWeb, FGTS Digital): CNPJ, competência, valor e vencimento → ocorrência → "Concluir com envio" | A | G |
| 9 | **Processos-modelo**: abertura/alteração/baixa, admissão/férias/rescisão | M-A | M |
| 10 | **Relatório mensal de entregas por cliente** + **NPS** por link + **painel de risco de churn** | M-A | M |

### Onda 3 — novos produtos

| # | Item | Impacto | Esforço |
|---|---|---|---|
| 11 | Calculadora de honorários por complexidade + CRM enxuto (lead do site, proposta com aceite, conversão em cliente) | A | G |
| 12 | Sugestão de conciliação extrato ↔ recebíveis em aberto | M | M |
| 13 | **BPO financeiro** (piloto com 1–3 clientes): espaço próprio por cliente, papel "Empresário", aprovação de pagamentos, anexos, DRE gerencial, relatório mensal | A | GG |
| 14 | Integra Contador (Serpro): Caixa Postal, DTE-SN, Sitfis/CND — depende de contrato e custo por consulta | A | GG |

## Banco com API (para a escolha do dono)

- **Inter Empresas:** liquidação de boleto gratuita e ilimitada para PMEs (anúncio de maio/2026, imprensa); APIs de
  boleto com Pix, Pix com vencimento e webhooks. Custo da API a confirmar. **Recomendado como primeiro.**
- **Asaas:** R$ 1,99 por boleto/Pix recebido, sem mensalidade, sem certificado; Pix Automático e régua prontos.
  **Segunda opção** (100 cobranças pagas/mês ≈ R$ 199).
- **Cora:** API só no plano Pro; boleto via API em campanha a R$ 1,00.
- **Bradesco, BB, Itaú, Santander, Sicoob, Sicredi:** têm API, mas exigem gerente, certificado mTLS e tarifa negociada.
  Bradesco só compensa se a tarifa do boleto por API for zerada.
- **Pix Automático:** obrigatório para os bancos; tarifa só ao recebedor.
- **Open Finance (Pluggy):** preço não público (terceiros citam ~R$ 2.500/mês); o OFX resolve até haver escala.

Preços vêm de buscas (alguns sites bloquearam a leitura direta): confirme com cada banco antes de decidir.

## Fontes principais

- NFS-e nacional / Simples: Legisweb, Contabeis (datas divergem: set ou nov/2026).
- Reforma: O Povo (CBS 0,9%/IBS 0,1% em teste em 2026), Agência Gov e CRC-SP (Simples híbrido, Res. CGSN 194/2026).
- DTE-SN: Receita Federal, P&R 2026 (ciência tácita no 45º dia, 90 dias para regularizar).
- Autorizações de Acesso RFB (desde 05/12/2025): gov.br/receitafederal.
- Lei 15.270/2025 (dividendos): planalto.gov.br.
- Rentabilidade e custo-hora: Contábeis, Makrosystem; precificação: ToExceed, Jornal Contábil, Thomson Reuters 2025.
- Bancos: Portal Tela/Itatiaia (Inter), Asaas, Cora (termos), FAQ Pix Automático (BCB).
