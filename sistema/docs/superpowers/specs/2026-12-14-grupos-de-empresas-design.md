# Grupos de empresas (14/12/2026) — desenho curto, aprovado pelo dono

## Por quê
Atribuir tarefas recorrentes mais rápido a um conjunto escolhido de empresas, "no mesmo modelo dos
regimes": o grupo é um alvo da recorrente, e quem está nele é resolvido a cada geração.

## Objetivos
- Cadastro de grupos (nome + empresas), com incluir/remover empresas.
- Recorrente com `groupIds`: vale para os clientes ativos dos regimes + dos grupos + específicos − exceções.
- Entrar/sair do grupo ajusta as ocorrências abertas como a troca de regime (`syncOpenOccurrences`):
  "A fazer" da competência atual em diante; em andamento e concluídas nunca mudam.

## Não objetivos
- Tarefa avulsa com grupo (continua com um cliente).
- Grupo visível ao cliente (interno do escritório).

## Abordagens
1. **Grupo resolvido na geração (escolhida):** tabelas `client_groups` e `client_group_members`;
   `recurring_task_groups` (recorrente × grupo, com chave estrangeira); `appliesTo` consulta os membros. Comporta-se como o regime.
2. Copiar as empresas do grupo para `clientIds` ao salvar: mais simples, mas empresa que entra depois no
   grupo não recebe as tarefas. Descartada.

## Decisões
- Aba **Cadastros › Grupos de empresas** (formato de Sindicatos). Editar exige `registry`; todos leem.
- Nome único por escritório (sem diferenciar maiúsculas), até 100 caracteres; até 5000 empresas.
- Excluir grupo usado por alguma recorrente ativa → 409 pedindo para tirar o grupo dela antes.
- Recorrente: regra "escolha ao menos um regime ou cliente" passa a aceitar grupo.
- Lista de Recorrentes e relatório cadastral mostram os grupos junto dos regimes.
- RLS (ENABLE + FORCE) nas tabelas novas; exportação LGPD inclui os grupos.

## Fica para quem implementar
Nomes internos, layout fino da aba, mensagens de erro.
