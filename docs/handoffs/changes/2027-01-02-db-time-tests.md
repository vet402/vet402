## 2027-01-02 Keep the protect-terms find test working after 2027-01-20

The test fixes the clock in Node at 2027-01-20 12:00 UTC while its rows were written with the database clock. After that date the rows are newer than the fixed clock and two checks fail. The rows now use the same fixed time, and `Date.now` is fixed inside the two tests. Test change only.
