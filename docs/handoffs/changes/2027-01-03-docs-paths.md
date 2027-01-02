## 2027-01-03 The docs entrance prints each path, and longer names lead to the contact, terms, privacy and about pages

- `/docs` prints the path next to each link, because tools that turn a page into text drop link targets. It also links `/docs/sellers.md`.
- `/contact-us`, `/support`, `/terms-of-service`, `/privacy-policy` and `/about-us` redirect with 308 to the page that already exists.
- Test: `tests/short-urls.test.ts`.
