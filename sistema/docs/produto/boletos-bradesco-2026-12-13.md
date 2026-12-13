# Boletos Bradesco em lote (desenho, 13/12/2026)

Pedido do dono: exportar o arquivo para registrar os boletos no Bradesco e emitir os boletos, com filtro por
período de vencimento e por empresas. O valor de cada boleto é a soma de tudo o que está em aberto para o
cliente naquele vencimento: honorário, taxa por empregado, serviços da Tabela de serviços e demais
lançamentos a receber feitos no financeiro.

Decisões do dono (13/12/2026):
- **O Efficio gera o arquivo de remessa; o PDF dos boletos sai do Net Empresa** (o dono importa o arquivo
  lá e baixa os boletos). O Efficio não desenha boleto nem código de barras.
- Cada boleto traz a **descrição de cada valor** que o compõe, com base nos lançamentos do Efficio
  (mensagens do registro tipo 2).
- **Retorno na mesma entrega**: importar o arquivo de retorno dá baixa nos lançamentos do boleto pago.
- **Multa 2% e juros 1% ao mês** (configuráveis); **desconto só para quem tem desconto cadastrado** (o
  desconto de pontualidade da vigência do honorário).

## Layout: CNAB 400 do Bradesco (cobrança)

Fonte oficial: Bradesco, *Manual de Procedimentos Operacionais para Troca de Arquivos — Cobrança Bradesco*,
versão março/2023 (PDF enviado pelo dono em 13/12/2026). As posições abaixo foram conferidas nele.

Regras gerais: registros de 400 posições em ASCII, com `CR LF` (0D0A) no fim de cada registro e o
finalizador `1A` depois do trailer; numéricos à direita com zeros, alfanuméricos à esquerda com brancos, sem
acentos, maiúsculas. Nome do arquivo: `CBDDMM??.REM` (?? = variável alfanumérica do dia; nomes iguais no
mesmo dia são recusados). **Arquivo de teste:** extensão `.TST`, serviço "Cobrança Teste" no Net Empresa,
no máximo 10 registros com dados fictícios; o retorno do teste vem como `.RST` no dia seguinte
(processamento às 10h30, 12h30 e 18h).

### Header (tipo 0)
| Pos. | Conteúdo |
|---|---|
| 001 | `0` |
| 002 | `1` (remessa) |
| 003–009 | `REMESSA` |
| 010–011 | `01` |
| 012–026 | `COBRANCA` |
| 027–046 | Código da empresa (20, fornecido pelo Bradesco) |
| 047–076 | Nome da empresa (razão social do escritório) |
| 077–079 | `237` |
| 080–094 | `BRADESCO` |
| 095–100 | Data de gravação DDMMAA |
| 101–108 | brancos |
| 109–110 | `MX` |
| 111–117 | Nº sequencial da remessa (nunca se repete) |
| 118–394 | brancos |
| 395–400 | `000001` |

### Detalhe (tipo 1), um por boleto
| Pos. | Conteúdo |
|---|---|
| 001 | `1` |
| 002–020 | zeros/brancos (débito automático: não usado) |
| 021 | `0` |
| 022–024 | Carteira (`009`) |
| 025–029 | Agência (5) |
| 030–036 | Conta (7) |
| 037 | Dígito da conta |
| 038–062 | Nº de controle do participante (id do boleto no Efficio) |
| 063–065 | `000` |
| 066 | `2` com multa, `0` sem |
| 067–070 | Percentual da multa (2 casas: `0200` = 2%) |
| 071–081 | Nosso número (11) |
| 082 | Dígito do nosso número (módulo 11, pesos 2 a 7 da direita para a esquerda sobre carteira + nosso número; resto 1 → `P`, resto 0 → `0`; exemplos do manual: carteira 19 + `00000000002` → `8`, `…01` → `P`, `…06` → `0`) |
| 083–092 | Desconto por dia (zeros) |
| 093 | `2` = a empresa emite (imprime no Net Empresa); `1` = o banco emite e envia (configurável) |
| 094 | branco |
| 095–105 | brancos |
| 106 | `2` = não emite aviso de débito |
| 107–108 | brancos |
| 109–110 | Ocorrência: `01` remessa, `02` pedido de baixa, `06` alteração de vencimento |
| 111–120 | Nº do documento ("seu número") |
| 121–126 | Vencimento DDMMAA |
| 127–139 | Valor (13, 2 casas) |
| 140–147 | zeros |
| 148–149 | Espécie: `12` duplicata de serviço |
| 150 | `N` (não aceite) |
| 151–156 | Emissão DDMMAA |
| 157–160 | Instruções (`0000`; protesto `06`+dias, se um dia for pedido) |
| 161–173 | Juros por dia de atraso (valor × 1% ÷ 30) |
| 174–179 | Data limite do desconto DDMMAA (ou zeros) |
| 180–192 | Valor do desconto |
| 193–218 | IOF e abatimento (zeros) |
| 219–220 | `01` CPF, `02` CNPJ |
| 221–234 | CPF/CNPJ do pagador |
| 235–274 | Nome do pagador (razão social) |
| 275–314 | Endereço completo |
| 315–326 | 1ª mensagem (12, impressa no boleto) |
| 327–331 | CEP (5) |
| 332–334 | Sufixo do CEP (3) |
| 335–394 | 2ª mensagem (60, impressa no boleto) ou beneficiário final |
| 395–400 | Nº sequencial do registro |

