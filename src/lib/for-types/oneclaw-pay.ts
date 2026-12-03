// /for/wallets の「1claw pay と組む」節。1Claw の CEO から docs でのリンクを求められた（2026-12-04）。
// シェル例は 2026-12-04 に本番の /api/v1/check に対して実行して確かめた（1claw の行は echo に置き換え）。
import { SITE_URL } from "@/lib/site-url";

export const ONECLAW_PAY_DOCS_URL = "https://docs.1claw.co/docs/guides/pay";
export const ONECLAW_SITE_URL = "https://1claw.co";

export const ONECLAW_GATE_SCRIPT = `#!/bin/sh
set -eu
URL="$1"
ENC=$(python3 -c 'import sys,urllib.parse as u
print(u.quote(sys.argv[1],safe=""))' "$URL")
CHECK=$(curl -sfL "${SITE_URL}/api/v1/check?url=$ENC")
REC=$(printf '%s' "$CHECK" | jq -r '.recommendation // "NONE"')
HALT=$(printf '%s' "$CHECK" | jq -r '.spending_halted // false')
if [ "$REC" = "BLOCK" ] || [ "$HALT" = "true" ]
then
  echo "vet402: $REC. Not paying $URL" >&2
  exit 1
fi
if [ "$REC" != "ALLOW" ] && [ "\${ALLOW_UNVERIFIED:-0}" != "1" ]
then
  echo "vet402: $REC (no delivered record). Set ALLOW_UNVERIFIED=1 to pay anyway" >&2
  exit 1
fi
exec 1claw pay --agent "$AGENT_ID" "$URL"`;
