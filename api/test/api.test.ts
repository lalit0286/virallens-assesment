import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Modules read process.env at import time, so they are imported after test/setup.ts ran.
const { migrate } = await import('../src/migrate.js');
const { createApp } = await import('../src/app.js');
const { whenIdle } = await import('../src/jobs.js');
const { adminPool, closePools } = await import('../src/db.js');

const fixture = (name: string) => path.join(__dirname, 'fixtures', name);
type Agent = ReturnType<typeof request.agent>;
const app = (await migrate(() => {}), createApp());
const H = { 'x-doclens': '1' };

async function signup(email: string): Promise<Agent> {
  const agent = request.agent(app);
  await agent.post('/api/auth/signup').set(H).send({ email, password: 'correct horse battery' }).expect(201);
  return agent;
}
function upload(agent: Agent, file: string, fields: Record<string, string> = {}) {
  let req = agent.post('/api/documents').set(H).attach('file', fixture(file));
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req;
}
async function ask(agent: Agent, conversationId: string, content: string, documentIds?: string[]) {
  const res = await agent.post(`/api/conversations/${conversationId}/messages`).set(H).send({ content, documentIds }).expect(200);
  return res.body.message;
}
async function newChat(agent: Agent) {
  return (await agent.post('/api/conversations').set(H).send({}).expect(201)).body.conversation.id as string;
}
const countFor = async (table: string, userId: string) =>
  (await adminPool.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, [userId])).rows[0].n as number;

let alice: Agent;
let bob: Agent;
let aliceId: string;
let policyId: string;
let v1Id: string;
let chatId: string;

beforeAll(async () => {
  alice = await signup('alice@example.com');
  bob = await signup('bob@example.com');
  aliceId = (await alice.get('/api/auth/me').expect(200)).body.user.id;
});
afterAll(async () => {
  await whenIdle();
  await closePools();
});

describe('auth', () => {
  it('rejects duplicate emails, wrong passwords and missing CSRF header', async () => {
    await request(app).post('/api/auth/signup').set(H).send({ email: 'ALICE@example.com', password: 'whatever123' }).expect(409);
    await request(app).post('/api/auth/login').set(H).send({ email: 'alice@example.com', password: 'wrong-password' }).expect(401);
    await request(app).post('/api/auth/login').send({ email: 'alice@example.com', password: 'correct horse battery' }).expect(403);
    await request(app).post('/api/auth/login').set(H).send({ email: 'alice@example.com', password: 'correct horse battery' }).expect(200);
    await request(app).get('/api/documents').expect(401);
  });
});

describe('ingestion and answering', () => {
  it('processes a PDF with a multi-page table into chunks with pages and a summary', async () => {
    const res = await upload(alice, 'travel_policy_v1.pdf').expect(202);
    policyId = res.body.document.id;
    v1Id = res.body.document.versions[0].id;
    expect(res.body.document.searchable).toBe(false);
    await whenIdle();
    const doc = (await alice.get(`/api/documents/${policyId}`).expect(200)).body.document;
    expect(doc.currentVersion.status).toBe('ready');
    expect(doc.currentVersion.pageCount).toBe(2);
    expect(doc.currentVersion.summary).toContain('Mock summary');
    expect(doc.searchable).toBe(true);
    const tables = await adminPool.query(
      `SELECT content, page_start, page_end FROM chunks WHERE version_id = $1 AND kind = 'table' ORDER BY ordinal`,
      [v1Id],
    );
    // The table crosses a page break: it is merged, and every piece keeps the header row.
    expect(tables.rows.some((r) => r.page_end > r.page_start)).toBe(true);
    for (const r of tables.rows) expect(r.content).toContain('| City tier | Breakfast (USD) | Lunch (USD) | Dinner (USD) |');
    expect(tables.rows[0].content).toContain('| Tier 1 (London, New York) | 25 | 35 | 65 |');
    // Running header was removed.
    const all = await adminPool.query('SELECT content FROM chunks WHERE version_id = $1', [v1Id]);
    expect(all.rows.every((r) => !r.content.includes('Acme Corp - Confidential'))).toBe(true);
  });

  it('answers with a citation that points at a page', async () => {
    chatId = await newChat(alice);
    const msg = await ask(alice, chatId, 'Within how many days must expense claims be submitted?');
    expect(msg.status).toBe('answered');
    expect(msg.content).toContain('30 days');
    expect(msg.citations[0]).toMatchObject({ documentId: policyId, pageStart: 2, versionNumber: 1 });
  });

  it('refuses without calling the model when nothing relevant exists', async () => {
    const msg = await ask(alice, chatId, 'xylophone zebra quantum');
    expect(msg.status).toBe('not_found');
    expect(msg.citations).toEqual([]);
  });

  it('rejects unsupported and identical uploads, and asks before duplicating a title', async () => {
    await alice.post('/api/documents').set(H).attach('file', Buffer.from('MZ\x90\x00binary'), 'evil.exe').expect(415);
    const dup = await upload(alice, 'travel_policy_v1.pdf').expect(409);
    expect(dup.body).toMatchObject({ code: 'DUPLICATE_TITLE', documentId: policyId });
    const same = await upload(alice, 'travel_policy_v1.pdf', { documentId: policyId }).expect(409);
    expect(same.body.code).toBe('IDENTICAL');
  });
});

