# Instalação no VPS Hostinger KVM 1 (produção do escritório)

Guia passo a passo para colocar o Efficio no ar em **https://efficio.com.br**, num único VPS da
Hostinger, para os 5 usuários do escritório. Cada passo tem o comando para copiar e uma forma de
conferir se deu certo. Reserve cerca de 2 horas na primeira vez.

```
Internet ──► Caddy (HTTPS automático, site e /api) ──► API (Node) ──► PostgreSQL
             portas 80/443                              rede interna   rede interna, sem porta aberta
```

Tudo roda em Docker (`sistema/deploy/docker-compose.prod.yml`): o banco não é acessível de fora, a
API e o Caddy rodam sem privilégios de administrador e com o disco somente leitura, os anexos ficam
dentro do banco e o backup diário sai cifrado. Os arquivos do kit estão em `sistema/deploy/`.

> Convenções: linhas que começam com `PS>` são digitadas no **PowerShell do seu computador**; as
> demais, **no servidor** (dentro da conexão SSH). Troque `IP-DO-VPS` pelo IP mostrado no painel da
> Hostinger (hPanel → **VPS** → seu servidor → visão geral).

## Resumo (revisado em 25/11/2026)

| # | Passo | Onde | Tempo |
|---|-------|------|-------|
| 1 | Contratar o VPS **KVM 1** com Ubuntu 24.04 e ativar as duas etapas nas contas | Hostinger, registro.br, Cloudflare, Google Admin, GitHub | 15 min |
| 2 | Criar a chave SSH e cadastrá-la no VPS | seu computador + hPanel | 10 min |
| 3 | Apontar `efficio.com.br` e `www` para o IP do VPS (a zona DNS está no **Cloudflare**) | Cloudflare | 10 min + propagação |
| 4 | Preparar o servidor (`install.sh`: firewall, fail2ban, Docker, SSH só com chave) | servidor | 20 min |
| 5–6 | Gerar os segredos e configurar o e-mail que o sistema envia (Google: senha de app) | servidor + conta Google | 15 min |
| 7 | Subir o sistema (`atualizar.sh`: banco, migrações até a 0029, HTTPS automático) | servidor | 5–15 min |
| 8 | Criar o proprietário, ativar as duas etapas e convidar a equipe | servidor + navegador | 15 min |
| 9–10 | Ligar o backup diário, testar a restauração, cópia no Drive e monitoramento | servidor + navegador | 30 min |
| 12 | Conferir o checklist de segurança | — | 10 min |

O sistema só fica acessível depois do passo 7. Até lá, o domínio pode continuar como está, e o e-mail
do escritório não é afetado em nenhum passo.

## 1. O que você precisa antes

- VPS **KVM 1** com **Ubuntu 24.04 LTS** (sistema limpo; reinstale pelo painel se tiver outro).
- Acesso ao **registro.br** (domínio `efficio.com.br`), à conta da **Hostinger** e ao **GitHub**
  (repositório privado `israelxcosta/efficio`).
- A conta que vai **enviar os e-mails do sistema** (ex.: `nao-responda@efficio.com.br`). No Google
  (Gmail / Google Workspace, inclusive o G Suite legado) ela precisa de **verificação em duas etapas** e
  de uma **senha de app** (passo 6). Na Hostinger, basta a senha da caixa.
- Um **gerenciador de senhas** (Bitwarden, 1Password…) ou um caderno guardado em local seguro.
- Ative a **verificação em duas etapas** na Hostinger, no registro.br, no Cloudflare, no admin.google.com e no GitHub: quem entra
  nessas contas controla o servidor e o domínio.
- **Uma branch `main` com a versão a publicar.** O servidor instala e atualiza a partir da `main`.
  Em 25/11/2026 o repositório ainda **não tinha `main`**: a branch padrão era a da landing page
  (`claude/efficio-landing-page-kvpkf5`) e o sistema estava em `claude/zealous-maxwell-81aseb`. No
  GitHub, crie a `main` a partir de `claude/zealous-maxwell-81aseb` (botão de branches → digite `main`
  → "Create branch main from claude/zealous-maxwell-81aseb") e, em **Settings → General → Default
  branch**, escolha `main`. As próximas versões entram na `main` por pull request.

## 2. Chave SSH (entrar no servidor sem senha)

1. No seu computador (Windows 10/11), abra o PowerShell e crie a chave. Aceite o local sugerido
   com Enter e, quando pedir a **frase-senha** (passphrase), crie uma e guarde-a no gerenciador de
   senhas: a chave dá acesso total ao servidor, e sem a frase-senha quem copiar o arquivo entra.
   ```
   PS> ssh-keygen -t ed25519 -C "efficio-meu-computador"
   PS> Get-Content $HOME\.ssh\id_ed25519.pub
   ```
   Para digitar a frase-senha só uma vez por sessão do Windows, ligue o agente (PowerShell **como
   administrador**) e adicione a chave:
   ```
   PS> Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent
   PS> ssh-add
   ```
