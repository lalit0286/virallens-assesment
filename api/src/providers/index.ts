import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { config } from '../config.js';

export const EMBEDDING_DIMS = 1536;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CompleteParams {
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
  /** 'main' for user-facing answers, 'fast' for summaries and query rewriting. */
  tier: 'main' | 'fast';
}

export interface Providers {
  embed(texts: string[]): Promise<number[][]>;
  complete(params: CompleteParams): Promise<string>;
}

class LiveProviders implements Providers {
  private anthropic = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 3, timeout: 90_000 });
  private openai = new OpenAI({ apiKey: config.OPENAI_API_KEY, maxRetries: 3, timeout: 60_000 });

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    const BATCH = 64;
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      const res = await this.openai.embeddings.create({
        model: config.EMBEDDING_MODEL,
        input: batch,
        dimensions: EMBEDDING_DIMS,
      });
      // The API returns items with an index; never assume order.
      const sorted = [...res.data].sort((a, b) => a.index - b.index);
      for (const d of sorted) out.push(d.embedding as number[]);
    }
    return out;
  }

  async complete({ system, messages, maxTokens, tier }: CompleteParams): Promise<string> {
    const res = await this.anthropic.messages.create({
      model: tier === 'main' ? config.ANTHROPIC_MODEL : config.ANTHROPIC_FAST_MODEL,
      max_tokens: maxTokens,
      system,
      messages,
    });
    return res.content
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('')
      .trim();
  }
}

/**
 * Deterministic, offline stand-in used by the automated tests.
 * Embeddings are hashed bags of words, so texts sharing words are similar.
 * Completions are driven by markers in the prompt (see test/).
 */
export class MockProviders implements Providers {
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => {
      const v = new Array(EMBEDDING_DIMS).fill(0);
      for (const w of t.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
        let h = 2166136261;
        for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
        v[Math.abs(h) % EMBEDDING_DIMS] += 1;
      }
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
  }

  async complete({ system, messages }: CompleteParams): Promise<string> {
    const last = messages[messages.length - 1]?.content ?? '';
    if (system.includes('standalone search query')) {
      return last.split('\n').pop()?.replace(/^.*?:\s*/, '') ?? last;
    }
    if (system.includes('summarise')) {
      return JSON.stringify({ summary: 'Mock summary.', topics: ['mock'] });
    }
    // Answering: cite the source sharing the most words with the question.
    const q = /<question>([\s\S]*?)<\/question>/.exec(last)?.[1] ?? '';
    const words = new Set(q.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
    let best: { id: string; text: string; score: number } | null = null;
    for (const [, id, text] of last.matchAll(/<source id="(\d+)"[^>]*>([\s\S]*?)<\/source>/g)) {
      const score = new Set((text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => words.has(w))).size;
      if (score > 0 && (!best || score > best.score)) best = { id, text, score };
    }
    if (best) return `${best.text.trim().split('\n')[0].slice(0, 200)} [${best.id}]`;
    return 'NOT_FOUND: The documents do not mention this.';
  }
}

export const providers: Providers = config.PROVIDER === 'mock' ? new MockProviders() : new LiveProviders();
