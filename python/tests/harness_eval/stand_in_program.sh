#!/bin/sh
# stands in: a program of somebody else (`ps`, `lsof`, `git`, another agent), for something that no test can make the real one
# do. A test starts it by a link with the name of that program, and what it does stands in the file beside the link. So no test
# writes a new program: macOS would check each one at its first start.
. "$0.does"