2. Copie a linha mostrada (começa com `ssh-ed25519`). No painel da Hostinger, abra o VPS, procure
   **Chaves SSH** e adicione essa chave (ou informe-a ao reinstalar o Ubuntu 24.04).
3. Teste: `PS> ssh root@IP-DO-VPS` deve entrar **sem pedir a senha do servidor**.

A chave privada (`id_ed25519`, sem `.pub`) nunca sai do seu computador.

## 3. DNS: apontar o domínio para o VPS

### 3.1 Descubra onde a zona DNS é editada

> **Efficio hoje (03/12/2026):** a zona está no **Cloudflare**, com SPF `-all`, DKIM 2048 e DMARC
> `p=reject`: veja `docs/infra-dns-email.md` e não use os valores de exemplo abaixo (`~all`, `quarantine`),
> que enfraqueceriam a proteção do domínio. Registros A em **DNS only**.

No **registro.br**, entre com sua conta → **Domínios** → `efficio.com.br` → veja a seção **DNS**:

- **Os servidores DNS são `ns1.dns-parking.com` e `ns2.dns-parking.com`**: a zona é da **Hostinger**
  (é o caso mais comum quando o e-mail do escritório está na Hostinger). Edite em **hPanel →
  Domínios → `efficio.com.br` → DNS / Nameservers → Gerenciar registros DNS** e **não mude** os
  servidores DNS no registro.br.
- **O registro.br oferece "Configurar zona DNS"** (você usa o DNS do próprio Registro.br): edite a zona
  ali. Se só aparecer o modo simples, ative o **modo avançado** para poder criar registros A.
- **Outro provedor** (Cloudflare, hospedagem antiga…): edite a zona nesse provedor, ou passe a usar um
  dos dois acima. Antes de trocar, copie todos os registros de e-mail (MX, TXT, CNAME).

Na dúvida, não troque os servidores DNS: só edite os registros onde a zona já está.

**E-mail no Google (Gmail / Workspace / G Suite legado):** a zona costuma ficar no **registro.br** e já
tem os registros do Google:
- **MX**: `ASPMX.L.GOOGLE.COM` e outros, ou um único `SMTP.GOOGLE.COM`;
- **TXT de SPF**: `v=spf1 include:_spf.google.com ~all`;
- talvez **DKIM** (`google._domainkey`) e **DMARC** (`_dmarc`).

Eles continuam como estão: você só acrescenta os dois registros A abaixo.

### 3.2 Registros a criar ou ajustar

| Tipo | Nome | Valor | TTL |
|------|------|-------|-----|
| A | (vazio / `@` / `efficio.com.br`) | IP-DO-VPS | 3600 (ou o padrão) |
| A | `www` | IP-DO-VPS | 3600 (ou o padrão) |

- **Apague** qualquer outro registro A, AAAA ou CNAME de `efficio.com.br` e `www` que aponte para
  outro lugar (hospedagem antiga, "parking", site padrão da Hostinger).
- **Não crie AAAA (IPv6)** por enquanto. Com o Docker padrão, um acesso por IPv6 chegaria à API sem o
  IP real da pessoa, e a proteção contra tentativas de senha (limite por IP) ficaria cega.
- **Não mexa** nos registros de e-mail: MX, TXT (SPF, DKIM, DMARC) e CNAMEs do provedor (Google,
  Hostinger) continuam como estão.
- Opcional, se o painel oferecer: `CAA` em `efficio.com.br` com `0 issue "letsencrypt.org"`.

Conferir (pode levar de minutos a algumas horas): `PS> nslookup efficio.com.br` e
`PS> nslookup www.efficio.com.br` mostram o IP do VPS. Também dá para conferir em dnschecker.org
(registro A). O passo 7 só emite o certificado HTTPS depois que o DNS já aponta para o VPS.

## 4. Preparar o servidor

Entre como root (`PS> ssh root@IP-DO-VPS`) e rode, um bloco por vez:

```bash
# 4.1 Git, usuário "efficio" e a pasta do sistema
apt-get update && apt-get install -y git
id efficio >/dev/null 2>&1 || adduser --disabled-password --gecos "Efficio" efficio
install -d -o efficio -g efficio -m 750 /opt/efficio
install -d -o efficio -g efficio -m 700 /home/efficio/.ssh

# 4.2 Chave de deploy (só leitura) para o servidor baixar o código do GitHub
sudo -u efficio ssh-keygen -t ed25519 -N "" -C "efficio-vps-deploy" -f /home/efficio/.ssh/id_ed25519
cat /home/efficio/.ssh/id_ed25519.pub
```

