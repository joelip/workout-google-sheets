# Repository instructions

- Always prefer TypeScript for application code, scripts, tests, migrations tooling, and reusable automation in this repository.
- Use the latest stable Bun runtime and Bun-native APIs where practical.
- Use `bun`, `bun run`, and `bun test` rather than Node.js, npm, pnpm, Jest, or Vitest.
- Add another language only when TypeScript/Bun cannot reasonably support the required platform or tooling, and document that exception.

## Tests

Every test has to earn its run time. Before you add or keep one, name the bug
in this repo's own code that would make it fail. If you can't, don't write it.

**Keep or write a test for:**

- a bug that really happened. Write it so it fails without the fix
- losing or corrupting data, migrations, retries, idempotency and races
- auth, input validation, URL and path safety, and keeping secrets out of output
- parsing, date maths, money, state changes and contracts with other services
- in this repo: the workout parser, percentage and rep-max maths, week and day
  claims, and anything that writes to Sheets, Notion, D1 or R2

**Don't write these, and delete them when you find them:**

- tests that can't fail: no assertion, `true == true`, or checking a mock or
  fixture against itself. Xcode's template tests count
- tests that repeat what the compiler already proves, such as a field existing
  or an initializer storing its arguments
- tests of the framework or library instead of our code
- tests that a removed feature is still gone. Delete them with the feature. A
  check that we still refuse something unsafe is different, so keep it
- copies of another test with a different fixture. Add a table row, and only if
  it takes a different branch
- exact copy, colors, spacing, constants or private structure, unless that value
  is the contract

**When you change code:**

- Prefer one test through the public entry point over several on its helpers.
- When behavior changes on purpose, update or delete the old test in the same
  change. Never leave a test red.
- Tests must pass on any machine, on any date and in any order. Don't use real
  sleeps, live services, today's date or the attached display.
- A test that fails only sometimes is a bug. Find the cause. Don't add a retry.
- Comments starting `Good test:` mark tests that caught a real bug. Don't delete
  or loosen one unless the behavior it protects is gone.

Run `bun test`. Parser tests are cheap to copy, so check for an existing case
that takes the same branch before you add one.
