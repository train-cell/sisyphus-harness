-- What this computer can do, as it was measured (chunk M1.9, plan Appendix J1).

-- One row for each measurement, the newest with the largest number. AUTOINCREMENT, so a number never comes back after the oldest
-- rows were removed. The profile holds no serial number, host name or user name: its contract has no place for one.
CREATE TABLE hardware_profiles (
  profile_number INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_json TEXT NOT NULL,
  measured_utc TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