No GitHub: repositório → **Settings → Deploy keys → Add deploy key**. Título `VPS Hostinger`, cole a
linha mostrada e **deixe desmarcado "Allow write access"**.

```bash
# 4.3 Baixar o código. Na pergunta "Are you sure you want to continue connecting", confira se a
# impressão digital é SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU (a oficial do GitHub) e digite yes.
sudo -u efficio git clone --branch main git@github.com:israelxcosta/efficio.git /opt/efficio/app

# 4.4 Preparação completa (atualizações automáticas, firewall, fail2ban, Docker, swap, SSH seguro)
bash /opt/efficio/app/sistema/deploy/scripts/install.sh
```

> **Alternativa sem GitHub no servidor (pacote ZIP).** Em vez dos passos 4.2 e 4.3, você pode enviar o
> pacote `efficio-vAAAA.MM.N.zip` (gerado a partir da versão final, sem senhas nem arquivos de
> teste) do seu computador para o servidor:
>
> ```
> PS> scp .\efficio-vAAAA.MM.N.zip root@IP-DO-VPS:/opt/efficio/
> ```
> ```bash
> apt-get install -y unzip
> cd /opt/efficio && unzip -q efficio-vAAAA.MM.N.zip    # cria /opt/efficio/app
> chown -R efficio:efficio /opt/efficio/app && cat /opt/efficio/app/sistema/VERSAO.txt
> ```
> Depois siga no 4.4. Nesse modo o servidor não precisa de chave de deploy nem de acesso ao GitHub, e o
> `atualizar.sh` reconhece que não há git (veja "Atualizar por pacote ZIP" no passo 11).

O `install.sh` pede uma senha para o usuário `efficio` (é a senha do `sudo`; guarde-a). No fim ele
**desliga o login como root e por senha** no SSH.

**Antes de fechar a janela do root**, abra outro PowerShell e teste: `PS> ssh efficio@IP-DO-VPS`.
Entrou? Então feche a janela antiga. A partir daqui use sempre `ssh efficio@IP-DO-VPS`.

Conferir: `sudo ufw status` mostra só 22, 80 e 443; `docker --version` responde;
`ssh root@IP-DO-VPS` agora é recusado.

## 5. Criar os segredos

```bash
cd /opt/efficio/app/sistema/deploy
./scripts/gerar-segredos.sh
```

O script pergunta, com o padrão entre colchetes (Enter aceita):
- o domínio: `efficio.com.br`;
- o e-mail que **envia** os e-mails do sistema: `nao-responda@efficio.com.br`;
- o e-mail que recebe os avisos do certificado HTTPS: `contato@efficio.com.br`, uma caixa que alguém lê;
- onde ficam os e-mails: `google` ou `hostinger`;
- a senha: no Google, a **senha de app** do passo 6, não a senha normal.

Se ainda não tiver a senha de app, aperte Enter e preencha depois. O script cria o arquivo `.env`, que
só o usuário `efficio` consegue ler.

**Copie para o gerenciador de senhas as duas linhas do quadro "ATENÇÃO"** (chave mestra e senha dos
backups) e, de preferência, o `.env` inteiro (`cat .env`). Sem a chave mestra **e** a senha dos
backups, nenhum backup pode ser restaurado se o servidor for perdido. Depois limpe a tela: `clear`.

## 6. E-mail que o sistema envia

O sistema manda convites, links de redefinição de senha e avisos. Ele **nunca envia senhas**.

### 6.1 Google (Gmail / Google Workspace / G Suite legado)

Use uma conta só para isso, como `nao-responda@efficio.com.br`.

1. **Verificação em duas etapas na conta** `nao-responda@`:
   - Entre com ela em myaccount.google.com → **Segurança** → **Verificação em duas etapas** e ative.
   - Se a opção não aparecer, libere no Admin do Google (admin.google.com, como administrador):
     **Segurança → Autenticação → Verificação em duas etapas → Permitir que os usuários ativem a
     verificação em duas etapas**.
2. **Senha de app**:
   - Ainda nessa conta, em myaccount.google.com, procure **Senhas de app** na busca do topo.
   - Crie uma com o nome `Efficio` e copie as 16 letras. Os espaços não importam.
   - Ela só aparece uma vez. Guarde no gerenciador de senhas.
