# DNS e e-mail do domínio efficio.com.br (registrado em 03/12/2026)

Conferido pelo dono no painel do **Cloudflare** (plano free; os registros DNS ficam no Cloudflare, não
no registro.br). 12 de 200 registros em uso.

## Site (VPS Hostinger KVM 1, 187.127.45.76)
| Nome | Tipo | Conteúdo | Proxy |
|---|---|---|---|
| efficio.com.br | A | 187.127.45.76 | DNS only |
| www.efficio.com.br | A | 187.127.45.76 | DNS only |

"DNS only" é o certo: o Caddy no VPS emite o certificado HTTPS sozinho.

## E-mail: Google Workspace (G Suite legado gratuito)
O sistema envia pela conta **nao-responda@efficio.com.br** via `smtp.gmail.com:465` com senha de app
(`MAILER=smtp`; ver docs/deploy-hostinger.md §6.1). Não há plano de e-mail na Hostinger.

| Nome | Tipo | Conteúdo |
|---|---|---|
| efficio.com.br | MX 0 | aspmx.l.google.com |
| efficio.com.br | MX 10 | alt1.aspmx.l.google.com |
| efficio.com.br | MX 10 | alt2.aspmx.l.google.com |
| efficio.com.br | MX 20 | aspmx2.googlemail.com |
| efficio.com.br | MX 20 | aspmx3.googlemail.com |
| efficio.com.br | TXT (SPF) | `v=spf1 include:_spf.google.com -all` |
| google._domainkey.efficio.com.br | TXT (DKIM) | `v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAO…` (chave 2048 bits) |
| _dmarc.efficio.com.br | TXT (DMARC) | `v=DMARC1; p=reject; pct=50; rua=mailto:…` (relatórios do Cloudflare) |
| mail.efficio.com.br | CNAME | ghs.google.com (Proxied) |
| calendar.efficio.com.br | CNAME | ghs.google.com (Proxied) |

## Situação frente às diretrizes do Google para remetentes
- SPF, DKIM e DMARC: **configurados** (atende "todos os remetentes" e também "remetentes em massa").
- SPF com `-all`: só o Google pode enviar pelo domínio. Se um dia o sistema enviar por outro serviço
  (Amazon SES, Brevo…), incluir esse serviço no SPF antes, senão os e-mails são recusados (DMARC `p=reject`).
- TLS: porta 465 (sempre cifrada).
- Limite da conta (informado pelo dono em 03/12/2026): **500 e-mails por dia**, por ser o G Suite legado
  gratuito (o Google Workspace pago tem 2.000). Referência do Workspace pago: 2.000 destinatários externos únicos por
  dia; erro 4.7.28 = cota/ritmo excedido (esperar ≥ 10 min).
- Observação: `mail.` e `calendar.` estão "Proxied" no Cloudflare. Se o endereço personalizado
  mail.efficio.com.br não abrir o Gmail, trocar para "DNS only".

## Recomendações da auditoria de 03/12/2026 (fazer no painel do Cloudflare)
- DMARC: trocar para `v=DMARC1; p=reject; rua=mailto:…` (tirar o `pct=50`: hoje metade dos e-mails
  falsos só vai para o spam).
- Criar registro **CAA** `efficio.com.br` → `0 issue "letsencrypt.org"` (só o Let's Encrypt, usado pelo
  Caddy, pode emitir certificado para o domínio).
- Verificação em duas etapas na conta do Cloudflare e no admin.google.com; nenhum outro membro com acesso.
- `MAIL_DAILY_LIMIT` (padrão 500 no servidor) no `.env`: o sistema para os e-mails de rotina em 90% do limite de
  24 h da conta e guarda o resto para convites, avisos e redefinição de senha.
