#!/usr/bin/env bash
# Enregistre ou affiche le plan d'installation. Le plan ne contient aucun secret.
# shellcheck source=../lib/common.sh
. "$OH_KIT/lib/common.sh"
need_root

case "${1:-}" in
  plan-set)
    install -d -m 755 "$OH_ROOT"
    tmp="$(mktemp "$OH_ROOT/.plan.XXXXXX")"
    head -c 200000 >"$tmp"
    if ! python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$tmp" 2>/dev/null; then
      rm -f "$tmp"; fail "Le plan reçu n'est pas un JSON valide."
    fi
    if grep -qiE '"[^"]*(token|password|secret|api_key|apikey)[^"]*"[[:space:]]*:' "$tmp"; then
      rm -f "$tmp"; fail "Le plan contient un champ qui ressemble à un secret : refusé. Les secrets passent par « ottho-hermes secret »."
    fi
    if ! out="$(python3 "$OH_KIT/lib/plan.py" validate "$tmp")"; then
      rm -f "$tmp"; printf '%s\n' "$out" >&2; fail "Plan invalide : rien n'a été enregistré."
    fi
    chmod 600 "$tmp"
    [ -f "$OH_PLAN" ] && backup_path "$OH_PLAN"
    mv -f "$tmp" "$OH_PLAN"
    ok "Plan enregistré ($OH_PLAN)."
    ;;
  plan-show)
    plan_require
    python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])), indent=2, ensure_ascii=False))' "$OH_PLAN"
    echo "--- valeurs dérivées ---"
    python3 "$OH_KIT/lib/plan.py" derive "$OH_PLAN"
    ;;
  *) fail "usage : ottho-hermes plan-set < plan.json | ottho-hermes plan-show" ;;
esac