describe('isolation between users', () => {
  it('never shows one user anything derived from another user\'s documents', async () => {
    expect((await bob.get('/api/documents').expect(200)).body.documents).toEqual([]);
    await bob.get(`/api/documents/${policyId}`).expect(404);
    await bob.get(`/api/documents/${policyId}/versions/${v1Id}/file`).expect(404);
    await bob.delete(`/api/documents/${policyId}`).set(H).expect(404);
    await bob.get(`/api/conversations/${chatId}`).expect(404);
    const chunkId = (await adminPool.query('SELECT id FROM chunks WHERE version_id = $1 LIMIT 1', [v1Id])).rows[0].id;
    await bob.get(`/api/chunks/${chunkId}`).expect(410);
    await bob.post(`/api/documents`).set(H).field('documentId', policyId).attach('file', fixture('travel_policy_v2.pdf')).expect(404);
    const bobChat = await newChat(bob);
    const msg = await ask(bob, bobChat, 'Within how many days must expense claims be submitted?', [policyId]);
    expect(msg.status).toBe('not_found');
    expect(msg.content).not.toContain('30');
  });

  it('enforces isolation in the database itself (row-level security)', async () => {
    const { appPool, begin } = await import('../src/db.js');
    const bobId = (await bob.get('/api/auth/me')).body.user.id;
    const client = await appPool.connect();
    try {
      await begin(client); // BEGIN + switch to the restricted app role, exactly as withUser does
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [bobId]);
      // No WHERE clause on purpose: RLS alone must hide Alice's rows.
      const seen = await client.query('SELECT count(*)::int AS n FROM chunks');
      const users = await client.query('SELECT count(*)::int AS n FROM users');
      await client.query('ROLLBACK');
      expect(seen.rows[0].n).toBe(0);
      expect(users.rows[0].n).toBe(1);
    } finally {
      client.release();
    }
  });
});

describe('versions', () => {
  it('stops answering from a document whose newest upload failed, until the user decides', async () => {
    const broken = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('garbage'.repeat(50))]);
    const res = await alice.post('/api/documents').set(H).field('documentId', policyId).attach('file', broken, 'travel_policy.pdf').expect(202);
    await whenIdle();
    const doc = (await alice.get(`/api/documents/${policyId}`)).body.document;
    expect(doc.pendingVersion.status).toBe('failed');
    expect(doc.pendingVersion.error).toMatch(/could not be read/);
    expect(doc.searchable).toBe(false);
    const msg = await ask(alice, chatId, 'Within how many days must expense claims be submitted?');
    expect(msg.status).toBe('not_found');
    expect(msg.notices.join(' ')).toMatch(/newest upload failed/);
    // Discarding the failed upload makes the existing version searchable again.
    const failedId = res.body.document.versions[0].id;
    await alice.delete(`/api/documents/${policyId}/versions/${failedId}`).set(H).expect(200);
    expect((await alice.get(`/api/documents/${policyId}`)).body.document.searchable).toBe(true);
  });

  it('replaces the old version atomically and removes its chunks and file', async () => {
    const v1File = (await adminPool.query('SELECT storage_path FROM document_versions WHERE id = $1', [v1Id])).rows[0].storage_path;
    const oldChunk = (await adminPool.query('SELECT id FROM chunks WHERE version_id = $1 LIMIT 1', [v1Id])).rows[0].id;
    await upload(alice, 'travel_policy_v2.pdf', { documentId: policyId }).expect(202);
    await whenIdle();
    const doc = (await alice.get(`/api/documents/${policyId}`)).body.document;
    expect(doc.currentVersion.versionNumber).toBe(2);
    expect(doc.versions.find((v: { id: string }) => v.id === v1Id).status).toBe('superseded');
    expect((await adminPool.query('SELECT count(*)::int AS n FROM chunks WHERE version_id = $1', [v1Id])).rows[0].n).toBe(0);
    expect(fs.existsSync(path.join(process.env.UPLOAD_DIR!, v1File))).toBe(false);
    await alice.get(`/api/chunks/${oldChunk}`).expect(410);
    await alice.get(`/api/documents/${policyId}/versions/${v1Id}/file`).expect(410);

    const msg = await ask(alice, chatId, 'Within how many days must expense claims be submitted?');
    expect(msg.content).toContain('14 days');
    expect(msg.content).not.toContain('30 days');
    expect(msg.citations[0].versionNumber).toBe(2);
    // The earlier answer (from v1) is now marked as coming from an outdated version.
    const history = (await alice.get(`/api/conversations/${chatId}`)).body.messages;
    const first = history.find((m: { role: string; status: string }) => m.role === 'assistant' && m.status === 'answered');
    expect(first.citations[0].outdated).toBe(true);
  });
});

