import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Hammer, Loader2, RotateCcw, Send, ShieldCheck, Trash2 } from 'lucide-react';

// "Design changes" tab: a shared conversation with Claude about a code change to how
// the site looks (layout, sizes, new section designs, editor look features…).
//   1. Analyst: Claude asks a few plain questions and writes a plan (api/_analyst.js).
//   2. "Build it": Claude Code builds it on GitHub, a QA review checks screenshots on
//      desktop and phone (and may fix small things), and Vercel makes a preview link.
//   3. "Approve & publish" puts it live. Josh and Sneha see the same threads.
// Server side: api/design.js and .github/workflows/design-change.yml.

const STATE = {
  planning: { label: 'Planning with Claude', tone: 'text-[#6c5d84] bg-[#efeaf5]' },
  working: { label: 'Building & testing… (5–15 min)', tone: 'text-[#6c5d84] bg-[#efeaf5]' },
  building: { label: 'Making the preview…', tone: 'text-[#6c5d84] bg-[#efeaf5]' },
  ready: { label: 'Ready to review', tone: 'text-[#11704f] bg-[#e2f3ec]' },
  failed: { label: 'Couldn’t make this change', tone: 'text-[#a3401f] bg-[#fbe8e1]' },
  published: { label: 'Published', tone: 'text-[#4b4652] bg-[#efeae2]' },
  discarded: { label: 'Discarded', tone: 'text-[#8b8590] bg-[#f4f0e9]' },
};

const QA_RESULT = {
  PASS: { label: 'Tested: looks good', tone: 'text-[#11704f] bg-[#e2f3ec] border-[#11704f]/20' },
  FIXED: { label: 'Tested: small problems fixed', tone: 'text-[#11704f] bg-[#e2f3ec] border-[#11704f]/20' },
  CONCERNS: { label: 'Tested: check these in the preview', tone: 'text-[#8a5a00] bg-[#fdf3dc] border-[#8a5a00]/25' },
};

const EXAMPLES = [
  'Make the names on the cover bigger and add more space above them',
  'Put the wedding details photo on the left and the text on the right',
  'Turn the FAQ into click-to-open questions',
  'I want to change the line spacing in text boxes',
];

