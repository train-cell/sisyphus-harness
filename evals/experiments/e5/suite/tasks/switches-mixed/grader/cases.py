from case_report import report

from switches import cache, log, mail, search

report("mail", getattr, mail, "RETRIES")
report("cache", getattr, cache, "SECONDS")
report("search", getattr, search, "LIMIT")
report("log", getattr, log, "LEVEL")
