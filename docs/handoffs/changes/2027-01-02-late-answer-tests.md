## 2027-01-02 Tests of late answers and of killed setups no longer race against the clock

`buy-accept` holds the answer of Protect until its time limit has passed, then waits until the late answer is in the process. The setup test goes on killing until one kill came after the wallet was made. Tests only.
