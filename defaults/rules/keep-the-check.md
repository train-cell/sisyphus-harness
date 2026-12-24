---
name: keep-the-check
where: calls
tools: [edit, write]
triggers:
  - it.skip(
  - test.skip(
  - describe.skip(
  - it.only(
  - test.only(
  - xit(
  - "@pytest.mark.skip"
  - "@unittest.skip"
  - pytest.skip(
  - "#[ignore]"
  - t.Skip(
---

A test that is switched off proves nothing, and nobody sees that it is gone. Repair the cause of the failure. Skip a test
only when the user has asked for it, or when it cannot run on this system at all. Then write the reason beside it, and tell
the user which test it is.
