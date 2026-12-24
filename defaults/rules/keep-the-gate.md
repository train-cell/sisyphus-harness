---
name: keep-the-gate
where: calls
tools: [bash]
triggers:
  - --no-verify
  - git commit -n
  - HUSKY=0
---

The checks before a commit or a push belong to the project. Do not go around them. Read what they say and repair it. If a check
is wrong or has nothing to do with your change, stop and tell the user, and let them decide.
