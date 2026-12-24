The name `RATE` says too little. It is `TAX_PERCENT` now, everywhere:

- `shop/rates.py`: rename RATE to TAX_PERCENT
- `shop/invoice.py`: take TAX_PERCENT in total
- `shop/receipt.py`: take TAX_PERCENT in line
- `shop/offer.py`: take TAX_PERCENT in without_tax

No number changes.