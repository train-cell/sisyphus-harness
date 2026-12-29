-- The name of the stored key with which the kernel sent the request (chunk M2.2, D243). It is written with sent_utc, before the request leaves. The
-- money and the use are counted for the provider, whatever key it was. NULL: the provider wants no key, or an older program sent it.
ALTER TABLE budget_entries ADD COLUMN key_name TEXT;