### Trailer (tipo 9)
`9`, brancos até 394, sequencial em 395–400.

### Mensagens (tipo 2, opcional, logo após o tipo 1 do boleto)
| Pos. | Conteúdo |
|---|---|
| 001 | `2` |
| 002–081 | Mensagem 1 (80) |
| 082–161 | Mensagem 2 (80) |
| 162–241 | Mensagem 3 (80) |
| 242–321 | Mensagem 4 (80) |
| 322–366 | 2º e 3º descontos (zeros) e brancos |
| 367–369 | Carteira |
| 370–374 | Agência |
| 375–381 | Conta |
| 382 | Dígito da conta |
| 383–393 | Nosso número |
| 394 | Dígito do nosso número |
| 395–400 | Nº sequencial do registro |

Confirmado no manual. Duas regras dele: o tipo 2 aparece como "emissão do boleto pelo banco"; e cada
mensagem precisa ocupar ao menos 41 posições para o banco tratar como uma linha própria (linha curta é
completada com pontos). **Confirmar com o gerente** se os boletos baixados no Net Empresa com emissão pela
empresa (posição 093 = 2) trazem as mensagens; se só saírem com emissão pelo banco (093 = 1), saber o custo.
Em qualquer caso, a 2ª mensagem do tipo 1 (60) leva o resumo e a 1ª (12) a competência.

### Retorno (CNAB 400)
Header: `02RETORNO01COBRANCA`, código da empresa 027–046, data 095–100, data do crédito 380–385.
Detalhe tipo 1: nosso número 071–082, nº de controle 038–062, ocorrência 109–110, data da ocorrência 111–116,
vencimento 147–152, valor 153–165, tarifa 176–188, abatimento 228–240, desconto 241–253, valor pago 254–266,
juros de mora 267–279, data do crédito 296–301, motivos 319–328. Não há campo de multa (280–292 "outros
créditos" vem zerado): o que for pago acima de valor − desconto e não estiver em juros de mora é tratado
como multa.
Ocorrências usadas: `02` entrada confirmada, `03` e `24` rejeitada (motivos), `06` liquidação, `15`
liquidação em cartório, `17` liquidação após baixa, `66` baixado por pagamento via Pix, `09`/`10` baixado,
`27` baixa rejeitada. Demais (tarifas `28`, protesto etc.) só aparecem no resumo.

## Como funciona no Efficio

1. **Configurações › Cobrança** (dono): agência e dígito, conta e dígito, carteira (09), código da empresa
   (20 dígitos, dado pelo Bradesco), quem emite (empresa ou banco), conta do Efficio onde cai o dinheiro,
   próximo nosso número, multa (2%) e juros ao mês (1%).
2. **Financeiro › Boletos › Gerar**: período de vencimento (de/até) e empresas (todas ou selecionadas). A
   prévia agrupa os lançamentos a receber em aberto **por cliente e vencimento**: cada grupo vira um boleto
   com a soma (honorário, empregados, serviços, outros) e a descrição de cada linha. Lançamento que já está
   num boleto ativo não entra de novo. Cliente sem CNPJ/CPF, endereço ou CEP fica bloqueado com o motivo.
3. **Gerar remessa**: grava os boletos (nosso número, valor, desconto, vencimento, lançamentos que somou) e
   baixa o arquivo `.REM` para importar no Net Empresa, onde saem os PDFs.
4. **Importar retorno** (`.RET`): confirma o registro, mostra rejeições com o motivo e, no pagamento, dá baixa
   em todos os lançamentos do boleto (data do crédito, conta configurada), com juros e multa recebidos
   lançados à parte e o desconto concedido no honorário, como já faz a baixa manual.
5. Enquanto o boleto está ativo, valor, vencimento, cliente e exclusão dos lançamentos dele ficam travados.
   "Pedir baixa" vai na próxima remessa (ocorrência `02`); o retorno de baixa libera os lançamentos.

Tudo amarrado ao cliente (`client_id`), pronto para o portal do cliente mostrar os boletos no futuro.

## Antes de usar em produção
O Bradesco exige **homologação**: o escritório pede ao gerente a cobrança com registro (carteira 09, "cliente
emite"), recebe o código da empresa e envia um arquivo de teste gerado pelo Efficio. Só depois de aprovado os
boletos valem.
