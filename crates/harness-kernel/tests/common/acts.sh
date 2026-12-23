#!/bin/sh
# Does what the file `lines` beside its link says (tests/counting.rs). It is one fixed program, because macOS checks each new
# one at its first start, one after the other, and many tests at once then wait for seconds.
. "${0%/*}/lines"
