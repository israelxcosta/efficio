# Roteiro — funções para implantar no futuro

Pedidos já combinados que ainda não entraram no sistema. Cada item lista o que foi pedido, a solução
proposta e as decisões que faltam antes de começar.

Ordem recomendada e análise completa (13/11/2026): [analise-sistema-2026-11.md](analise-sistema-2026-11.md).

## Diretriz permanente: tudo pensado para o futuro portal do cliente (23/11/2026)

O portal do cliente **não será disponibilizado agora**, mas chegará. Toda função nova ou alterada da gestão
de tarefas, cadastros, processos e financeiro deve ser desenhada sabendo que o cliente, pelo portal, vai:

- **solicitar** tarefas, registros (admissão), férias, rescisões, recálculos de guias e emissão de boletos/Pix;
- **acompanhar** a situação dos pedidos e conversar pela própria solicitação;
- **acessar a pasta com os seus documentos**.

Na prática:
- Tarefas e processos guardam **quem pediu** e **por qual canal** (equipe hoje; cliente pelo portal depois).
  Feito nas tarefas em 24/11/2026: campo "Pedido por" (`requestChannel`, migração 0029) e o card
  "Pedidos dos clientes" no Início
  e aceitam ser criados a partir de um **tipo de solicitação** com formulário próprio.
- Comentários, anexos e documentos têm (ou poderão ter sem migração difícil) a marca **visível ao cliente**
  × nota interna; nada interno vaza por padrão.
- Todo dado do cliente fica amarrado ao `client_id` além do `workspace_id`, para o RLS por cliente.
- Cobranças (honorários, Pix) geram algo que o cliente possa ver e pagar sozinho (valor, vencimento, código Pix).
- Ao propor uma tela ou regra, diga em uma linha como ela se comporta quando o pedido vier do portal.

## Adiados pelo dono (23/11/2026)

- **Portal do cliente** (§2): adiado; vale a diretriz acima.
  - 03/12/2026: projeto completo e 12 telas feitos e **arquivados** a pedido do dono:
    `docs/superpowers/specs/2026-12-02-portal-cliente-design.md` e `docs/prototipos/portal-cliente/2026-12/`.
- **Salvar documentos no OneDrive e enviá-los** por e-mail/WhatsApp (§1): adiado.
- **Boleto e Pix** (§3): adiados para uma atualização futura, inclusive o Pix estático.
  - O **Pix estático com o valor certo** (QR Code e copia e cola gerados com a chave aleatória do escritório; o valor
    vai dentro do código e o cliente não digita nada) **já foi feito e guardado**: commit `2609ace`, revertido em
    `ca47711`. Para reativar: `git revert ca47711`. Inclui `buildPixPayload` (shared, testado contra o exemplo
    do manual do Banco Central), `GET /office/pix-receiver` (permissão `finance`), "Cobrar por Pix" no menu do
    recebível e a opção "Incluir Pix copia e cola" na mensagem de cobrança.
  - Cobrança com baixa automática (boleto registrado, Pix com vencimento/cobv, Pix Automático) fica para depois.
  - **Fatura de honorários (02/12/2026):** modelo A4 feito para aprovação (logo da Efficio no topo, selo do
    Bradesco, prestador e cliente vindos dos cadastros, itens honorários + folha de pagamento somados, QR Code
    Pix com o valor e a chave pix@efficio.com.br). Adiado pelo dono: ele vai escolher um banco com API de
    emissão de boletos antes de implantar.

---

## 1. Anexos no OneDrive + envio por e-mail e WhatsApp

**Feito em 02/12/2026** (exceto a cópia no Drive, em andamento): link de 30 dias com protocolo, envio
por e-mail e WhatsApp (grupo do cliente), modelos em Configurações → Envios e "Concluir com envio". Ver
`api.md` → "Entregas ao cliente". O armazenamento passou a ser o **Google Drive** do escritório.

**Pedido (13/11/2026):** ao anexar um documento numa tarefa, salvar no OneDrive na pasta do cliente,
no padrão `NOME EMPRESA/DEPARTAMENTO/ANO/MÊS`, e ter a opção de enviar o documento por e-mail e por WhatsApp.