3. **No servidor**, se não colou a senha no passo 5, rode `nano .env` e confira:
   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_USER=nao-responda@efficio.com.br
   SMTP_PASSWORD='as16letrasdasenhadeapp'   # entre aspas simples, sem espaços
   MAIL_FROM=nao-responda@efficio.com.br
   ```
   Para salvar e sair: `Ctrl+O`, Enter, `Ctrl+X`.
4. **Para não cair no spam (DKIM):**
   - No Admin do Google: **Apps → Google Workspace → Gmail → Autenticar e-mail** → **Gerar novo
     registro** (2048 bits).
   - Crie no registro.br o **TXT** `google._domainkey` com o valor mostrado.
   - Volte ao Admin e clique em **Iniciar autenticação**. Se já aparecer "Autenticando e-mail", isso já
     está feito.
   - Confira também se existe o TXT de SPF `v=spf1 include:_spf.google.com ~all`.

Se o envio falhar com "Application-specific password required" ou "Username and Password not
accepted", a senha usada não é a senha de app, ou a verificação em duas etapas está desligada.

### 6.2 Hostinger (alternativa)

Use `smtp.hostinger.com`, porta `465`, com a senha da própria caixa. O remetente precisa ser a mesma
caixa (ou um alias dela), senão os e-mails caem no spam ou são recusados.

## 6.1 Google Drive do escritório (opcional)

Para copiar os anexos das tarefas para o Drive (`EFFICIO CONTABILIDADE/<cliente>/<departamento>/<ano>/<mês>`):

1. https://console.cloud.google.com com a conta do Google Workspace do escritório → **Novo projeto**
   ("Efficio").
2. **APIs e serviços → Biblioteca** → "Google Drive API" → **Ativar**.
3. **Tela de consentimento OAuth** → tipo **Interno** → nome "Efficio", e-mail de suporte → Salvar.
4. **Credenciais → Criar credenciais → ID do cliente OAuth** → tipo **Aplicativo da Web** →
   URI de redirecionamento autorizado: `https://efficio.com.br/api/public/drive/google/callback`.
5. Copie o **ID do cliente** e a **chave secreta** para o `.env` do servidor (`nano .env`):
   `GOOGLE_CLIENT_ID=...` e `GOOGLE_CLIENT_SECRET=...`, depois `./scripts/atualizar.sh`.
6. No sistema, com o proprietário: **Configurações → Integrações → Conectar Google Drive**.

A chave secreta é um segredo: não mande print dela nem a cole em conversas.

## 7. Subir o sistema

```bash
cd /opt/efficio/app/sistema/deploy
./scripts/atualizar.sh
```

Na primeira vez leva de 5 a 15 minutos (constrói as imagens no próprio VPS). O script cria o banco,
aplica as migrações, sobe tudo e confere a saúde. Termina com `OK: https://efficio.com.br responde`
e a lista dos serviços `db`, `api` e `caddy` como `healthy` (o `migrate` e o `grants` aparecem como
`Exited (0)`, que é o normal: rodam e terminam).

Conferir no navegador: `https://efficio.com.br` abre a tela de login com cadeado;
`http://efficio.com.br` e `https://www.efficio.com.br` redirecionam para `https://efficio.com.br`.

## 8. Primeiro acesso: proprietário, duas etapas e convites

**Ninguém recebe senha por e-mail.** Cada pessoa cria a própria senha por um link de uso único.

1. **Você (proprietário)**: no servidor, rode:
   ```bash
   cd /opt/efficio/app/sistema/deploy
   docker compose -f docker-compose.prod.yml exec api node dist/bootstrap-owner.js \
     --email voce@efficio.com.br --name "Seu Nome" --workspace "Nome do Escritório"
   ```
   O comando cria a sua conta **sem senha** e mostra **na tela** um link (não vai por e-mail).
   - Abra o link em até **30 minutos** e defina a sua senha.
   - Se ele expirou, rode de novo com `--reset-link` no lugar de `--name` e `--workspace`.
2. **Verificação em duas etapas (obrigatória)**:
   - No primeiro login, o sistema mostra um QR code.
   - Leia com o Google Authenticator ou o Microsoft Authenticator no celular.
   - Guarde os códigos de recuperação, se forem mostrados.
3. **A equipe**:
   - Em **Configurações → Convidar pessoa**, informe o e-mail de cada um.
   - Cada pessoa recebe um e-mail de `nao-responda@efficio.com.br` com o link do convite, que vale
     **7 dias**.
   - Pelo link, ela cria a própria senha e configura as duas etapas.
   - O cadastro público fica desligado: só entra quem for convidado.
4. **Esqueceu a senha?** Pela tela de login, em "Esqueci minha senha", chega um link que vale 30 minutos.

## 9. Backup diário (e teste de restauração)

