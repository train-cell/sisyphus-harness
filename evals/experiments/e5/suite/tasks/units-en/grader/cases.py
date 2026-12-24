from case_report import report

from units import heat, length, volume, weight

report("inches", length.inches, 100)
report("inches of nothing", length.inches, 0)
report("centimetres", length.centimetres, 39.37)
report("a length for people", length.described, 100)
report("pounds", weight.pounds, 70)
report("kilograms", weight.kilograms, 154.32)
report("a weight for people", weight.described, 70)
report("fahrenheit", heat.fahrenheit, 36.6)
report("fahrenheit below zero", heat.fahrenheit, -17.5)
report("celsius", heat.celsius_of, 97.88)
report("a temperature for people", heat.described, 36.6)
report("gallons", volume.gallons, 50)
report("litres", volume.litres_of, 13.21)
report("a volume for people", volume.described, 50)
report("a text", length.centimetres, "39")
report("no number", weight.kilograms, float("nan"))
