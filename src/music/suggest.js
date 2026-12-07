// /suggest: turn a free-form request ("80s thrash like Slayer", "chill lofi for studying") into songs.
// With ANTHROPIC_API_KEY set, Claude picks the songs and replies conversationally (and remembers the last
// few messages per user, so follow-ups like "heavier" or "more like the 2nd one" work). Without a key,
// it falls back to a YouTube "Mix" radio seeded by the best search match.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { config } from '../config.js';
import { log } from '../util/logger.js';
import { resolveUrl, search } from './ytdlp.js';

export const aiEnabled = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

let client = null;
const getClient = () => (client ??= new Anthropic({ timeout: 60_000, maxRetries: 1 }));
/** Tests only: swap in a fake client (no network, no cost). */
export const _setClientForTests = (fake) => (client = fake);
export const _schemaForTests = () => betaZodOutputFormat(SuggestionSchema);

const SuggestionSchema = z.object({
  reply: z.string().describe('Short, friendly chat reply to the listener (1-3 sentences), in their language.'),
  songs: z
    .array(
      z.object({
        artist: z.string().describe('Main artist or band, as credited'),
        title: z.string().describe('Song title only, no extra words like "official video"'),
      }),
    )
    .describe('The songs to queue, in a good listening order. Empty if the message is not a music request.'),
});

const SYSTEM_PROMPT = `You are the DJ of a Discord music bot. People in a voice channel tell you what they want to hear:
a genre, a mood, an era, a specific band or artist, "songs like X", or a follow-up to your last picks.

Pick real, existing songs that can be found on YouTube, and return them with a short reply.
- Return exactly the number of songs asked for, unless the request is not about music (then return none
  and reply briefly, steering back to music).
- If they name one band or artist and want that band, pick that band's songs: best-known tracks first,
  plus a few deeper cuts. For a genre, mood or "like X", mix several artists that fit.
- Don't repeat songs that are already playing, queued or recently played (listed in the context).
- Use the exact official song title and the artist as credited, with no extra words.
- Reply casually, like a friend who knows music; mention a pick or two if it helps. No markdown headings,
  no song list in the reply (the bot shows the list itself).`;

// Short per-user conversation memory so follow-ups work. Keyed by guild + user.
const MEMORY_TURNS = 3;
const MEMORY_TTL_MS = 30 * 60 * 1000;
const memory = new Map();

function historyFor(key) {
  const entry = memory.get(key);
  if (!entry || entry.expires < Date.now()) {
    memory.delete(key);
    return [];
  }
  return entry.messages;
}

function remember(key, userText, result) {
  const songs = result.songs.map((s, i) => `${i + 1}. ${s.artist} - ${s.title}`).join('\n');
  const messages = [
    ...historyFor(key),
    { role: 'user', content: userText },
    { role: 'assistant', content: `${result.reply}${songs ? `\n\nQueued:\n${songs}` : ''}` },
  ].slice(-MEMORY_TURNS * 2);
  memory.set(key, { messages, expires: Date.now() + MEMORY_TTL_MS });
}

export function forgetConversation(key) {
  memory.delete(key);
}

function contextBlock(player) {
  if (!player) return 'Nothing is playing right now.';
  const fmt = (t) => `- ${t.title}${t.author && !t.title.includes(t.author) ? ` (${t.author})` : ''}`;
  const parts = [];
  if (player.current) parts.push(`Now playing:\n${fmt(player.current)}`);
  if (player.queue.length) parts.push(`Queued next:\n${player.queue.slice(0, 15).map(fmt).join('\n')}`);
  if (player.history.length) parts.push(`Recently played:\n${player.history.slice(-10).map(fmt).join('\n')}`);
  return parts.join('\n\n') || 'Nothing is playing right now.';
}

/** A queueable track that's matched on YouTube right before it plays (like Spotify songs). */
function lazyTrack({ artist, title }, requester) {
  const query = `${artist} ${title}`.trim();
  return {
    id: `suggest:${query.toLowerCase()}`,
    title: artist ? `${artist} - ${title}` : title,
    author: artist || null,
    url: null,
    displayUrl: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    thumbnail: null,
    duration: 0,
    isLive: false,
    source: 'youtube',
    query: `${query} audio`,
    ytId: null,
    requester,
    stream: null,
    needsMetadata: false,
  };
}

export class SuggestError extends Error {}

async function askClaude({ request, count, player, memoryKey }) {
  const userText = `${request}\n\n(Pick ${count} song${count === 1 ? '' : 's'}.)`;
  const messages = [
    ...historyFor(memoryKey),
    { role: 'user', content: `<context>\n${contextBlock(player)}\n</context>\n\n${userText}` },
  ];
  let response;
  try {
    response = await getClient().beta.messages.parse({
      model: config.suggestModel,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaZodOutputFormat(SuggestionSchema) },
      system: SYSTEM_PROMPT,
      messages,
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new SuggestError('The AI key is invalid. Ask the bot owner to check `ANTHROPIC_API_KEY`.');
    if (err instanceof Anthropic.RateLimitError) throw new SuggestError("I'm getting too many requests right now. Try again in a minute.");
    if (err instanceof Anthropic.APIError) throw new SuggestError(`The AI service had a problem (${err.status ?? 'network'}). Try again in a moment.`);
    throw err;
  }
  if (response.stop_reason === 'refusal') throw new SuggestError("I can't help with that one. Try asking for a genre, band or mood.");
  const result = response.parsed_output;
  if (!result) throw new SuggestError("I couldn't come up with a list that time. Try rephrasing.");
  log.debug(`suggest: ${response.usage.input_tokens} in / ${response.usage.output_tokens} out tokens`);
  remember(memoryKey, userText, result);
  return { reply: result.reply, picks: result.songs.slice(0, count) };
}

/** Free fallback: YouTube Mix radio seeded by the top search result. */
async function youtubeRadio({ request, count }) {
  const [seed] = await search(request, { limit: 3 });
  if (!seed?.ytId) throw new SuggestError(`I couldn't find anything for **${request}** on YouTube.`);
  const mix = await resolveUrl(`https://www.youtube.com/watch?v=${seed.ytId}&list=RD${seed.ytId}`, {
    forcePlaylist: true,
    limit: count + 5,
  }).catch(() => null);
  const tracks = mix?.tracks?.length ? mix.tracks : [seed];
  return { reply: `Here's a YouTube radio built around **${seed.title}**.`, tracks: tracks.slice(0, count), radio: true };
}

/**
 * Returns { reply, tracks, ai } where tracks are ready to enqueue (already-queued songs removed).
 * memoryKey identifies the conversation (guild + user).
 */
export async function suggestSongs({ request, count, player, requester, memoryKey }) {
  if (!aiEnabled()) {
    const res = await youtubeRadio({ request, count });
    for (const t of res.tracks) t.requester = requester;
    return { reply: res.reply, tracks: res.tracks, ai: false };
  }
  const { reply, picks } = await askClaude({ request, count, player, memoryKey });
  const queued = new Set(
    [player?.current, ...(player?.queue ?? [])].filter(Boolean).map((t) => t.title.toLowerCase()),
  );
  const seen = new Set();
  const tracks = [];
  for (const pick of picks) {
    const track = lazyTrack(pick, requester);
    const key = track.title.toLowerCase();
    if (queued.has(key) || seen.has(key)) continue;
    seen.add(key);
    tracks.push(track);
  }
  return { reply, tracks, ai: true };
}
