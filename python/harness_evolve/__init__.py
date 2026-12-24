"""The self-upgrade engine (plan §10): it watches what goes wrong, and tries one small
change at a time.

Its state is in the kernel. Nothing here changes a part that is in use: that needs the gate.
"""
