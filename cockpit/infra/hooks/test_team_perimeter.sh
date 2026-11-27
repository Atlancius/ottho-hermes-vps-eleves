#!/bin/sh
# Tests du hook team_perimeter.py (organisation d'exemple : chef « redaction », membres « redacteur » et « relecteur »).
# Usage : HOOK=team_perimeter.py ORG=../org/organisation.example.yaml sh test_team_perimeter.sh
set -u
fail=0
run() { # attendu libellé json
  out=$(printf '%s' "$3" | HERMES_ORG_FILE="$ORG" python3 "$HOOK" 2>&1); code=$?
  if [ "$code" = "$1" ]; then echo "OK   [$code] $2"; else echo "FAIL [$code≠$1] $2 :: $out"; fail=1; fi
}
w() { printf '{"tool_name":"write_file","profile":"%s","tool_input":{"path":"/opt/data/profiles/%s/skills/x.md"}}' "$1" "$2"; }
run 0 "chef -> membre"           "$(w redaction redacteur)"
run 2 "chef -> hors équipe"      "$(w redaction veille)"
run 0 "membre -> soi"            "$(w redacteur redacteur)"
run 2 "membre -> autre membre"   "$(w redacteur relecteur)"
run 2 "config.yaml protégé"      '{"tool_name":"write_file","profile":"redaction","tool_input":{"path":"/opt/data/profiles/redacteur/config.yaml"}}'
run 2 "hermes -p hors équipe"    '{"tool_name":"terminal","profile":"redaction","tool_input":{"command":"hermes -p veille skills install x"}}'
run 0 "hermes -p équipe"         '{"tool_name":"terminal","profile":"redaction","tool_input":{"command":"hermes -p redacteur skills list"}}'
run 0 "lecture libre"            '{"tool_name":"terminal","profile":"veille","tool_input":{"command":"cat /opt/data/profiles/redacteur/SOUL.md"}}'
run 0 "default libre"            "$(w default veille)"
ORG_SAVE="$ORG"; ORG=/nonexistent/organisation.yaml
run 2 "org absente -> chef->membre bloqué" "$(w redaction redacteur)"
run 0 "org absente -> soi permis"          "$(w redacteur redacteur)"
run 0 "org absente -> lecture permise"     '{"tool_name":"terminal","profile":"veille","tool_input":{"command":"cat /opt/data/profiles/redacteur/SOUL.md"}}'
BAD=$(mktemp); printf 'version: 2\nagents: []\n' > "$BAD"; ORG="$BAD"
run 2 "org invalide -> chef->membre bloqué" "$(w redaction redacteur)"
trash "$BAD" 2>/dev/null || true
ORG="$ORG_SAVE"
exit $fail