**Hoje:** os anexos ficam no banco, criptografados com a chave do espaço (AES-256-GCM), com limite de
10 MB por arquivo, 50 MB e 50 arquivos por tarefa e 2 GB por espaço (`apps/api/src/modules/tasks/attachments.ts`).

**Proposta**
- **OneDrive (Microsoft Graph):** aplicativo registrado no Microsoft Entra ID do escritório. O upload vai
  para `Clientes/{EMPRESA}/{DEPARTAMENTO}/{ANO}/{MM - Mês}/{arquivo}` (envio por sessão para arquivos
  grandes; pastas que faltam são criadas pelo próprio caminho; nomes saneados dos caracteres proibidos;
  conflito de nome = renomear). A tarefa guarda o id e o link do item, não o conteúdo.
- **Segurança:** segredo/certificado do aplicativo só no servidor (variável de ambiente), nunca no
  navegador; permissão mínima (`Sites.Selected` ou a biblioteca/pasta de clientes); cada envio entra no
  histórico da tarefa; links de compartilhamento para pessoas específicas ou com validade.
- **E-mail:** botão "Enviar por e-mail" pela caixa do escritório (Graph `sendMail`, permissão `Mail.Send`),
  com o arquivo anexado ou o link, para os contatos do cliente no cadastro. Alternativa: o `MAILER` atual.
- **WhatsApp, em dois níveis:**
  1. Simples: abre o WhatsApp com a mensagem e o link já escritos (`wa.me`); a pessoa confirma o envio.
     Sem custo e sem aprovação. Não anexa o arquivo, só o link.
  2. Oficial (WhatsApp Business Platform da Meta): envia o arquivo automaticamente. Exige verificação
     da empresa, número dedicado, modelos de mensagem aprovados e tem custo por mensagem (cobrança
     por mensagem desde 07/2025). Não usar APIs
     não oficiais (risco de bloqueio do número).
- **Demo no navegador:** a gravação no OneDrive é simulada (PGlite não fala com a Microsoft).

**Respostas do dono (13/11/2026)**
- Microsoft 365 na **versão pessoal**, administrada por israel@efficio.com.br. Isso muda o desenho:
  conta pessoal não tem SharePoint nem permissão de aplicativo (`Sites.Selected`). A integração terá de
  ser por **login delegado** da conta Microsoft (OAuth com `Files.ReadWrite` + `offline_access`, token de
  renovação cifrado no banco), gravando no OneDrive pessoal do escritório.
- Documentos (inclusive holerite e rescisão) vão **por e-mail e WhatsApp com link que expira em 30 dias**.
- Ordem combinada (ver `analise-sistema-2026-11.md`): primeiro o envio com link próprio do Efficio e
  registro de download; o OneDrive vem depois.

**Decisões pendentes**
1. ANO/MÊS da pasta: pela competência da tarefa ou pelo vencimento? (tarefas avulsas não têm competência)
2. DEPARTAMENTO = departamentos já cadastrados no sistema?
3. Arquivo só no OneDrive ou também uma cópia no sistema?

**Antes de implementar:** protótipo das telas (anexar, escolher envio, histórico) para aprovação.

---

## 2. Painel do cliente (portal)

**Pedido (13/11/2026):** um painel para o cliente com os documentos enviados pelo escritório (os mesmos
do item 1), as solicitações abertas e botões para: registro de empregado (admissão), solicitação de
férias, rescisão, envio de extratos bancários, envio de documentos diversos e abertura de solicitação de
tarefa (escolher o departamento, descrever a tarefa etc.).

**Protótipo:** imagens em `docs/prototipos/portal-cliente/` (início, documentos, nova solicitação,
admissão, solicitações e celular).

**Proposta**
- **Quem acessa:** um papel novo "Cliente", ligado a uma empresa cliente do espaço; vê só os dados da
  própria empresa (RLS por `workspace_id` + `client_id`), com convite por e-mail, senha e duas etapas.
- **Início:** o que depende do cliente (pendências), guias e prazos do mês, documentos recentes,
  solicitações abertas e ações rápidas.
