#!/usr/bin/env bash
# Restauração guiada de um backup do Efficio. Sempre restaura primeiro num banco NOVO; o banco em uso
# só é trocado se você confirmar, e o antigo é guardado com outro nome (nada é apagado).
#   ./scripts/restaurar.sh --teste [arquivo]   restaura num banco de teste, mostra contagens e o apaga
#   ./scripts/restaurar.sh [arquivo]           restaura e, com confirmação, coloca no lugar do atual
# Sem [arquivo], usa o backup mais recente de BACKUP_DIR/horarios ou BACKUP_DIR/diarios.
# Servidor novo: o .env precisa ter a MESMA ENCRYPTION_MASTER_KEY da época do backup, e o arquivo de
# senha (BACKUP_PASSPHRASE_FILE) a mesma senha de backup.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
dc() { docker compose -f "$DEPLOY_DIR/docker-compose.prod.yml" --project-directory "$DEPLOY_DIR" "$@"; }
# </dev/null: o docker exec não pode consumir o que a pessoa digita nas confirmações.
psql_su() { dc exec -T db psql -U postgres -v ON_ERROR_STOP=1 -X -q "$@" </dev/null; }
# Grants mínimos do login da API (o mesmo arquivo do serviço grants), como o dono do banco $1.
grants_api() {
  dc exec -T db psql -U postgres -v ON_ERROR_STOP=1 -X -q -d "$1" -c "SET ROLE efficio_owner" -f - \
    <"$DEPLOY_DIR/sql/grants-api.sql"
}

ler_env() {
  local valor
  valor="$(grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true)"
  valor="${valor%\'}"; valor="${valor#\'}"; valor="${valor%\"}"; valor="${valor#\"}"
  printf '%s' "${valor:-${2:-}}"
}

teste=0
if [[ "${1:-}" == "--teste" ]]; then teste=1; shift; fi
arquivo="${1:-}"

[[ -r "$ENV_FILE" ]] || { echo "ERRO: não consigo ler $ENV_FILE" >&2; exit 1; }
BACKUP_DIR="$(ler_env BACKUP_DIR /opt/efficio/backups)"
PASS_FILE="$(ler_env BACKUP_PASSPHRASE_FILE /opt/efficio/segredos/backup.senha)"
[[ -s "$PASS_FILE" ]] || { echo "ERRO: senha de backup ausente em $PASS_FILE" >&2; exit 1; }

if [[ -z "$arquivo" ]]; then
  # O mais novo pelo nome (data e hora), em qualquer das duas pastas.
  arquivo="$(find "$BACKUP_DIR/horarios" "$BACKUP_DIR/diarios" -maxdepth 1 -name 'efficio-*.dump.gpg' -printf '%f %p\n' 2>/dev/null | sort | tail -n1 | cut -d' ' -f2- || true)"
  [[ -n "$arquivo" ]] || { echo "ERRO: nenhum backup em $BACKUP_DIR/horarios nem em $BACKUP_DIR/diarios" >&2; exit 1; }
fi
[[ -r "$arquivo" ]] || { echo "ERRO: não consigo ler $arquivo" >&2; exit 1; }

confirmar() {
  local palavra="$1" resposta=""
  read -r -p "Digite $palavra para continuar (qualquer outra coisa cancela): " resposta || true
  [[ "$resposta" == "$palavra" ]]
}

GNUPGHOME="$(mktemp -d)"
export GNUPGHOME
trap 'rm -rf "$GNUPGHOME"' EXIT

novo="efficio_restaurado_$(date +%Y%m%d_%H%M%S)"
echo "Backup:      $arquivo ($(du -h "$arquivo" | cut -f1))"
echo "Banco novo:  $novo  (o banco em uso NÃO é alterado nesta etapa)"
confirmar SIM || { echo "Cancelado."; exit 1; }

echo "==> Criando o banco $novo"
psql_su -d postgres -c "CREATE DATABASE \"$novo\" OWNER efficio_owner TEMPLATE template0 ENCODING 'UTF8'" \
  -c "REVOKE ALL ON DATABASE \"$novo\" FROM PUBLIC" \
  -c "GRANT CONNECT ON DATABASE \"$novo\" TO efficio_owner, efficio"

echo "==> Restaurando (pode levar alguns minutos)"
if ! gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASS_FILE" --decrypt "$arquivo" \
    | dc exec -T db pg_restore -U postgres -d "$novo" --exit-on-error; then
  echo "ERRO: a restauração falhou. Apagando o banco incompleto $novo." >&2
  psql_su -d postgres -c "DROP DATABASE IF EXISTS \"$novo\"" || true
  exit 1
fi

echo "==> Papéis: tudo do dono (efficio_owner) e só os grants mínimos para a API (efficio)"
# REASSIGN: se algo do backup pertencer ao login da API, passa ao dono (a API não pode ser dona de nada).
psql_su -d "$novo" -c "REASSIGN OWNED BY efficio TO efficio_owner"
if ! grants_api "$novo"; then
  echo "ERRO: não consegui aplicar os grants da API. Apagando o banco $novo." >&2
  psql_su -d postgres -c "DROP DATABASE IF EXISTS \"$novo\"" || true
  exit 1