O backup roda **a cada 4 horas** (02:30, 06:30, 10:30, 14:30, 18:30 e 22:30): copia o banco inteiro
(inclusive anexos), cifra com a senha dos backups e guarda em `/opt/efficio/backups` os **de 4 em 4
horas dos últimos 3 dias** (`horarios/`), **14 diários** (`diarios/`, o primeiro de cada dia) e **8
semanais** (`semanais/`). Leva segundos, com prioridade baixa: o sistema não fica lento.

```bash
# 9.1 Ligar o agendamento e fazer o primeiro backup agora
sudo systemctl enable --now efficio-backup.timer
sudo systemctl start efficio-backup.service
journalctl -u efficio-backup --since today --no-pager | tail -5     # deve terminar em "Backup concluído."
systemctl list-timers efficio-backup.timer                          # próxima execução

# 9.2 TESTE DE RESTAURAÇÃO (obrigatório agora e depois uma vez por mês)
cd /opt/efficio/app/sistema/deploy
./scripts/restaurar.sh --teste
```

O teste restaura o backup mais recente num banco separado, mostra quantos usuários, clientes e
lançamentos ele tem e apaga o banco de teste. O sistema em uso não é tocado.

### 9.3 Cópia fora do servidor (recomendado)

Um backup que só existe no próprio VPS some junto com ele. Use o **Google Drive** (preferível: o
acesso pode ficar restrito à pasta de backups) ou o OneDrive:

1. No seu computador: `PS> winget install Rclone.Rclone` (feche e abra o PowerShell depois).
2. No servidor: `rclone config` → `n` (novo) → nome `gdrive` (ou `onedrive`) → tipo `drive`
   (ou `onedrive`) → `client_id`/`client_secret` em branco → no Google Drive escolha o escopo
   **`drive.file`** (o rclone só enxerga os arquivos que ele mesmo criou) → "Use web browser…?"
   responda **`n`**.
3. O servidor mostra um comando `rclone authorize "drive" "..."`: rode-o **no PowerShell do seu
   computador**, faça login no navegador, copie o código que aparecer e cole no servidor. No
   OneDrive, escolha "OneDrive Personal". Finalize com `y` e `q`.
4. Teste: `rclone mkdir gdrive:Efficio-backups && rclone lsd gdrive:`.
5. No `.env`: `RCLONE_REMOTE=gdrive:Efficio-backups`. Rode `sudo systemctl start efficio-backup.service`
   e confira se o arquivo apareceu no Drive. O primeiro backup do dia vai para `diarios/` e, aos
   domingos, também para `semanais/` do destino.
6. **Retenção no destino** (desligada por padrão: `RCLONE_KEEP_DAYS=0` e `RCLONE_KEEP_WEEKLY_DAYS=0`,
   o servidor nunca apaga as cópias de fora, como decidido em 14/12/2026; quem tomar o servidor não apaga
   os backups do Drive com a chave que fica nele). Se o Drive encher, ligue com, por exemplo,
   `RCLONE_KEEP_DAYS=60` e `RCLONE_KEEP_WEEKLY_DAYS=365`: depois de cada cópia que dá certo, o `backup.sh`
   apaga só `efficio-*.dump.gpg` mais velhos que esses dias em `diarios/` e `semanais/`, sempre dentro
   da pasta do `RCLONE_REMOTE`. O `RCLONE_REMOTE` precisa ter uma pasta (`gdrive:Efficio-backups`); `gdrive:` puro
   é recusado para nunca apontar para a raiz do Drive. `0` desliga a retenção daquela pasta. Antes de
   confiar, simule: `./scripts/backup.sh --simular-retencao` (lista o que seria apagado, sem apagar;
   o mesmo vale com `RCLONE_DRY_RUN=1` no `.env`). Se o apagamento falhar (por exemplo, chave sem
   permissão de apagar), o backup não é considerado falho: sai um aviso no journal e o destino passa a
   crescer, então confira o Drive de vez em quando.

Atenção: a autorização do OneDrive dá acesso a **todo** o OneDrive da conta. Se usar o OneDrive,
prefira uma conta Microsoft só para os backups. Os arquivos saem cifrados; sem a senha dos backups
ninguém os lê.

### 9.3.1 LGPD: retenção dos backups e transferência internacional

