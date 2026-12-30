## 2026-12-30 払う網を名指しした find の判定を、check?network= とそろえた
- **何を**: `pay_network` つきの find（`/api/v1/find`・有料の find・MCP `find_x402_sellers`）の行の `check` は、その網に掲載が無ければ null（check の `network_unmatched` と同じ）。掲載があれば、その網の判定と行の掲載の判定の厳しい方。行の掲載か払う網の掲載が BLOCK の行は載せない。
- `pay_with.rule` の文も同じ決まりを言う。行が WARN でも、同じ網を check に渡すと ALLOW になる事がある。
- **なぜ**: 別の網の掲載の ALLOW は、払う網の判定ではない。find は check より弱い答えを出さない。
- **影響**: 判定の規則と版（2026-12-30.2）は変えていない。行ごとの DB の読みは同じ。上位の行が null の時は、予備の行（`pickChecked` の 3 件まで）の判定を 1 回分多く読む。
