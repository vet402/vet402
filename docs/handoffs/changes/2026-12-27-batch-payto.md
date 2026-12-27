## 2026-12-27 batch element pay_to manual list

- **What**: `POST /api/v1/check/batch` checks each element's declared pay_to against the caller's manual list, matching presign's reason shape. Per-index overrides keep deduped URL tuples from leaking one element's BLOCK to another.