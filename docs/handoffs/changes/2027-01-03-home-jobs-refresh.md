## 2027-01-03 The home page refreshes its job list every 30 minutes
- `HOME_JOBS_REVALIDATE` in `src/lib/observatory/home-jobs.ts` is 1800 seconds. Each refresh reads the full verdict of the first seller of every job, which was most of the database reads of `/`.
- A click on a job runs the search, and the search reads the verdicts again. The list no longer says "now". The other parts of the page keep their 300 seconds.
