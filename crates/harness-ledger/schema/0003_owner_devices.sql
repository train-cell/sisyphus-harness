-- One person with several surfaces (chunk M1.2, row R72).

-- What the seal of an approval covers beside its contract: the devices that acted for the owner when it was asked, and who
-- answered. NULL under the first form of the seal, which knew neither.
ALTER TABLE sealed_approvals ADD COLUMN bound_json TEXT;

-- A paired device that acts for the owner. The value is a seal over the device, made with the key of the approvals, so nobody
-- gives a device this right by writing into the table.
ALTER TABLE paired_devices ADD COLUMN owner_mark TEXT;
