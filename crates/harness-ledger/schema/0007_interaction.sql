-- Working with the person (chunk M1.8, plan §7.6): the session as a tree that can be gone back to.

-- The run that wrote the entry. NULL for an entry that no run wrote, and for a copy in a fork: the run belongs to the other session.
ALTER TABLE session_entries ADD COLUMN run_id TEXT;

-- The handles of the exact message, in order. The body is the text for people, and a conversation that goes on from an entry needs the
-- message as the model had it. NULL for an entry that is only text.
ALTER TABLE session_entries ADD COLUMN message_json TEXT;

-- The real folder of the project when the run was made: {"path", "device", "inode"}. The contract has only a name, and what a name leads
-- to can change. NULL when no folder was there.
ALTER TABLE runs ADD COLUMN folder_json TEXT;
