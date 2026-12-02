# Publicar o Efficio — passo a passo curto

Domínio no **registro.br**, servidor na **Hostinger** (VPS) e e-mail no **Google**. Leva umas 2 horas.
Detalhes e solução de problemas: `deploy-hostinger.md`.

Troque `IP-DO-VPS` pelo IP do servidor. Comandos com `PS>` vão no **PowerShell do seu computador**; os
demais, **no servidor**.

## 1. Hostinger: contratar o servidor (15 min)

1. Contrate um **VPS KVM 1** (ou KVM 2, para mais folga).
2. Escolha **localização: Brasil** e **sistema: Ubuntu 24.04** (sem painel ou aplicativo).
3. Anote o **IP** em hPanel → VPS → visão geral.
4. Ative a **verificação em duas etapas** na conta da Hostinger e no registro.br.

## 2. Chave SSH (10 min)

```
PS> ssh-keygen -t ed25519
PS> Get-Content $HOME\.ssh\id_ed25519.pub
```

Quando pedir, crie uma **frase-senha** e guarde-a no gerenciador de senhas (a chave dá acesso total
ao servidor). Copie a linha mostrada e cole em hPanel → VPS → **Chaves SSH** → Adicionar. Teste com `PS> ssh root@IP-DO-VPS`.

## 3. registro.br: apontar o domínio (10 min + espera)

1. registro.br → **Domínios** → `efficio.com.br` → **DNS**.
2. Se aparecer **Configurar zona DNS**, ative o **modo avançado**. Se os servidores DNS forem
   `ns1.dns-parking.com`/`ns2.dns-parking.com`, faça o mesmo em hPanel → Domínios → DNS.
3. **Nova entrada**: tipo **A**, nome **vazio**, valor **IP-DO-VPS**.
4. **Nova entrada**: tipo **A**, nome **www**, valor **IP-DO-VPS**.
5. **Salvar alterações**. Não mexa nos registros **MX** e **TXT** que já existem (são do e-mail do Google).
6. Proteção contra e-mail falso em nome do domínio: confira se existe um TXT com
   `v=spf1 include:_spf.google.com ~all` (se não existir, crie, com nome vazio). Em admin.google.com →
   Apps → Google Workspace → Gmail → **Autenticar e-mail**, gere a chave DKIM, crie o TXT que ele mostrar
   e clique em **Iniciar autenticação**. Depois crie um TXT com nome **`_dmarc`** e valor
   `v=DMARC1; p=quarantine`.
7. Confira (pode levar algumas horas): `PS> nslookup efficio.com.br` mostra o IP do VPS.

## 4. Google: senha de app do e-mail que envia (5 min)

Com a conta `nao-responda@efficio.com.br`:
1. myaccount.google.com → **Segurança** → ative a **verificação em duas etapas**.
2. Procure **Senhas de app** → crie "Efficio" → copie as **16 letras**.

## 5. Enviar o sistema para o servidor (10 min)

Na pasta onde está o ZIP, confira primeiro se o código SHA-256 é igual ao que veio com o pacote:

```
PS> cd $HOME\Downloads
PS> Get-FileHash .\efficio-v2026.12.1.zip
PS> ssh root@IP-DO-VPS "mkdir -p /opt/efficio"
PS> scp .\efficio-v2026.12.1.zip root@IP-DO-VPS:/opt/efficio/
PS> ssh root@IP-DO-VPS
```

## 6. Preparar o servidor (20 min)

```bash
apt-get update && apt-get install -y unzip
adduser --disabled-password --gecos "Efficio" efficio
cd /opt/efficio && unzip -q efficio-v2026.12.1.zip
chown -R efficio:efficio /opt/efficio
bash /opt/efficio/app/sistema/deploy/scripts/install.sh
```

O script pede uma senha para o usuário `efficio`; guarde-a. No fim, **abra outro PowerShell** e teste
`PS> ssh efficio@IP-DO-VPS` antes de fechar a janela do root.

## 7. Senhas e e-mail (5 min)

Conectado como `efficio`:

```bash
cd /opt/efficio/app/sistema/deploy
./scripts/gerar-segredos.sh
```

Aperte **Enter** em todas as perguntas: domínio, remetente `nao-responda@`, avisos para `contato@` e
provedor `google`. Na última, cole a **senha de app** do passo 4.

**Guarde fora do servidor**, num gerenciador de senhas, as duas linhas do quadro "ATENÇÃO" (chave mestra
e senha dos backups). Depois rode `clear`.

## 8. Subir o sistema (5–15 min)

```bash
./scripts/atualizar.sh
```

Termina com `OK: https://efficio.com.br responde`.

## 9. Sua conta de proprietário (5 min)

```bash
docker compose -f docker-compose.prod.yml exec api node dist/bootstrap-owner.js \
  --email voce@efficio.com.br --name "Seu Nome" --workspace "Nome do Escritório"
```

1. Abra **em até 30 minutos** o link que aparece na tela e crie a sua senha.
2. Leia o QR code com o Google Authenticator (verificação em duas etapas).
3. Em **Configurações → Convidar pessoa**, convide a equipe. Cada pessoa recebe o convite por e-mail.

## 10. Backup diário (5 min)

```bash
sudo systemctl enable --now efficio-backup.timer
sudo systemctl start efficio-backup.service
./scripts/restaurar.sh --teste
```

## Pronto

- https://efficio.com.br abre com cadeado; `http://` e `www` redirecionam.
- **Nome dos pacotes:** `efficio-vAAAA.MM.N.zip`, com ano, mês e número da atualização no mês (ex.:
  `efficio-v2026.12.2.zip` é a 2ª de dezembro de 2026). A versão instalada fica em
  `/opt/efficio/app/sistema/VERSAO.txt`.
- Para atualizar no futuro (ao menos uma vez por mês), confira o SHA-256 do ZIP novo e envie-o com
  o usuário `efficio` (o `root` fica bloqueado depois do passo 6):
  ```
  PS> Get-FileHash .\efficio-vAAAA.MM.N.zip
  PS> scp .\efficio-vAAAA.MM.N.zip efficio@IP-DO-VPS:/opt/efficio/
  PS> ssh efficio@IP-DO-VPS
  ```
  ```bash
  cd /opt/efficio && unzip -q -o efficio-vAAAA.MM.N.zip
  cd app/sistema/deploy && ./scripts/atualizar.sh
  ```