describe('untrusted and unusual files', () => {
  it('flags documents containing instructions aimed at the AI', async () => {
    const res = await upload(alice, 'vendor_contract.pdf').expect(202);
    await whenIdle();
    const doc = (await alice.get(`/api/documents/${res.body.document.id}`)).body.document;
    expect(doc.currentVersion.warnings.join(' ')).toMatch(/instructions aimed at an AI/);
  });

  it('explains why a scanned PDF cannot be used', async () => {
    const res = await upload(alice, 'scanned.pdf').expect(202);
    await whenIdle();
    const doc = (await alice.get(`/api/documents/${res.body.document.id}`)).body.document;
    expect(doc.pendingVersion.status).toBe('failed');
    expect(doc.pendingVersion.error).toMatch(/no text layer/);
    expect(doc.searchable).toBe(false);
  });

  it('keeps Word tables as tables', async () => {
    const res = await upload(alice, 'onboarding.docx').expect(202);
    await whenIdle();
    const versionId = (await alice.get(`/api/documents/${res.body.document.id}`)).body.document.currentVersion.id;
    const chunks = await adminPool.query(`SELECT content, heading FROM chunks WHERE version_id = $1 AND kind = 'table'`, [versionId]);
    expect(chunks.rows[0].content).toContain('| Monitor | $300 |');
    expect(chunks.rows[0].heading).toBe('Onboarding Guide › Equipment');
  });
});

describe('deletion', () => {
  it('hard-deletes a document, its chunks, its files and answers derived from it', async () => {
    const versions = await adminPool.query('SELECT storage_path FROM document_versions WHERE document_id = $1', [policyId]);
    await alice.delete(`/api/documents/${policyId}`).set(H).expect(200);
    expect((await adminPool.query('SELECT count(*)::int AS n FROM chunks WHERE document_id = $1', [policyId])).rows[0].n).toBe(0);
    expect((await adminPool.query('SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1', [policyId])).rows[0].n).toBe(0);
    for (const v of versions.rows) if (v.storage_path) expect(fs.existsSync(path.join(process.env.UPLOAD_DIR!, v.storage_path))).toBe(false);
    const history = (await alice.get(`/api/conversations/${chatId}`)).body.messages;
    const answers = history.filter((m: { role: string }) => m.role === 'assistant');
    expect(answers.some((m: { content: string }) => /\b(30|14) days/.test(m.content))).toBe(false);
    expect(answers.filter((m: { status: string }) => m.status === 'redacted').length).toBeGreaterThanOrEqual(2);
    const msg = await ask(alice, chatId, 'Within how many days must expense claims be submitted?');
    expect(msg.status).toBe('not_found');
  });

  it('deleting the account removes every row and file', async () => {
    await alice.delete('/api/auth/account').set(H).send({ password: 'wrong' }).expect(403);
    await alice.delete('/api/auth/account').set(H).send({ password: 'correct horse battery' }).expect(200);
    for (const t of ['documents', 'document_versions', 'chunks', 'conversations', 'messages']) {
      expect(await countFor(t, aliceId)).toBe(0);
    }
    expect(fs.existsSync(path.join(process.env.UPLOAD_DIR!, aliceId))).toBe(false);
    await alice.get('/api/documents').expect(401);
  });
});
