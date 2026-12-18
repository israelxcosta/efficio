#!/usr/bin/env bash
# Backup do banco do Efficio a cada 4 horas (inclui os anexos, que ficam dentro do banco).
#   - pg_dump em formato custom (já compactado), cifrado com AES-256 (gpg, senha em
#     BACKUP_PASSPHRASE_FILE). O arquivo sem cifra nunca toca o disco.
#   - confere se o arquivo cifrado abre e é um dump válido antes de aceitá-lo;
#   - guarda os de 4 em 4 horas dos últimos 3 dias (horarios/), o primeiro de cada dia por 14 dias
#     (diarios/) e o de domingo por 8 semanas (semanais/) em BACKUP_DIR;
#   - opcional: copia para fora do servidor com rclone (RCLONE_REMOTE, ex.: onedrive:Efficio-backups)
#     (só o primeiro do dia) e avisa um monitor (BACKUP_PING_URL, ex.: healthchecks.io).
# Agendado pelo timer do systemd (deploy/systemd/efficio-backup.timer) às 02:30, 06:30, 10:30, 14:30,
# 18:30 e 22:30. Leva segundos e roda com prioridade baixa: o sistema não fica lento. Rodar à mão:
#   /opt/efficio/app/sistema/deploy/scripts/backup.sh
#   backup.sh --antes-de-atualizar   (chamado pelo atualizar.sh: só o backup; sem migrate nem rclone)
#   backup.sh --simular-retencao     (só mostra o que a retenção do remoto apagaria; não faz backup)
set -euo pipefail

ANTES_DE_ATUALIZAR=0
SIMULAR_RETENCAO=0
[[ "${1:-}" == "--antes-de-atualizar" ]] && ANTES_DE_ATUALIZAR=1
[[ "${1:-}" == "--simular-retencao" ]] && SIMULAR_RETENCAO=1

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
dc() { docker compose -f "$DEPLOY_DIR/docker-compose.prod.yml" --project-directory "$DEPLOY_DIR" "$@"; }