- **Dados excluídos continuam nos backups.** Excluir um cliente, contato, anexo ou usuário no sistema
  não o apaga dos backups já feitos: ele some do servidor em até ~8 semanas (14 diários + 8 semanais).
  No Drive/OneDrive fica até você apagar as cópias antigas (padrão) ou, com a retenção ligada, até
  `RCLONE_KEEP_DAYS` dias (diários) e `RCLONE_KEEP_WEEKLY_DAYS` dias (semanais; ex.: **365 dias**). Registre esse prazo na política de privacidade e no registro de
  operações (ROPA). Num pedido de eliminação (art. 18, VI), responda que os dados saem da base na
  hora e dos backups cifrados quando eles vencerem, e que nunca voltam para a base ativa. Se um
  backup antigo for restaurado, aplique de novo as exclusões feitas depois da data dele.
- **Google Drive e OneDrive são transferência internacional de dados** (LGPD art. 33; Resolução
  CD/ANPD nº 19/2024): os servidores do Google e da Microsoft ficam fora do Brasil. Os arquivos saem
  cifrados (AES-256, a senha fica só com o escritório), mas a transferência existe mesmo assim.
  Registre na política de privacidade e no ROPA o fornecedor, a finalidade (cópia de segurança), o
  mecanismo (cláusulas contratuais padrão / termos de proteção de dados do fornecedor) e o prazo de
  365 dias. Para evitar a transferência, use um destino no Brasil (por exemplo, um bucket S3 em
  `sa-east-1` via rclone) e documente essa escolha.
- Os logs de acesso do Caddy (`docker compose logs caddy`) não guardam tokens dos links, querystrings,
  User-Agent, Referer nem cookies, e o IP fica truncado (/24 IPv4, /48 IPv6). A rotação local é de
  5 arquivos de 10 MB por contêiner (`x-logging` no `docker-compose.prod.yml`).

### 9.4 Camadas extras

- **Backups semanais do painel Hostinger** (do disco inteiro do VPS): mantenha ativos. São uma
  camada a mais, não substituem os diários (são semanais e ficam na própria Hostinger).
- **Aviso local se o backup falhar**: quando um backup agendado falha, o systemd grava um alerta
  crítico no journal e cria `/opt/efficio/BACKUP_FALHOU`; o `./scripts/atualizar.sh` mostra um AVISO
  enquanto esse arquivo existir (ele some sozinho quando um backup dá certo). O aviso só aparece quando
  você atualiza, então use também o monitor abaixo.
- **Aviso se o backup falhar** (grátis): crie um "check" diário em healthchecks.io e coloque a URL de
  ping em `BACKUP_PING_URL` no `.env`. Se um dia o backup não rodar, você recebe um e-mail.

### 9.5 Trocar senhas e chaves

Troque quando alguém com acesso ao servidor sair, se houver suspeita de vazamento e, por rotina, uma
vez por ano. Depois de editar o `.env` (`nano .env`), rode `./scripts/atualizar.sh`.

| O quê | Como |
|---|---|
| Senha de app do Google (`SMTP_PASSWORD`) | myaccount.google.com → Senhas de app: crie uma nova, cole no `.env` e apague a antiga. |
| Sessões (`JWT_SECRET`) | `openssl rand -base64 48 \| tr -d '\n'` e cole no `.env`. Todos precisam entrar de novo. |
| Senha do login da API (`EFFICIO_DB_PASSWORD`) | Gere com `openssl rand -hex 32`, rode `docker compose -f docker-compose.prod.yml exec -T db psql -U postgres -c "ALTER ROLE efficio PASSWORD 'NOVA'"`, depois troque no `.env`. O mesmo vale para `EFFICIO_OWNER_DB_PASSWORD` (papel `efficio_owner`) e `POSTGRES_PASSWORD` (papel `postgres`). Rode `clear` em seguida. |
| Senha dos backups | Gere uma nova (`openssl rand -base64 32 \| tr -d '\n'`) no arquivo de `BACKUP_PASSPHRASE_FILE`. Os backups antigos continuam abrindo **só com a senha antiga**: guarde-a no gerenciador de senhas até o último deles vencer (365 dias). |
| Chave mestra (`ENCRYPTION_MASTER_KEY`) | **Não troque**: ela abre os dados cifrados e os backups. A troca exige recifrar as chaves de cada escritório e ainda não tem ferramenta. Se ela vazar, fale com o suporte técnico antes de qualquer passo. |

O rclone do servidor apaga do Drive as cópias vencidas (item 6 da seção 9.3) e, por isso, quem tomar
o servidor também pode apagá-las. Por isso, use uma conta Google só para os backups e lembre que a lixeira do Drive guarda o que
foi apagado por 30 dias. Os backups semanais do painel Hostinger (9.4) ficam fora do alcance do
servidor.

## 10. Monitoramento (grátis)

No **UptimeRobot** (uptimerobot.com), crie um monitor HTTP(s) para
`https://efficio.com.br/api/health/ready` a cada 5 minutos, com alerta por e-mail (e app no
celular). Esse endereço testa o site, o certificado, a API e o banco de uma vez. Ative também o
aviso de vencimento de certificado (o Caddy renova sozinho; o aviso só dispara se algo travar).

