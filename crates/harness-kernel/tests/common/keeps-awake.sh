#!/bin/sh
# stands in: caffeinate, which would keep the computer of whoever runs the tests awake. It takes the arguments that the kernel gives to the
# real one and refuses any other. It does nothing, and it ends when the process that it was given has ended.
[ "$#" -eq 3 ] && [ "$1" = "-di" ] && [ "$2" = "-w" ] || exit 64
while kill -0 "$3" 2>/dev/null; do /bin/sleep 0.2; done
