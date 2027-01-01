## 2027-01-01 annotate が url の欄も読む・L0 の CSV の時間の上限を 55 秒に

- `POST /api/v1/delivery/annotate`: `resource` の無い item は `url` を読む。仲介会社の一覧に、欄の名が `url` の物がある。`resource` がある item の読み方は同じ。
- `GET /api/v1/observatory/l0/export.csv`: 上限を 30 秒から 55 秒に。本番で最初の読みが 504 になった。中身と列は同じ。
