# AI setup

- **Agent:** Claude (Claude Code harness), driving the work end to end: scaffolding, code, tests and docs.
- **Standing instructions:** [`CLAUDE.md`](../CLAUDE.md). It encodes the six user requirements as
  non-negotiable rules, the database-access rule (`withUser` only, never `adminPool` for user data), and
  "check installed docs before using an API". That last rule matters because Next.js 16, the Anthropic
  SDK and pdf.js here are all newer than most model training data.
- **Main prompts:**
  1. Analysis: "What do you make of this brief?" turned the six user quotes into concrete engineering
     requirements (citations and refusal, RLS, atomic version swap, table-aware parsing, injection
     defence, hard delete).
  2. Build: "Build the entire product", with stack choices fixed up front (Claude for answers, OpenAI
     `text-embedding-3-small` for embeddings, Docker Compose to run it).
- **Verification loop:** every guarantee has an integration test (`api/test/api.test.ts`) that runs the
  real SQL and RLS on an in-process Postgres. The UI was checked with Playwright screenshots, and uploads
  were tested end to end through the Next.js proxy.

# Where the AI was wrong, and how it was caught

> Pick the one you can explain best in your own words; these are real incidents from building this repo.

### 1. Large uploads were silently truncated by the Next.js proxy (caught by an end-to-end test)
The AI routed `/api/*` through a Next.js `rewrites()` proxy and assumed it streams request bodies with no
size limit. It doesn't: Next.js 16 buffers proxied bodies and **cuts them at 10 MB by default**. Every
unit and integration test passed, because they call the Express API directly. A 20 MB PDF uploaded
through the real web server failed with `socket hang up`, and the Next.js log showed "Request body
exceeded 10MB… Only the first 10MB will be available". Fix: `experimental.proxyClientMaxBodySize: "30mb"`
(above the API's 25 MB limit, so users get the API's clear "at most 25 MB" error instead of a dropped
connection). Lesson: test at the real boundary with realistic file sizes, since the users said their
files are long PDFs.

### 2. Session-level `SET ROLE` would have leaked database privileges between connections (caught by a failing test)
To make row-level security hold even if the connection string were misconfigured, the AI first ran
`SET ROLE <app role>` once per pooled connection. In the test database, connections share a session, so
the role switch leaked into the admin connection. The test asserting "the old version's table chunks
exist" saw **zero rows**, because RLS was hiding them from the admin. The symptom looked like an
ingestion bug, but the cause was session state leaking across connections. Fix: `SET LOCAL ROLE` inside
every transaction (`begin()` in `api/src/db.ts`), which is scoped to the transaction and can't leak in
any pooling setup, including PgBouncer in transaction mode in production.

### 3. Using API parameters that no longer exist (caught by the type checker)
The AI wrote `temperature: 0` on the Anthropic `messages.create` call and `isEvalSupported` on pdf.js
`getDocument`, both from memory of older SDK versions. `tsc` rejected both, because the installed
versions don't accept those parameters. That's why `CLAUDE.md` now says to check installed types and docs
before using a library API.