- **Documentos:** tudo o que o escritório anexou nas tarefas da empresa e marcou como "visível para o
  cliente", por mês e departamento (vindo do OneDrive quando o item 1 existir); download registrado.
- **Solicitações:** cada pedido do cliente vira uma tarefa no módulo Tarefas, no departamento escolhido,
  com a descrição, o prazo desejado e os anexos; o cliente acompanha a situação e conversa pela própria
  solicitação (comentários da tarefa marcados como visíveis).
- **Formulários prontos:** admissão (dados do empregado, cargo, salário, data de início e checklist de
  documentos), férias (empregado, período, abono, adiantamento do 13º), rescisão (empregado, tipo,
  data, aviso prévio), extratos bancários (conta e mês) e documentos diversos (assunto e arquivos).
  Cada um gera a tarefa no departamento certo (Pessoal, Fiscal, Contábil) com o checklist do processo.
- **Segurança e LGPD:** dados pessoais de empregados criptografados como os demais campos sensíveis;
  limites de tamanho e tipo de arquivo; registro de quem enviou e quando; nada do escritório (outros
  clientes, financeiro, honorários de terceiros) aparece no painel.

**Respostas do dono (13/11/2026):** o escritório não usa nenhum portal hoje; o único sistema externo é o
contábil **IOB**. O portal fica para depois do envio de documentos (item 1).

**Decisões pendentes**
1. O cliente pode ver todos os documentos da empresa ou só os marcados como visíveis? (recomendado: só os marcados)
2. Quantos usuários por empresa cliente e se cada um vê tudo ou só alguns tipos (ex.: só o sócio vê folha).
3. Prazos mínimos por tipo de pedido (ex.: rescisão com X dias úteis) e avisos automáticos.
4. Notificações ao cliente: e-mail, WhatsApp (item 1) ou ambos.

---

## 3. Cobrança dos honorários por boleto/Pix

**Pedido (13/11/2026):** gerar a cobrança (boleto ou Pix) pelo sistema com o valor dos honorários, usando a
chave aleatória da conta Bradesco. **Decisão do dono: fica para o futuro** (o Bradesco não cobra pelo Pix
recebido).

**Já decidido para quando entrar**
- Juros (1% a.m. pro rata) e multa (2%) contam **desde o primeiro dia após o vencimento**, sem carência.
- Juros e multa ficam em **categoria própria** ("Receitas financeiras › Juros e multas recebidos"; nas contas a
  pagar, "Despesas financeiras › Juros e multas"), fora da receita de honorários — implantado em 14/11/2026 (migração 0021 reclassificou os lançamentos antigos).
- Proposta guardada: QR Code estático (BR Code) gerado pelo sistema; na baixa com atraso, opção de cobrar os
  juros e a multa na próxima mensalidade ("Juros e multa por atraso – competência MM/AAAA"), receber junto ou
  isentar (com registro de quem isentou). Depois: Pix com vencimento (cobv) ou Pix Automático com baixa automática.

---

## 4. Outras funções adiadas pelo dono (13/11/2026)

- **NFS-e dos honorários** pelo sistema: não por enquanto.
- **Caixas postais e-CAC/DTE-SN (Integra Contador/Serpro)** e procurações: não por enquanto.

---

## 5. Hospedagem (quando for subir)

- **Guia de instalação: [deploy-hostinger.md](deploy-hostinger.md)** (passo a passo para leigo, kit em
  `sistema/deploy/`: compose de produção, Caddy com HTTPS e cabeçalhos de segurança, scripts de instalação,
  segredos, atualização, backup cifrado com rotação e restauração guiada, timer do backup às 02:30).
- **Decisão (14/11/2026):** o sistema é **só do escritório** (não será vendido), com **5 usuários** (sócios e
  empregados), e roda **somente no VPS KVM 1 da Hostinger** (1 vCPU, 4 GB de RAM, 50 GB NVMe, Ubuntu 24.04),
  domínio **efficio.com.br** no registro.br, e-mail do escritório na Hostinger (SMTP). PostgreSQL 16 + API +
  Caddy num Docker Compose, uma instância, sem Redis (limite de requisições em memória) e sem AWS.
