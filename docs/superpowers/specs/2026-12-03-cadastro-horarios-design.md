# Cadastro de horários (tabelas horárias) no padrão eSocial — Design

Data: 2026-12-03 · Sistema: Efficio Ponto (`ponto/`)

## Intenção

O escritório precisa cadastrar **todos os tipos de horário** dos clientes numa única tela, no mesmo padrão do seu
sistema contábil (Cadastro de Tabelas Horárias), que segue a tabela **Tipo de Jornada do eSocial** (S-2200,
`horContratual/tpJornada`). Hoje o Efficio Ponto só tem "Jornadas semanais" (horário por dia da semana); as escalas
cíclicas foram retiradas do menu. Jornadas variáveis (6x1 com folga variável, 12x36, turnos de revezamento) não têm
cadastro adequado, e o sistema precisa **acompanhar a folga e sinalizar quando faltar descanso até o 7º dia**.

## Objetivos

- Uma tela "Cadastro de horários" substitui "Jornadas semanais", com **modo** (Semana fixa / Semana variável) e
  **Tipo de jornada eSocial**; cada tipo abre apenas os campos que fazem sentido.
- O cálculo da jornada prevista (apuração) passa a entender cada tipo, sem o usuário planejar folgas.
- Sinalizar 7 dias seguidos sem folga (já existe o alerta diário `DSR_SETIMO_DIA` e a dobra OJ 410; passam a valer
  também para os tipos variáveis).
- Migrar os horários e escalas existentes sem perda.

## Não objetivos

- Exportar o evento S-2200 do eSocial (apenas guardamos os campos compatíveis).
- Planejamento/geração de escala (o gerador foi removido a pedido).
- Tela de escalas separada (fica absorvida pelo tipo 9).

## Anti-objetivos

- Exigir que o usuário lance a folga de cada semana em jornada variável.
- Marcar falta em dia que foi a folga semanal do 6x1.

## Abordagens consideradas

- **A) Espelhar o eSocial (escolhida pelo usuário):** modo fixa/variável e códigos 2, 3, 4, 5, 6, 7, 9 como no
  sistema contábil. Familiar à equipe e pronta para integração.
- B) Tipos próprios simplificados (Fixa, 5x2, 6x1, 12x36, Ciclo livre): mais simples, mas não conversa com o
  contábil nem com o eSocial. Descartada.

## Tipos e campos (decididos)

Campos comuns: **Código** (sequencial automático), **Descrição**, **Modo**, **Tipo de jornada eSocial**,
**Divisor** (sugerido pela carga semanal × 5), **Horas noturnas diárias** (informativo, eSocial),
**Regime de revezamento** (texto, PPP), **Descrição reduzida** (etiquetas/quadro de horário), **Observações**.

### Semana fixa
| Código | Descrição eSocial | Campos | Regra |
|---|---|---|---|
| 4 | Horário diário fixo e folga fixa (no domingo) | Grade dos 7 dias: Trabalho/Folga/DSR + até 3 períodos | Domingo deve ser folga/DSR (validação) |
| 5 | Horário diário fixo e folga fixa (exceto no domingo) | Mesma grade | Ao menos um dia de folga que não seja domingo (validação) |
| 6 | Folga fixa em outro dia da semana, com folga adicional periódica no domingo | Mesma grade + "Folga no domingo a cada N semanas" (padrão 3 — Lei 10.101/2000 art. 6º) | Domingo é trabalho, exceto a cada N semanas contadas do **início do ciclo do funcionário** |

### Semana variável
| Código | Descrição eSocial | Campos | Regra de jornada prevista |
|---|---|---|---|
| 2 | 12x36 | Horário único (até 2 períodos), **dias de trabalho** e **dias de folga** do ciclo (padrão 1/1; atalhos 12x36, 24x48, 24x72), "Feriados compensados (art. 59-A, par. único)" | Ciclo a partir do **início do ciclo do funcionário** |
| 3 | Horário diário fixo e folga variável (6x1) | Lista de horários (1 ou mais), **folgas por semana** (1; 2 com a EC 141/2026) | Dia com marcação: previsto = horário da lista mais próximo da 1ª marcação. Dia sem marcação: é **folga (DSR)** se a semana (seg–dom) ainda não teve o número de folgas; senão é **falta** |
| 7 | Turno ininterrupto de revezamento | Lista de turnos (ex.: 06–12, 12–18, 18–24, 00–06), folgas por semana; aviso se turno > 6h sem norma coletiva (CF art. 7º XIV) | Igual ao código 3 (turno escolhido pela 1ª marcação) |
| 9 | Demais tipos | Ciclo livre: N dias, cada um Trabalho (períodos) / Folga / DSR | Ciclo a partir do início do ciclo do funcionário |

### Início do ciclo (decidido)
Pertence ao **funcionário** (duas equipes usam o mesmo 12x36 em dias alternados). No cadastro do funcionário, quando o
horário é do tipo 2, 6 ou 9, aparece **"Início do ciclo"** (data). Em branco = **automático**: primeiro dia com
marcação do funcionário no sistema; sem nenhuma marcação, considera-se o 1º dia do mês apurado.

### Sinalização do 7º dia (decidido)
Mantém a contagem atual de dias seguidos trabalhados (com a correção de dias fora do período apurado): ao 7º dia
consecutivo com marcação, alerta no cartão e dobra (OJ 410) na apuração. Vale para todos os tipos.

### Prioridade da jornada prevista (mantida)
Ausência abonada → feriado (exceto tipo 2 com feriados compensados) → horário do funcionário.
Feriado em dia sem marcação nos tipos 3/7 não consome a folga da semana.

## Migração (decidida)
- Jornadas existentes (`dias` por dia da semana) → modo fixa, tipo **4** se domingo é folga/DSR, senão **5**.
- Escalas em uso por funcionários → novo horário variável: ciclo [trabalho, folga…] com um único horário → tipo **2**
  (dias de trabalho/folga do ciclo); outros → tipo **9**. O `dataBase` da escala vira o **início do ciclo** do
  funcionário; `escalaId` é limpo. A migração roda uma vez ao carregar os dados (marca `versao: 2`).

## Restrições
- SPA estática existente (`ponto/js`), dados em `localStorage`, testes `node --test` no motor (`js/engine.js`).
- O motor continua puro: o cálculo de folga variável usa `db.ponto` do próprio funcionário.
- A página publicada no Claude não permite `confirm()`/`print()` (já tratado pela UI atual).

## Deixado ao construtor
- Layout fino do editor (seguir o visual atual: modal largo, chips para o modo, tabela de dias).
- Nomes internos dos campos e estrutura do objeto de horário, desde que a migração preserve os dados.
- Mensagens de validação.
