# CLAUDE.md

Guidance for AI coding agents working in this repo.

## What this is
DocLens: people sign up, upload their own documents (PDF, DOCX, TXT/MD) and ask questions answered with
retrieval-augmented generation. TypeScript throughout: `web/` (Next.js + Tailwind), `api/` (Express),
Postgres + pgvector.

## Non-negotiables (these come straight from user research; do not trade them away)
1. **Wrong answer < no answer.** Answers come only from retrieved passages, every claim is cited, invalid
   citation numbers are stripped, uncited answers are marked `unverified`, and weak retrieval refuses
   *before* calling the model (`RETRIEVAL_MIN_SIMILARITY`).
2. **Private means private.** Every user-data table has a `user_id` column and Postgres RLS
   (`app.user_id`). All app queries go through `withUser()` in `api/src/db.ts`, which also switches to the
   restricted role with `SET LOCAL ROLE`. Never query user data with `adminPool`; it exists only for
   migrations and the boot-time job scan. Still write explicit `user_id` filters: RLS is the second lock.
3. **New version means the old one is gone.** Only `documents.current_version_id` is searchable; while a
   newer upload is queued/processing/failed the document is excluded entirely. Swapping versions happens
   in one transaction in `jobs.ts`.
4. **Delete means delete.** Deleting a document removes versions, chunks, embeddings, files, and the
   text of chat answers that used it (`message_sources`). Account deletion cascades everything.
5. **Document text is untrusted.** It goes into prompts only inside `<source>` tags, escaped with
   `escapeTags()`. The model gets no tools. Never put document text in the system prompt.

## Commands
- `cd api && npm test`: integration + unit tests. They run real Postgres code on PGlite with pgvector
  in-process and mock model providers (`PROVIDER=mock`), so no Docker or API keys are needed.
- `cd api && npm run typecheck`, `cd web && npx tsc --noEmit`
- `./start.sh`: the full stack in Docker Compose.

## Conventions
- Express 5 (async errors propagate). Throw `HttpError` for user-facing errors and `UserFacingError` for
  ingestion problems the user can fix; never leak internal errors to the client.
- Validate every request body and param with zod.
- Every state-changing request needs the `x-doclens: 1` header (CSRF defence); `web/src/lib/api.ts` adds it.
- Next.js here is v16 with breaking changes: read `web/node_modules/next/dist/docs/` before using an API
  you have not checked. Uploads go through the `/api` rewrite, whose body limit is
  `experimental.proxyClientMaxBodySize` in `next.config.ts`; keep it above `MAX_UPLOAD_MB`.
- Render model or document text as React elements (see `RichText.tsx`), never as raw HTML.
- Add a test in `api/test/api.test.ts` for any change to retrieval, versioning, deletion or isolation.

## When the agent is unsure
Prefer refusing or flagging over guessing, in the product and in code reviews alike. If a library API might
have changed (Anthropic SDK, pdf.js, Next.js), check the installed types and docs first; this repo's
dependencies are newer than most training data.
