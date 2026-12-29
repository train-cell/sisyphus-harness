"""The judge of a change of the core (plan §10.8 steps 6 and 7, H10 "Core change review").

The kernel starts it, as it starts the kit for plugins (decision D58): it lays out the code of the
installation at its last commit, puts the files of the candidate over it, runs the checks behind a
wall without a network, and says what it has found. Nobody can hand such a finding in.
"""