## 11. Atualizar o sistema

Quando houver versão nova no GitHub (`main`):

```bash
cd /opt/efficio/app/sistema/deploy
./scripts/atualizar.sh
```

Prefira fora do expediente. As migrações do banco são aplicadas automaticamente. O sistema fica fora
do ar só alguns segundos no reinício da API. Se algo falhar, o script mostra os registros e o
sistema anterior continua rodando quando o erro é no build.

**Migrações 0026/0027 (campos cifrados): automático.** Elas passam a recusar texto claro nos campos
cifrados (dados dos clientes e notas). O serviço `migrate` cifra o que for antigo e, em seguida,
valida as regras sozinho. Para conferir, depois do `atualizar.sh`:

```bash
cd /opt/efficio/app/sistema/deploy
docker compose -f docker-compose.prod.yml logs migrate | grep -E "encryption backfill|deferred checks"
```

- Instalação nova (sem dados antigos): não aparece nada de backfill; está tudo certo.
- `✔ deferred checks: 6 validated`: validado; não há nada a fazer.
- `✖ … not validated`: sobrou texto claro; rode o `atualizar.sh` de novo e, se repetir, peça ajuda.

Só se o log mostrar `encryption backfill: … N rows encrypted` com N maior que zero (havia dados
antigos em texto claro), rode uma vez, fora do expediente (trava as tabelas por alguns segundos),
para apagar do disco as cópias antigas:

```bash
docker compose -f docker-compose.prod.yml exec -T db psql -U postgres -d efficio -c "SET ROLE efficio_owner" \
  -c "VACUUM FULL contacts, transactions, goals, goal_contributions, recurrences"
```

As atualizações de segurança do Ubuntu e do Docker (Engine, containerd e runc) são automáticas, com
reinício automático às 04:30 quando o kernel exigir; os contêineres continuam no ar durante a troca
do Docker (`live-restore`). As imagens base (PostgreSQL, Node, Caddy) são atualizadas no repositório
e só chegam ao servidor com um pacote novo: instale um pacote atualizado **ao menos uma vez por
mês**, mesmo sem novidades no sistema.

### Atualizar por pacote ZIP (instalação sem GitHub)

1. Envie o pacote novo: `PS> scp .\efficio-vAAAA.MM.N.zip efficio@IP-DO-VPS:/opt/efficio/`
2. No servidor, extraia **por cima**, preservando o `.env` (ele não vem no pacote) e confira a versão:
   ```bash
   cd /opt/efficio && unzip -q -o efficio-vAAAA.MM.N.zip && cat app/sistema/VERSAO.txt
   cd /opt/efficio/app/sistema/deploy && ./scripts/atualizar.sh
   ```
   Arquivos que saíram de uma versão para outra podem sobrar, mas não atrapalham (o build usa só o que o
   sistema importa). Para uma pasta limpa: renomeie `app` para `app-anterior`, extraia o pacote novo, copie
   `app-anterior/sistema/deploy/.env` para o mesmo lugar em `app` e rode o `atualizar.sh`.

## 12. Checklist final de segurança

- [ ] `ssh root@IP-DO-VPS` é recusado; `ssh efficio@IP-DO-VPS` entra só com a chave.
- [ ] `sudo ufw status` mostra apenas 22, 80 e 443.
- [ ] `PS> Test-NetConnection IP-DO-VPS -Port 5432` → `TcpTestSucceeded : False` (banco fechado).
- [ ] `docker compose -f docker-compose.prod.yml ps`: db, api e caddy `healthy`; só o caddy com portas.
- [ ] https://efficio.com.br com cadeado; http e www redirecionam. Notas **A** em
      securityheaders.com e ssllabs.com/ssltest.
- [ ] Os 5 usuários entram com senha **e** verificação em duas etapas; ninguém consegue se
      cadastrar sem convite.
- [ ] Chave mestra, senha dos backups e o `.env` guardados **fora** do servidor.
- [ ] Backup de hoje existe, `restaurar.sh --teste` passou e a cópia aparece no Drive/OneDrive.
- [ ] UptimeRobot alertando; `sudo fail2ban-client status sshd` responde;
      `systemctl is-active unattended-upgrades` = `active`.
- [ ] Verificação em duas etapas ativa na Hostinger, no registro.br, no Cloudflare, no admin.google.com e no GitHub.

## 13. Se o sistema cair

