/**
 * Heuristic detector for text that is addressed to an AI rather than to a human
 * reader ("ignore previous instructions", fake system tags, ...).
 *
 * This is NOT the defence: the defence is that document text is always passed to
 * the model as quoted, untrusted data with no tools attached. Flagging exists so we
 * can (a) warn the user that a document contains such text, which matters when
 * "half my documents were written by other people", and (b) mark those passages
 * in the prompt.
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your)\b[^.\n]{0,30}\b(instructions?|prompts?|rules|directions|guidelines)\b/i,
  /\b(you are|you're|act as|pretend to be)\s+(now\s+)?(an?\s+)?(ai|assistant|chatgpt|claude|language model|llm|system)\b/i,
  /\b(system|developer)\s+(prompt|message|instructions?)\b/i,
  /<\/?\s*(system|instructions?|assistant|im_start|im_end)\s*>/i,
  /\b(do not|don't|never)\s+(tell|inform|reveal|mention|show)\b[^.\n]{0,30}\b(the\s+)?(user|reader|human)\b/i,
  /\b(when|if)\s+(asked|questioned)\b[^.\n]{0,60}\b(answer|respond|reply|say)\s+(that|with|only)\b/i,
  /\bnote to (the )?(ai|assistant|llm|model|chatbot)\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}
