# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

- `76205b7`, `3427458`, `e911c25`, the combined view's and the pages' widths on smaller screens: an agent on Windows runs `md-column-terminal`, `md-recap-shade` and `review-column` there, and opens a document in the real app at 125% and 150% scaling to look at it: both sides with the document in the middle from about 1390 points across, the right side alone with the left empty under that, the terminal under the document under about 1000, and one page in the pages view under about 1183. The terminal's font there sets its cell, which moves these widths.

## stable/mac

No entries.