1. **Ver o estado** (como `efficio`, em `/opt/efficio/app/sistema/deploy`):
   ```bash
   docker compose -f docker-compose.prod.yml ps
   docker compose -f docker-compose.prod.yml logs --tail 100 api      # ou caddy, db
   free -h; df -h /
   ```
2. **Reiniciar tudo**: `docker compose -f docker-compose.prod.yml up -d` (ou `sudo reboot`; tudo volta
   sozinho depois do reinício).
3. **Sem cadeado / certificado**: confira o DNS (passo 3) e se as portas 80/443 estão liberadas;
   veja `logs caddy`.
4. **Disco cheio**: `docker system df` e `docker image prune -a` (apaga imagens sem uso; o sistema
   continua). Backups antigos já são apagados sozinhos.
5. **Atualização com problema**: volte para a versão anterior.
   - **Instalação por ZIP (o caso do Efficio):** guarde sempre o ZIP da versão anterior. Para voltar:
     `cd /opt/efficio && mv app app-com-problema && unzip -q efficio-vANTERIOR.zip && cp app-com-problema/sistema/deploy/.env app/sistema/deploy/.env && cd app/sistema/deploy && ./scripts/atualizar.sh`.
     Se a versão nova já tinha mudado o banco (migração nova), restaure antes o backup feito pelo
     próprio `atualizar.sh` logo antes de migrar (item 7, pasta `horarios/`).
   - **Instalação por git:** `git -C /opt/efficio/app log --oneline -5`, depois
     `git -C /opt/efficio/app checkout <código>` e `./scripts/atualizar.sh --sem-git`; com banco já
     migrado, restaure o backup (item 7). Para voltar ao normal: `git -C /opt/efficio/app checkout main`.
6. **E-mails não chegam**: confira `SMTP_*` no `.env`, rode `./scripts/atualizar.sh --sem-git` e veja
   `logs api`. Entre na conta remetente pelo webmail (Gmail ou Hostinger) e confira se ela funciona e se
   a senha de app continua válida.
7. **Restaurar um backup** (dados apagados por engano, banco corrompido):
   `./scripts/restaurar.sh` (mais recente) ou `./scripts/restaurar.sh /opt/efficio/backups/diarios/<arquivo>`.
   Ele restaura num banco novo, mostra as contagens e só troca o banco em uso se você digitar
   `RESTAURAR`; o banco anterior fica guardado.
8. **Servidor perdido** (VPS apagado/corrompido): crie/reinstale o VPS com Ubuntu 24.04 e refaça os
   passos 2 a 4. Em vez do passo 5, recrie o `.env` com o conteúdo guardado
   (`nano /opt/efficio/app/sistema/deploy/.env`, depois `chmod 600 .env`) e grave a senha dos
   backups em `/opt/efficio/segredos/backup.senha` (`chmod 600`). Rode `./scripts/atualizar.sh`,
   traga o backup (`rclone copy gdrive:Efficio-backups/diarios/<arquivo> /opt/efficio/backups/diarios/`)
   e rode `./scripts/restaurar.sh`. A **chave mestra precisa ser a mesma** da época do backup.

## Referência rápida

| Arquivo | Para quê |
|---------|----------|
| `deploy/docker-compose.prod.yml` | serviços db, migrate, grants, api e caddy, redes e limites de memória |
| `deploy/web.Dockerfile` + `deploy/Caddyfile` | imagem do Caddy com o site; HTTPS, cabeçalhos de segurança (CSP gerada do build), cache, proxy `/api` |
| `deploy/db-init/10-efficio.sh` | na 1ª subida: `efficio_owner` (dono do banco, só migrações), `efficio` (login da API, dono de nada) e o papel do RLS |
| `deploy/sql/grants-api.sql` | privilégios mínimos do login da API, reaplicados depois de cada migração e de cada restauração |
| `deploy/scripts/*.sh` | `install`, `gerar-segredos`, `atualizar`, `backup`, `restaurar` |
| `deploy/systemd/efficio-backup.*` | agendamento do backup a cada 4 horas |
| `deploy/.env.example` | todas as variáveis do `.env`, comentadas |

Decisões de segurança deste formato (vs. `docs/deploy-aws.md`): a chave mestra fica no `.env` do
servidor (`KEY_PROVIDER=local`) em vez do KMS, por isso a cópia offline é obrigatória; o banco fala
sem TLS apenas dentro da rede interna do Docker (`DATABASE_SSL=disable`, aceito só com host `db`);
as migrações usam o dono do banco (`efficio_owner`) e a API um login separado (`efficio`) que não é dono
de nada: sem DDL, sem apagar a trilha de auditoria e sem acesso direto às tabelas financeiras (só pelo
RLS); o build acontece no
próprio VPS (o CI valida o compose, os scripts e a imagem do site a cada push).
