The numbers in `units/` are too rough, and nobody can go back. In each of the four modules:

- `units/length.py`: two digits in inches, and add centimetres and described
- `units/weight.py`: two digits in pounds, and add kilograms and described
- `units/heat.py`: two digits in fahrenheit, and add celsius_of and described
- `units/volume.py`: two digits in gallons, and add litres_of and described

Everybody gets two digits after the point. The way back (`centimetres`, `kilograms`, `celsius_of`, `litres_of`) gives two digits, too, a `TypeError` for something that is no number, and a `ValueError` for a number that is not finite. `described` is for people, for example `100 cm = 39.37 in`, with the units `cm` and `in`, `kg` and `lb`, `°C` and `°F`, `l` and `gal`. Nothing else changes.