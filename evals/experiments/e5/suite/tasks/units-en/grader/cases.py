from case_report import report

from units.heat import fahrenheit
from units.length import inches
from units.volume import gallons
from units.weight import pounds

report("inches", inches, 100)
report("pounds", pounds, 70)
report("fahrenheit", fahrenheit, 36.6)
report("gallons", gallons, 50)
report("inches of nothing", inches, 0)
report("fahrenheit below zero", fahrenheit, -17.5)
