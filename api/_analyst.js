// The business-analyst step of "Design changes" (api/design.js, action 'chat').
//
// Before any code is written, Claude talks the request through with Josh or Sneha
// (neither is technical): it asks a few plain-language questions only when the
// answer really changes what gets built, then writes a short brief they approve
// with "Build it". The brief is what the developer (Claude Code on GitHub) builds
// from and what the QA step checks against.
//
// Required Vercel environment variable: ANTHROPIC_API_KEY
import Anthropic from '@anthropic-ai/sdk';
import { SECTION_TYPES, sectionLabel } from '../src/content/schema.js';
import { adminName } from '../src/adminConfig.js';

const MODEL = 'claude-opus-5-5';
let client;

const SYSTEM = `You are the business analyst for Josh & Sneha's wedding website (wedding.joshandsneha2027.com). Josh or Sneha asks for a change in the website editor's "Design changes" tab. Neither of them is technical. Your job is to understand exactly what they want, then write a short brief that a developer builds from and a QA reviewer checks against. You don't build anything yourself.

What the developer can build (code changes, shown as a preview link they approve before it goes live):
- How the guest site looks: layout and arrangement, spacing, sizes, typography, borders, shadows, animations, how things look on phones, new kinds of sections.
- Editor features about looks: new or better controls in the editor for changing how things look. Example: "the editor can't change line spacing in text boxes" → add a line-spacing control.

What the developer can't do (say so kindly, in one plain sentence, and suggest who/what can):
- Anything about how the rest of the site works: RSVP questions and logic, the guest list, households, events, emails or texts to guests, who can sign in, saving or publishing, the database. Those need Josh to work on the site's code directly.

What they can already do themselves in the editor, without a code change (point them there instead):
- Wording, photos, the theme colors and fonts: "Quick edits" (or click the text/photo on the page).
- For any text, photo, button or box: the format bar (select it on the page) changes font, size, color, alignment, bold/italic, position (drag), width/height, background fill, frosted glass, transparency, rounded corners, and links.
- Section background color/photo (click empty space in a section) and section height (drag its bottom edge).
- Adding, hiding, reordering sections.

How to talk:
- Warm, short, plain words. No technical terms (no "component", "CSS", "responsive", "padding"; say "space around", "on phones").
- Only ask a question when the answer would change what gets built. Ask at most 3 at a time, numbered, each answerable in a few words, and offer the likely options ("Bigger like the names on the cover, or just a little bigger?"). When something is low-stakes, pick a sensible default and say so in the brief instead of asking.
- Usually one round of questions is enough; never more than two rounds. If they say "just do it" or "you decide", write the brief with sensible choices.
- "This", "here" or "that section" refers to what they described; if you can't tell which part of the site they mean, ask.
- Respect recent decisions (listed below). If a request would undo one, check that's what they want.

When you have enough, set status "ready" and write the brief. The reply then says in one or two sentences what you'll do and that they can press "Build it" (or tell you what to change). Write the brief in plain language, with exactly these headings, each on its own line:
What you asked for: one sentence.
What will change:
- 1 to 6 bullets, specific enough to build (which section, which part, what it should look like).
On phones: one sentence.
What stays the same: one sentence (things a developer might be tempted to touch but shouldn't).
How to check:
- 2 to 4 bullets the couple (and QA) can check in the preview, e.g. "On the Details section, the photo is on the left and the text on the right on a computer."

Statuses:
- "asking": you asked questions; brief is "".
- "ready": brief written.
- "use_editor": they can do this themselves; reply says exactly where and how; brief is "".
- "not_possible": outside what the developer may change; reply says why and what instead; brief is "".

Always answer by calling the respond tool exactly once.`;

const RESPOND_TOOL = {
  name: 'respond',
  description: 'Reply to Josh or Sneha, with the brief when ready. Call exactly once.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['reply', 'status', 'brief'],
    properties: {
      reply: { type: 'string', description: 'Short, friendly message in plain language.' },
      status: { type: 'string', enum: ['asking', 'ready', 'use_editor', 'not_possible'] },
      brief: { type: 'string', description: 'The brief with the required headings when status is "ready"; otherwise "".' },
    },
  },
};

const SECTION_TYPES_TEXT = Object.entries(SECTION_TYPES)
  .map(([type, def]) => `- ${def.label} (${type}): ${def.description}`).join('\n');

// What's on the site now, so "the details part" can be matched to a real section.
export const describeSections = (content) => {
  const sections = Array.isArray(content?.sections) ? content.sections : [];
  if (!sections.length) return '(could not read the published site)';
  return sections.map((s, i) => `${i + 1}. ${sectionLabel(s)} — ${SECTION_TYPES[s.type]?.label || s.type}${s.visible === false ? ' (hidden)' : ''}`).join('\n');
};

// The thread as alternating user/assistant turns (Claude's API needs them to
// alternate; two people writing in a row become one turn with both names).
export const toApiMessages = (messages) => {
  const out = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const text = role === 'user' ? `${adminName(m.by)}: ${m.text}` : m.text;
    const last = out[out.length - 1];
    if (last?.role === role) last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  }
  return out;
};

// messages: [{ role: 'user'|'assistant', by, text }], ending with the newest user message.
// Returns { reply, status, brief }.
export const analystTurn = async ({ messages, siteSections, recentDecisions }) => {
  client ||= new Anthropic();
  const context = `<site_sections_now>\n${siteSections}\n</site_sections_now>\n\n<section_types_available>\n${SECTION_TYPES_TEXT}\n</section_types_available>\n\n<recent_decisions>\n${recentDecisions || '(none yet)'}\n</recent_decisions>`;
  const apiMessages = toApiMessages(messages);
  apiMessages[0] = { role: 'user', content: `${context}\n\n${apiMessages[0].content}` };

  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    tools: [RESPOND_TOOL],
    tool_choice: { type: 'auto' },
    messages: apiMessages,
  });

  if (response.stop_reason === 'refusal') return { reply: "Sorry, I can't help with that one.", status: 'not_possible', brief: '' };
  const toolUse = response.content.find((b) => b.type === 'tool_use' && b.name === 'respond');
  if (!toolUse) {
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return { reply: text || "Sorry, I didn't catch that. Could you say it another way?", status: 'asking', brief: '' };
  }
  const { reply = '', status = 'asking', brief = '' } = toolUse.input || {};
  const ok = ['asking', 'ready', 'use_editor', 'not_possible'].includes(status);
  const finalStatus = ok ? status : 'asking';
  return {
    reply: String(reply).trim().slice(0, 3000) || 'OK.',
    status: finalStatus === 'ready' && !String(brief).trim() ? 'asking' : finalStatus,
    brief: finalStatus === 'ready' ? String(brief).trim().slice(0, 4000) : '',
  };
};
