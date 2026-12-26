"""The radar: reads public release feeds and changelogs and keeps idea cards of them (plan §10.2).

A feed is text from outside. It is read, cut to limits and kept as data. It never chooses a
command, a path, a permission or a status, and a card starts an experiment only through `propose`.
"""