# Lê uma variável do .env sem executá-lo (o .env não é um script).
ler_env() {
  local valor
  valor="$(grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  valor="${valor%\'}"; valor="${valor#\'}"; valor="${valor%\"}"; valor="${valor#\"}"
  printf '%s' "${valor:-${2:-}}"
}

[[ -r "$ENV_FILE" ]] || { echo "ERRO: não consigo ler $ENV_FILE" >&2; exit 1; }
BACKUP_DIR="$(ler_env BACKUP_DIR /opt/efficio/backups)"
PASS_FILE="$(ler_env BACKUP_PASSPHRASE_FILE /opt/efficio/segredos/backup.senha)"
RCLONE_REMOTE="$(ler_env RCLONE_REMOTE)"
RCLONE_KEEP_DAYS="$(ler_env RCLONE_KEEP_DAYS 0)"
RCLONE_KEEP_WEEKLY_DAYS="$(ler_env RCLONE_KEEP_WEEKLY_DAYS 0)"
BACKUP_PING_URL="$(ler_env BACKUP_PING_URL)"
MANTER_HORARIOS=18
MANTER_DIARIOS=14
MANTER_SEMANAIS=8

[[ -s "$PASS_FILE" ]] || { echo "ERRO: senha de backup ausente em $PASS_FILE" >&2; exit 1; }
[[ "$RCLONE_KEEP_DAYS" =~ ^[0-9]+$ ]] || { echo "ERRO: RCLONE_KEEP_DAYS deve ser um número" >&2; exit 1; }
[[ "$RCLONE_KEEP_WEEKLY_DAYS" =~ ^[0-9]+$ ]] || { echo "ERRO: RCLONE_KEEP_WEEKLY_DAYS deve ser um número" >&2; exit 1; }

# Retenção do remoto: apaga só efficio-*.dump.gpg mais velhos que N dias, só nas pastas diarios/ e
# semanais/ DENTRO da pasta de backups. 0 = não apaga nada. Recusa remoto sem pasta (ex.: "gdrive:"),
# que apontaria para a raiz do Drive. Nunca derruba o backup: se falhar (ex.: chave sem permissão de
# apagar), só avisa. RCLONE_DRY_RUN=1 ou --simular-retencao: lista sem apagar.
retencao_remota() {
  local pasta="$1" dias="$2" caminho
  [[ -n "$RCLONE_REMOTE" ]] || return 0
  (( dias > 0 )) || return 0
  caminho="${RCLONE_REMOTE#*:}"
  caminho="${caminho%/}"
  if [[ "$RCLONE_REMOTE" != *:* || -z "${caminho//\//}" || "$caminho" == "." || "$caminho" == *..* ]]; then
    echo "AVISO: RCLONE_REMOTE ($RCLONE_REMOTE) não aponta para uma pasta própria; retenção do remoto não aplicada." >&2
    return 0
  fi
  local extra=()
  if (( SIMULAR_RETENCAO == 1 )) || [[ "$(ler_env RCLONE_DRY_RUN 0)" == "1" ]]; then
    extra=(--dry-run -v)
    echo "==> Retenção do remoto (SIMULAÇÃO, nada é apagado): $RCLONE_REMOTE/$pasta, mais velhos que $dias dias"
  else
    echo "==> Retenção do remoto: $RCLONE_REMOTE/$pasta, apagando os mais velhos que $dias dias"
  fi
  rclone delete "${RCLONE_REMOTE%/}/$pasta" --min-age "${dias}d" --include 'efficio-*.dump.gpg' "${extra[@]}" \
    || echo "AVISO: a retenção do remoto falhou (a chave do rclone talvez não possa apagar); as cópias de fora não foram limpas." >&2
}

if (( SIMULAR_RETENCAO == 1 )); then
  retencao_remota diarios "$RCLONE_KEEP_DAYS"
  retencao_remota semanais "$RCLONE_KEEP_WEEKLY_DAYS"
  exit 0
fi

umask 077
mkdir -p "$BACKUP_DIR/horarios" "$BACKUP_DIR/diarios" "$BACKUP_DIR/semanais"
chmod 700 "$BACKUP_DIR" "$BACKUP_DIR/horarios" "$BACKUP_DIR/diarios" "$BACKUP_DIR/semanais"

# Um backup por vez (timer, atualizar.sh ou à mão): dois ao mesmo tempo gravariam o mesmo arquivo.
# fd 8 (o atualizar.sh usa o 9).
exec 8>"$BACKUP_DIR/.lock"
flock -w 3600 8 || { echo "ERRO: outro backup não terminou em 1 hora." >&2; exit 1; }

# Disco cheio derruba o PostgreSQL: sem folga para mais um backup (2× o último, no mínimo 2 GB), não grava.
livre_mb="$(df -Pm "$BACKUP_DIR" | awk 'NR==2 {print $4}')"
ultimo="$(find "$BACKUP_DIR/horarios" "$BACKUP_DIR/diarios" -maxdepth 1 -name 'efficio-*.dump.gpg' -printf '%T@ %s\n' 2>/dev/null | sort -n | tail -n1 | cut -d' ' -f2 || true)"
precisa_mb=$(( ${ultimo:-0} * 2 / 1048576 ))
(( precisa_mb < 2048 )) && precisa_mb=2048
if (( livre_mb < precisa_mb )); then
  echo "ERRO: só ${livre_mb} MB livres no disco (precisa de ${precisa_mb} MB); backup não gravado." >&2
  exit 1
fi

# gpg com diretório próprio e temporário (não depende do ~/.gnupg do usuário).
GNUPGHOME="$(mktemp -d)"
export GNUPGHOME
parcial=""
# shellcheck disable=SC2329,SC2317  # chamada pelo trap EXIT
limpar() { rm -rf "$GNUPGHOME"; [[ -n "$parcial" ]] && rm -f "$parcial"; return 0; }
trap limpar EXIT

gpg_opts=(--batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASS_FILE")
carimbo="$(date +%F_%H%M)"
final="$BACKUP_DIR/horarios/efficio-$carimbo.dump.gpg"
# Nome único (oculto: a rotação e a restauração só veem efficio-*.dump.gpg).
parcial="$(mktemp "$BACKUP_DIR/horarios/.efficio-$carimbo.XXXXXX.parcial")"

echo "==> Gerando o backup ($carimbo)"
# Superusuário pelo socket local do contêiner: enxerga todas as linhas (o RLS não se aplica a ele).
dc exec -T db pg_dump -U postgres -d efficio --format=custom --compress=6 \
  | gpg "${gpg_opts[@]}" --symmetric --cipher-algo AES256 --compress-algo none --output "$parcial"

echo "==> Conferindo se o backup abre"
# O pg_restore --list lê só o índice e sai: o resto do fluxo é drenado, senão o gpg recebe "Broken pipe"
# e, com pipefail, o backup inteiro seria descartado (auditoria 13/12/2026).
# shellcheck disable=SC2016  # o $? é do sh dentro do contêiner, não deste script
lista="$(gpg "${gpg_opts[@]}" --decrypt "$parcial" | dc exec -T db sh -c 'pg_restore --list; rc=$?; cat >/dev/null; exit $rc')"
if ! grep -q 'TABLE DATA public users ' <<<"$lista"; then
  echo "ERRO: o backup não contém a tabela users; descartado." >&2
  exit 1
fi
mv "$parcial" "$final"
parcial=""
rm -f /opt/efficio/BACKUP_FALHOU
echo "    $(du -h "$final" | cut -f1)  $final"

# O primeiro do dia também vira o diário; o diário de domingo, o semanal.
diario=0
if ! find "$BACKUP_DIR/diarios" -maxdepth 1 -name "efficio-$(date +%F)_*.dump.gpg" | grep -q .; then
  diario=1
  # Link do mesmo arquivo (mesmo inode e permissão 0600): não ocupa o dobro do disco.
  ln -f "$final" "$BACKUP_DIR/diarios/" 2>/dev/null || cp -p "$final" "$BACKUP_DIR/diarios/"
  if [[ "$(date +%u)" == "7" ]]; then
    ln -f "$final" "$BACKUP_DIR/semanais/" 2>/dev/null || cp -p "$final" "$BACKUP_DIR/semanais/"
  fi
fi

# Rotação: mantém os N mais novos de cada pasta (os nomes têm data e hora, ordem alfabética = cronológica).
rotacionar() {
  local pasta="$1" manter="$2"
  find "$pasta" -maxdepth 1 -name 'efficio-*.dump.gpg' -printf '%f\n' | sort -r \
    | tail -n +"$((manter + 1))" | while read -r antigo; do rm -f -- "$pasta/$antigo"; done
}
rotacionar "$BACKUP_DIR/horarios" "$MANTER_HORARIOS"
rotacionar "$BACKUP_DIR/diarios" "$MANTER_DIARIOS"
rotacionar "$BACKUP_DIR/semanais" "$MANTER_SEMANAIS"

status=0
# Cópia para fora: uma por dia, marcada só quando dá certo. Se falhar, os backups seguintes do dia
# tentam de novo e o monitor não recebe o "ok" enquanto ela não sair.
remoto_hoje="$BACKUP_DIR/diarios/.remoto-$(date +%F)"
if [[ -n "$RCLONE_REMOTE" ]] && (( ANTES_DE_ATUALIZAR == 0 )) && [[ ! -e "$remoto_hoje" ]]; then
  echo "==> Copiando para $RCLONE_REMOTE"
  if rclone copy "$final" "$RCLONE_REMOTE/diarios/" \
     && { [[ "$(date +%u)" != "7" ]] || rclone copy "$final" "$RCLONE_REMOTE/semanais/"; }; then
    find "$BACKUP_DIR/diarios" -maxdepth 1 -name '.remoto-*' -delete
    : > "$remoto_hoje"
    # Retenção do remoto (auditoria 15/12/2026): desligada por padrão (0 = o servidor nunca apaga a
    # cópia de fora, decisão de 14/12). Ligada pelo .env, só apaga backups vencidos; ver retencao_remota.
    retencao_remota diarios "$RCLONE_KEEP_DAYS"
    retencao_remota semanais "$RCLONE_KEEP_WEEKLY_DAYS"
  else
    echo "ERRO: a cópia para $RCLONE_REMOTE falhou (o backup local está guardado; o próximo tenta de novo)." >&2
    status=1
  fi
fi

# Limpeza diária que só o dono do banco pode fazer: o login da API não tem DELETE em audit_logs
# (a trilha não pode ser apagada por ela), então os registros de auditoria além do prazo de guarda
# (AUDIT_LOG_RETENTION_MONTHS) saem aqui, DEPOIS do backup do dia, pelo serviço "migrate" (dono).
# Nunca antes de atualizar: a imagem nova já está construída e o migrate aplicaria as migrações novas
# com a API antiga no ar (o `up` do atualizar.sh cuida delas).
# Nem durante uma atualização em andamento (mesma trava do atualizar.sh, auditoria 03/12/2026).
if (( diario == 1 )) && (( ANTES_DE_ATUALIZAR == 0 )); then
  exec 8>/run/lock/efficio-atualizar.lock
  if flock -n 8; then
    echo "==> Limpeza de retenção (registro de auditoria além do prazo)"
    if ! dc run --rm -T migrate </dev/null >/dev/null 2>&1; then
      echo "AVISO: a limpeza de retenção falhou (será refeita na próxima atualização)." >&2
    fi
    flock -u 8
  else
    echo "AVISO: atualização em andamento; a limpeza de retenção fica para amanhã." >&2
  fi
fi

if (( status == 0 )) && [[ -n "$BACKUP_PING_URL" ]]; then
  curl -fsS --max-time 15 --retry 3 "$BACKUP_PING_URL" >/dev/null || echo "AVISO: monitor não avisado." >&2
fi
echo "==> Backup concluído."
exit "$status"