fi

echo "==> Conferência (quantidade de registros no backup)"
psql_su -d "$novo" -c "
  SELECT 'usuários' AS tabela, count(*) AS registros FROM users
  UNION ALL SELECT 'empresas/espaços', count(*) FROM workspaces
  UNION ALL SELECT 'clientes e fornecedores', count(*) FROM contacts
  UNION ALL SELECT 'lançamentos', count(*) FROM transactions
  UNION ALL SELECT 'migrações aplicadas', count(*) FROM drizzle.__drizzle_migrations"

if (( teste )); then
  echo "==> Teste concluído: o backup abre e tem os dados acima. Apagando o banco de teste."
  psql_su -d postgres -c "DROP DATABASE \"$novo\""
  echo "Para conferir os dados na tela, faça a restauração completa num servidor de teste."
  exit 0
fi

# LGPD (art. 16): um cliente excluído depois da data do backup não volta para a base ativa. As
# exclusões ficam na auditoria do banco em uso ('client.deleted', só o id) e são refeitas no restaurado.
reaplicar_exclusoes() {
  local banco="$1" corte id refeitas=0
  local -a ids=() falhas=()
  if [[ "$(psql_su -d postgres -At -c "SELECT 1 FROM pg_database WHERE datname = 'efficio'")" != "1" ]]; then
    echo "AVISO: não há banco em uso para ler as exclusões feitas depois do backup (servidor novo)."
    echo "       Refaça manualmente as exclusões de clientes posteriores à data do backup."
    return 0
  fi
  # O instante do backup: o último registro de auditoria que ele contém.
  corte="$(psql_su -d "$banco" -At -c "SELECT coalesce(max(created_at), '-infinity')::text FROM audit_logs")"
  if [[ ! "$corte" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}[\ T][0-9:.]+([+-][0-9:]+)?$ && "$corte" != "-infinity" ]]; then
    echo "AVISO: data do backup ilegível ($corte); exclusões posteriores não foram refeitas." >&2
    return 0
  fi
  mapfile -t ids < <(psql_su -d efficio -At -c \
    "SELECT DISTINCT entity_id FROM audit_logs WHERE action = 'client.deleted' AND created_at > '$corte'" || true)
  for id in "${ids[@]}"; do
    [[ "$id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || continue
    if psql_su -d "$banco" -c "DELETE FROM contacts WHERE id = '$id' AND kind = 'client'" >/dev/null 2>&1; then
      refeitas=$((refeitas + 1))
    else
      falhas+=("$id")
    fi
  done
  echo "==> Exclusões de clientes feitas depois do backup e refeitas no restaurado: $refeitas"
  if ((${#falhas[@]})); then
    echo "AVISO: não consegui refazer a exclusão destes clientes (exclua pelo sistema depois de restaurar):" >&2
    printf '  %s\n' "${falhas[@]}" >&2
  fi
}
reaplicar_exclusoes "$novo"

antigo="efficio_antigo_$(date +%Y%m%d_%H%M%S)"
cat <<EOF

ATENÇÃO: o próximo passo coloca o backup no lugar do banco em uso.
  - o sistema fica fora do ar por cerca de 1 minuto;
  - tudo o que foi lançado DEPOIS do backup deixa de aparecer (o banco atual é guardado como
    "$antigo" e pode ser recuperado).
EOF
if ! confirmar RESTAURAR; then
  echo "Cancelado. O banco restaurado ficou como \"$novo\" (apague com: docker compose -f docker-compose.prod.yml exec db dropdb -U postgres $novo)."
  exit 1
fi

echo "==> Parando a API"
dc stop api
psql_su -d postgres \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'efficio' AND pid <> pg_backend_pid()" \
  -c "ALTER DATABASE efficio RENAME TO \"$antigo\"" \
  -c "ALTER DATABASE \"$novo\" RENAME TO efficio"

echo "==> Subindo de novo (migrate + grants: aplica migrações mais novas que o backup, se houver)"
dc up -d api
for _ in $(seq 1 36); do
  estado="$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q api)" 2>/dev/null || echo desconhecido)"
  [[ "$estado" == "healthy" ]] && break
  sleep 5
done
if [[ "${estado:-}" != "healthy" ]]; then
  echo "ERRO: a API não ficou saudável. Para voltar ao banco anterior:" >&2
  echo "  docker compose -f docker-compose.prod.yml stop api" >&2
  echo "  docker compose -f docker-compose.prod.yml exec db psql -U postgres -c 'ALTER DATABASE efficio RENAME TO $novo' -c 'ALTER DATABASE \"$antigo\" RENAME TO efficio'" >&2
  echo "  docker compose -f docker-compose.prod.yml up -d api" >&2
  exit 1
fi
cat <<EOF
==> Restaurado. O banco anterior ficou guardado como "$antigo".
    Depois de conferir o sistema, apague-o para liberar espaço:
    docker compose -f docker-compose.prod.yml exec db dropdb -U postgres $antigo
EOF