const ago = (ms) => {
  if (!ms) return '';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const parseQa = (qa) => {
  const m = /^RESULT:\s*(PASS|FIXED|CONCERNS)/m.exec(qa || '');
  if (!m) return null;
  return { result: m[1], text: qa.slice(m.index + m[0].length).trim() };
};

function QaReport({ qa }) {
  const parsed = parseQa(qa);
  if (!parsed) return null;
  const look = QA_RESULT[parsed.result];
  return (
    <div className={`rounded-lg border p-2.5 space-y-1 ${look.tone}`}>
      <p className="flex items-center gap-1.5 text-[11px] font-semibold"><ShieldCheck className="w-3.5 h-3.5" /> {look.label}</p>
      <p className="text-xs whitespace-pre-wrap text-[#333036]/85">{parsed.text}</p>
    </div>
  );
}

function Plan({ brief }) {
  return (
    <div className="rounded-lg border border-[#6c5d84]/25 bg-[#6c5d84]/5 p-2.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#6c5d84] mb-1">The plan</p>
      <p className="text-xs whitespace-pre-wrap text-[#333036]">{brief}</p>
    </div>
  );
}

function Thread({ messages, thinking }) {
  return (
    <div className="space-y-1.5">
      {messages.map((m, i) => (
        <div key={i} className={`flex ${m.role === 'assistant' ? 'justify-start' : 'justify-end'}`}>
          <div className={`max-w-[92%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap ${m.role === 'assistant' ? 'bg-[#f6f3ee] text-[#333036] rounded-bl-md' : 'bg-[#6c5d84] text-white rounded-br-md'}`}>
            <p className={`text-[10px] font-semibold mb-0.5 ${m.role === 'assistant' ? 'text-[#6c5d84]' : 'text-white/75'}`}>{m.byName}</p>
            {m.text}
          </div>
        </div>
      ))}
      {thinking && <p className="flex items-center gap-1.5 text-xs text-[#333036]/60"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Claude is thinking…</p>}
    </div>
  );
}

// onApplyPatch(patch): a clean-up was approved; apply its content patch to the draft.
export default function DesignPanel({ getToken, onApplyPatch }) {
  const [items, setItems] = useState(null);
  const [text, setText] = useState('');
  const [pendingNew, setPendingNew] = useState('');  // first message while the new thread is created
  const [busy, setBusy] = useState('');       // '' | 'create' | `${action}:${id}`
  const [error, setError] = useState('');
  const [itemError, setItemError] = useState({ id: '', message: '' }); // shown on that request's card
  const [followUp, setFollowUp] = useState({}); // id -> text
  const [reply, setReply] = useState({});       // id -> text (planning threads)
  const [confirming, setConfirming] = useState(null);
  const timer = useRef(null);

  const call = useCallback(async (body) => {
    const res = await fetch('/api/design', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await getToken()}` },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }, [getToken]);

  const load = useCallback(async () => {
    try {
      const { items: list } = await call({ action: 'list' });
      setItems(list);
      setError('');
      return list;
    } catch (err) {
      setError(err.message);
      setItems((x) => x || []);
      return [];
    }
  }, [call]);

  // Poll every 15 s while something is building, every 20 s while a plan is being
  // discussed (the other person may be chatting too), otherwise every minute.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const list = await load();
      if (cancelled) return;
      const active = list.some((i) => ['working', 'building'].includes(i.state));
      const planning = list.some((i) => i.state === 'planning');
      timer.current = setTimeout(tick, active ? 15000 : planning ? 20000 : 60000);
    };
    tick();
    return () => { cancelled = true; clearTimeout(timer.current); };
  }, [load]);

  const act = async (key, body, after) => {
    setBusy(key);
    setError('');
    setItemError({ id: '', message: '' });
    const id = body.id || body.followUpOf || '';
    try { const data = await call(body); after?.(data); await load(); } catch (err) {
      // Show the problem next to the button that was pressed, not at the top of the list.
      if (id) setItemError({ id, message: err.message }); else setError(err.message);
      await load();
    } finally { setBusy(''); }
  };

  const startNew = () => {
    const message = text.trim();
    if (!message) return;
    setPendingNew(message);
    setText('');
    act('create', { action: 'chat', message }, () => setPendingNew(''));
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-4 py-3 border-b border-[#333036]/10 text-[11px] text-[#333036]/65 leading-relaxed">
        For changes to the <strong>design itself</strong> or <strong>new editor tools</strong>: layout, sizes, spacing, new section styles, a new formatting control. Tell Claude what you'd like; it asks a few questions, writes a plan, then builds and tests it and sends a preview. Nothing changes for guests until one of you approves. Wording, photos, colors and fonts are faster in <strong>Quick edits</strong>.
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {error && <p className="text-xs text-[#a3401f] bg-[#fbe8e1] rounded-lg p-2.5">{error}</p>}
        {items === null && <p className="flex items-center gap-2 text-xs text-[#333036]/60"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</p>}
        {items?.length === 0 && !error && !pendingNew && (
          <div className="space-y-2">
            <p className="text-xs text-[#333036]/60">Ideas:</p>
            {EXAMPLES.map((e) => (
              <button key={e} onClick={() => setText(e)} className="block w-full text-left text-sm rounded-lg border border-[#6c5d84]/25 bg-[#6c5d84]/5 px-3 py-2 text-[#333036] hover:bg-[#6c5d84]/10">{e}</button>
            ))}
          </div>
        )}

        {pendingNew && busy === 'create' && (
          <div className="rounded-xl border border-[#333036]/12 bg-white p-3">
            <Thread messages={[{ role: 'user', text: pendingNew, byName: 'You' }]} thinking />
          </div>
        )}

        {items?.map((it) => {
          const st = STATE[it.state] || STATE.working;
          const active = it.state === 'working' || it.state === 'building';
          const planning = it.state === 'planning';
          const open = !['published', 'discarded', 'planning'].includes(it.state);
          const canBuild = planning && it.brief && it.analystStatus === 'ready';
          const thinking = busy === `chat:${it.id}`;
          return (
            <div key={it.id} className="rounded-xl border border-[#333036]/12 bg-white p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${st.tone}`}>
                  {active && <Loader2 className="w-3 h-3 animate-spin" />}{st.label}
                </span>
                <span className="text-[11px] text-[#333036]/50">{ago(it.createdAt)}</span>
              </div>

              {planning ? (
                <>
                  <Thread messages={thinking ? [...it.messages, { role: 'user', text: reply[it.id] || '…', byName: 'You' }] : it.messages} thinking={thinking} />
                  {canBuild && !thinking && (
                    <>
                      <Plan brief={it.brief} />
                      <button disabled={!!busy} onClick={() => act(`build:${it.id}`, { action: 'build', id: it.id })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#6c5d84] text-white px-3 py-1.5 text-xs font-semibold hover:bg-[#524569] disabled:opacity-50">
                        {busy === `build:${it.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Hammer className="w-3.5 h-3.5" />} Build it
                      </button>
                    </>
                  )}
                  <form onSubmit={(e) => {
                    e.preventDefault();
                    const message = (reply[it.id] || '').trim();
                    if (message) act(`chat:${it.id}`, { action: 'chat', id: it.id, message }, () => setReply((r) => ({ ...r, [it.id]: '' })));
                  }} className="flex gap-2 pt-1">
                    <input value={reply[it.id] || ''} onChange={(e) => setReply({ ...reply, [it.id]: e.target.value })} maxLength={2000} disabled={thinking}
                      placeholder={canBuild ? 'Anything to change in the plan?' : 'Reply to Claude…'}
                      className="flex-1 min-w-0 h-8 rounded-lg border border-[#333036]/20 px-2.5 text-xs outline-none focus:border-[#6c5d84]" />
                    <button type="submit" disabled={!!busy || !(reply[it.id] || '').trim()} title="Send"
                      className="inline-flex items-center gap-1 rounded-lg border border-[#333036]/20 px-2.5 text-xs disabled:opacity-40 hover:bg-[#f6f3ee]">
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </form>
                </>
              ) : (
                <>
                  <p className="text-sm text-[#333036]">{it.kind === 'cleanup' && <span className="mr-1.5 inline-flex rounded bg-[#6c5d84]/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#6c5d84] align-middle">Clean up</span>}{it.text}</p>
                  {it.history.map((h, i) => <p key={i} className="text-xs text-[#333036]/70 border-l-2 border-[#6c5d84]/30 pl-2">Then{h.byName ? ` (${h.byName})` : ''}: {h.text}</p>)}
                  <p className="text-[11px] text-[#333036]/50">Asked by {it.byName}</p>
                  {it.brief && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-[#6c5d84]">The plan{it.messages?.length ? ' and conversation' : ''}</summary>
                      <div className="pt-2 space-y-2"><Plan brief={it.brief} />{it.messages?.length > 0 && <Thread messages={it.messages} />}</div>
                    </details>
                  )}
                  {it.summary && it.state !== 'failed' && <p className="text-xs text-[#333036]/80 bg-[#f6f3ee] rounded-lg p-2">Claude: {it.summary}</p>}
                  {it.state === 'ready' && <QaReport qa={it.qa} />}
                  {it.state === 'failed' && it.reason && <p className="text-xs text-[#a3401f]">{it.reason}</p>}
                </>
              )}

              {itemError.id === it.id && itemError.message && <p className="text-xs text-[#a3401f] bg-[#fbe8e1] rounded-lg p-2.5">{itemError.message}</p>}

              {it.state === 'ready' && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <a href={it.previewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-[#6c5d84]/40 px-3 py-1.5 text-xs font-semibold text-[#6c5d84] hover:bg-[#6c5d84]/5">
                    <ExternalLink className="w-3.5 h-3.5" /> Open preview
                  </a>
                  {confirming === it.id ? (
                    <>
                      <button disabled={!!busy} onClick={() => act(`approve:${it.id}`, { action: 'approve', id: it.id }, (data) => { setConfirming(null); if (data?.patch?.length) onApplyPatch?.(data.patch); })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#11704f] text-white px-3 py-1.5 text-xs font-semibold disabled:opacity-50">
                        {busy === `approve:${it.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Yes, publish to everyone
                      </button>
                      <button onClick={() => setConfirming(null)} className="text-xs text-[#333036]/60 px-2">Cancel</button>
                    </>
                  ) : (
                    <button onClick={() => setConfirming(it.id)} className="inline-flex items-center gap-1.5 rounded-lg bg-[#6c5d84] text-white px-3 py-1.5 text-xs font-semibold hover:bg-[#524569]">
                      <Check className="w-3.5 h-3.5" /> Approve & publish
                    </button>
                  )}
                </div>
              )}

              {open && !active && (
                <div className="pt-1 space-y-2">
                  <div className="flex gap-2">
                    <input value={followUp[it.id] || ''} onChange={(e) => setFollowUp({ ...followUp, [it.id]: e.target.value })}
                      placeholder={it.state === 'failed' ? 'Try again with different wording…' : 'Ask for a tweak…'}
                      className="flex-1 min-w-0 h-8 rounded-lg border border-[#333036]/20 px-2.5 text-xs outline-none focus:border-[#6c5d84]" />
                    <button disabled={!!busy || !(followUp[it.id] || '').trim()} title="Send tweak"
                      onClick={() => act(`follow:${it.id}`, { action: 'create', request: followUp[it.id], followUpOf: it.id }, () => setFollowUp({ ...followUp, [it.id]: '' }))}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#333036]/20 px-2.5 text-xs disabled:opacity-40 hover:bg-[#f6f3ee]">
                      {busy === `follow:${it.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Redo
                    </button>
                  </div>
                </div>
              )}

              {(open || planning) && !active && (
                <button disabled={!!busy} onClick={() => act(`discard:${it.id}`, { action: 'discard', id: it.id })}
                  className="inline-flex items-center gap-1 text-[11px] text-[#333036]/55 hover:text-[#a3401f]">
                  {busy === `discard:${it.id}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />} {planning ? 'Never mind' : 'Discard this change'}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <form onSubmit={(e) => { e.preventDefault(); startNew(); }} className="border-t border-[#333036]/10 p-3">
        <div className="rounded-xl border border-[#333036]/20 bg-white focus-within:border-[#6c5d84] px-3 py-2">
          <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); startNew(); } }}
            placeholder="What would you like to change? e.g. “move the countdown above the details”"
            className="w-full resize-none outline-none text-sm bg-transparent" />
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-[#333036]/45">Starts a new request. Nothing changes for guests until you approve.</span>
            <button type="submit" disabled={busy === 'create' || !text.trim()} className="inline-flex items-center gap-1.5 rounded-full bg-[#6c5d84] text-white px-3 py-1 text-xs font-semibold disabled:opacity-30">
              {busy === 'create' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />} Send
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// Controlled when tab/onTab are given (EditorPage opens Design changes after a Clean up).
export function ClaudeTabs({ quick, design, tab: outerTab, onTab }) {
  const [innerTab, setInnerTab] = useState('quick');
  const tab = outerTab ?? innerTab;
  const setTab = onTab ?? setInnerTab;
  return (
    <div className="flex flex-col h-full min-h-0 bg-white">
      <div className="flex border-b border-[#333036]/10 text-sm shrink-0">
        {[['quick', 'Quick edits'], ['design', 'Design changes']].map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`flex-1 py-2.5 ${tab === k ? 'text-[#6c5d84] font-semibold border-b-2 border-[#6c5d84]' : 'text-[#333036]/60 hover:text-[#333036]'}`}>{label}</button>
        ))}
      </div>
      <div className={tab === 'quick' ? 'flex-1 min-h-0' : 'hidden'}>{quick}</div>
      <div className={tab === 'design' ? 'flex-1 min-h-0' : 'hidden'}>{tab === 'design' ? design : null}</div>
    </div>
  );
}