- As imagens são construídas no próprio VPS (`deploy/scripts/atualizar.sh`, uma por vez, cabe em 4 GB + 2 GB de
  swap); o CI valida o compose e os scripts e constrói a imagem do site a cada push (job `deploy-kit`).
- Chave de criptografia local (`KEY_PROVIDER=local`, no `.env` com chmod 600) com cópia offline obrigatória
  guardada pelo dono, junto com a senha dos backups. E-mail por SMTP (`MAILER=smtp`), MFA obrigatório
  (`REQUIRE_MFA=true`), cadastro só por convite, agendador interno (`JOBS_ENABLED=true`).
- Backups: diário cifrado no VPS (14 diários + 8 semanais), cópia opcional para Google Drive/OneDrive (rclone),
  backups semanais do painel Hostinger como camada extra e teste de restauração mensal (`restaurar.sh --teste`).
- [deploy-aws.md](deploy-aws.md) fica como **alternativa não usada** (SaaS multi-assinante na AWS), mantida como
  referência de segurança.

---

## 6. Anotado para fazer

### Solicitar documentos ao cliente por WhatsApp e e-mail — pedido de 02/12/2026
Nas tarefas que dependem de documentos do cliente, um botão **Solicitar** envia o pedido por WhatsApp
ou e-mail, com a mensagem do modelo padrão (Parâmetros, com campos preenchidos pela tarefa). Ao
solicitar, o sistema registra **a data do envio e o meio** (controle de quando foi pedido) e a tarefa
passa para **Aguardando cliente** (envio dos documentos), seguindo o fluxo padrão a definir. Liga com
o item 1 (WhatsApp/e-mail e modelos de mensagem) e com o portal (o cliente vê e responde ao pedido).

### Entregas pendentes anotadas (02/12/2026)
- Anexo da tarefa no Google Drive do escritório (`EFFICIO CONTABILIDADE/[EMPRESA]/[DEPARTAMENTO]/[ANO]/[MÊS]`)
  e envio ao cliente por link de 30 dias com protocolo de acesso/download (substitui o OneDrive do item 1).
- "Concluir com envio por e-mail" / "Concluir com envio pelo WhatsApp" (ID do grupo no cadastro do cliente).
- Calendário de obrigações federais e estaduais importado dos portais oficiais, exibido na landing page.

### Entradas por forma de recebimento (conferência com o extrato) — pedido de 20/11/2026 · **feito em 21/11/2026** (itens 1 e 2: Relatórios → Recebimentos e forma de recebimento na baixa; item 3 segue aberto)
Objetivo: nos relatórios financeiros, ver o total que **entrou** por forma de recebimento (Pix, boleto,
TED/DOC, dinheiro, cartão…) e por conta, para conferir com o extrato bancário depois de dar baixa nos
honorários e lançar receitas.

O que já existe (verificado em 20/11/2026):
- O lançamento tem o campo "Forma de pagamento" (`transactions.paymentMethod`), também nas receitas; os
  honorários gerados entram como boleto por padrão (`fee-charges/service.ts`), editável no lançamento.
- Relatórios → Visão geral e Dashboard inteligente mostram "Formas de pagamento" **só das despesas** e pela
  competência (não pela data em que o dinheiro entrou).
- A baixa rápida (👍 pago) confirma data e valor (juros/multa), mas **não pergunta a forma de recebimento**.

A fazer:
1. Na baixa (honorário ou receita), perguntar/confirmar a forma de recebimento e a conta (pré-preenchidas).
2. Relatório "Entradas por forma de recebimento": período pela **data do recebimento** (`paidAt`), totais por
   forma e por conta, com a lista de lançamentos de cada grupo e exportação (CSV/PDF), e o saldo do extrato
   da conta no período ao lado para conferir (diferença destacada).
3. ~~Marcar lançamentos como "conferido com o extrato" (conciliação simples)~~ — **feito em 23/11/2026**:
   caixa em cada recebimento, "Conferir dia" e "Conferir os N exibidos" em Relatórios → Recebimentos,
   filtro Conferidos/A conferir, total conferido por conta e coluna no CSV. A marca sai sozinha se o
   pagamento mudar (migração 0028). Próximo passo possível: sugerir a conferência a partir do OFX/Open Finance.
