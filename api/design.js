// POST /api/design — design changes (code) requested from the website editor.
// Admins only. Talks to GitHub with a token limited to this repo:
//   { action: 'chat',    message, id? }           → business-analyst conversation before
//                                                    any code (api/_analyst.js): asks a few
//                                                    plain questions, then writes a brief.
//                                                    No id starts a new request ('planning').
//   { action: 'build',   id }                      → the brief is agreed: starts the workflow
//                                                    (developer → QA → preview)
//   { action: 'create',  request, followUpOf? }   → starts the "Design change" workflow
//                                                    directly (followUpOf: a tweak to a built one)
//   { action: 'create',  kind: 'cleanup', cleanup: { content, bases, desktop, phone, note } }
//                                                  → "Clean up": Claude Code rebuilds those
//                                                    sections as clean responsive code plus a
//                                                    content patch (src/content/designPatch.js)
//   { action: 'list' }                             → recent requests with live status
//   { action: 'approve', id }                      → merges the change into main (goes live);
//                                                    for a clean-up also applies its content
//                                                    patch to the published site and returns
//                                                    it ({ patch }) for the editor's draft
//   { action: 'discard', id }                      → closes it and deletes its branch
//
// Required Vercel environment variables:
//   GITHUB_DESIGN_TOKEN — fine-grained token for this repo with Actions, Contents
//                         and Pull requests: read & write (Metadata: read).
//   ANTHROPIC_API_KEY   — for the business-analyst chat.
// Optional: GITHUB_REPO (default jpmatthews165/wedding-rsvp-site),
//           VERCEL_AUTOMATION_BYPASS_SECRET (set automatically when Vercel's
//           "Protection Bypass for Automation" is on) so previews open without a Vercel login.
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { FieldValue } from 'firebase-admin/firestore';
import { verifyAdminToken, bearerToken } from './_admin.js';
import { getDb, readJsonBody } from './_lib.js';
import { applyPatch, cleanPatch } from '../src/content/designPatch.js';
import { sectionLabel } from '../src/content/schema.js';
import { adminName } from '../src/adminConfig.js';
import { analystTurn, describeSections } from './_analyst.js';

const REPO = process.env.GITHUB_REPO || 'jpmatthews165/wedding-rsvp-site';
const WORKFLOW = 'design-change.yml';
const COLLECTION = 'designRequests';
const PENDING = 'src/content/designPending.json';
// Requests made from a feature branch's preview build on (and merge back into) that
// branch, so new pipeline features can be tried before they reach main. Production
// (and anything else) uses main.
const HERE = process.env.VERCEL_GIT_COMMIT_REF || '';
const BASE = /^feature\/[A-Za-z0-9._-]+$/.test(HERE) ? HERE : 'main';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newId = () => `${new Date().toISOString().slice(5, 10).replace('-', '')}-${randomBytes(3).toString('hex')}`;
const QA_MARK = /\n*QA report:\n/;

// The last published changes, so the analyst and the developer don't undo them.
export const recentDecisions = async (col, excludeId) => {
  const snap = await col.orderBy('createdAt', 'desc').limit(40).get();
  return snap.docs.map((s) => s.data())
    .filter((d) => d.state === 'published' && d.id !== excludeId)
    .slice(0, 10)
    .map((d) => {
      const date = d.createdAt?.toDate?.().toISOString().slice(0, 10) || '';
      const what = (d.brief?.match(/What you asked for:\s*(.+)/)?.[1] || d.text || '').replace(/\s+/g, ' ').slice(0, 200);
      const done = (d.summary || '').replace(/\s+/g, ' ').slice(0, 200);
      return `- ${date} (${adminName(d.by)}): ${what}${done ? ` — done: ${done}` : ''}`;
    }).join('\n');
};

// What the developer builds from: the agreed brief, the conversation, recent decisions.
export const buildRequest = (d, decisions) => {
  const talk = (d.messages || []).map((m) => `${m.role === 'assistant' ? 'Analyst' : adminName(m.by)}: ${m.text}`).join('\n');
  return [
    `Brief agreed with ${adminName(d.by)}:`,
    d.brief,
    '',
    'The conversation it came from (for context; the brief wins where they differ):',
    talk.slice(-5000),
    '',
    'Recent design decisions (don\'t undo these unless the brief says to):',
    decisions || '(none)',
  ].join('\n').slice(0, 11500);
};

const gh = async (path, { method = 'GET', body } = {}) => {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_DESIGN_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'wedding-site-editor',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.message || `GitHub error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
};

const withBypass = (url) => {
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  if (!url || !secret) return url;
  return `${url}${url.includes('?') ? '&' : '?'}x-vercel-protection-bypass=${encodeURIComponent(secret)}&x-vercel-set-bypass-cookie=samesitenone`;
};

const dispatch = (doc, attempt, request, followUp, payload = '') => gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
  method: 'POST',
  body: {
    ref: doc.base || 'main',
    inputs: {
      kind: doc.kind || 'design',
      payload,
      request_id: doc.id,
      attempt: String(attempt),
      request,
      requested_by: doc.by,
      branch: doc.branch,
      follow_up: followUp ? 'true' : 'false',
    },
  },
});

// Works out where a request is now: working → ready (with preview) → published/discarded, or failed.
const refresh = async (ref, d) => {
  if (['published', 'discarded', 'planning'].includes(d.state)) return d;
  const update = {};

  // 1. Latest workflow run for this request's latest attempt.
  const runs = await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=40`);
  // Title format is "design <id> attempt <n>"; older runs were titled just "design <id>".
  const run = runs.workflow_runs.find((r) => r.display_title === `design ${d.id} attempt ${d.attempt}`)
    || (d.attempt === 1 ? runs.workflow_runs.find((r) => r.display_title === `design ${d.id}`) : null);
  if (!run) {
    // GitHub takes a few seconds to list a newly started run.
    update.state = 'working';
  } else if (run.status !== 'completed') {
    update.state = 'working';
    update.runUrl = run.html_url;
  } else if (run.conclusion !== 'success') {
    update.state = 'failed';
    update.runUrl = run.html_url;
    let reason = 'Something went wrong while making this change.';
    try {
      const jobs = await gh(`/repos/${REPO}/actions/runs/${run.id}/jobs`);
      for (const job of jobs.jobs) {
        const notes = await gh(`/repos/${REPO}/check-runs/${job.id}/annotations`);
        const hit = notes.find((a) => /^Design change/.test(a.title || ''));
        if (hit) {
          reason = hit.message.replace(/^No changes were made\.\s*/, '').replace(/^(OUT_OF_SCOPE|CONTENT_ONLY):\s*/, '');
          if (/not logged in|\/login|api key/i.test(reason)) reason = "Claude couldn't sign in on GitHub (the API key secret is missing or invalid). Josh needs to check the ANTHROPIC_API_KEY secret, then use Redo.";
          break;
        }
      }
    } catch { /* keep generic reason */ }
    update.reason = reason;
  } else {
    // 2. The change is on its branch: make sure there's a pull request.
    let pr = null;
    if (d.prNumber) pr = await gh(`/repos/${REPO}/pulls/${d.prNumber}`);
    if (!pr) {
      const owner = REPO.split('/')[0];
      const open = await gh(`/repos/${REPO}/pulls?state=all&head=${owner}:${encodeURIComponent(d.branch)}`);
      pr = open[0] || await gh(`/repos/${REPO}/pulls`, {
        method: 'POST',
        body: {
          title: `${d.kind === 'cleanup' ? 'Clean up' : 'Design'}: ${d.text.slice(0, 70)}`,
          head: d.branch,
          base: d.base || 'main',
          body: `Requested by ${d.by} from the website editor.\n\n> ${d.text.replace(/\n/g, '\n> ')}\n\nApprove or discard it in the editor (Ask Claude → Design changes).`,
        },
      });
      update.prNumber = pr.number;
      update.prUrl = pr.html_url;
    }
    if (pr.merged_at) update.state = 'published';
    else if (pr.state === 'closed') update.state = 'discarded';
    else {
      // 3. Vercel's preview for the branch's latest commit.
      const commit = await gh(`/repos/${REPO}/commits/${pr.head.sha}`);
      const body = commit.commit.message.split('\n\n').slice(2).join('\n\n').replace(/\n*Co-Authored-By:.*$/s, '').trim();
      const [summary, qa = ''] = body.split(QA_MARK);
      update.summary = summary.trim() || d.summary || '';
      update.qa = qa.trim();
      const deps = await gh(`/repos/${REPO}/deployments?sha=${pr.head.sha}&per_page=5`);
      let state = 'building';
      for (const dep of deps) {
        const statuses = await gh(`/repos/${REPO}/deployments/${dep.id}/statuses?per_page=5`);
        const s = statuses[0];
        if (s?.state === 'success' && s.environment_url) { state = 'ready'; update.previewUrl = s.environment_url; break; }
        if (s && ['failure', 'error'].includes(s.state)) { state = 'failed'; update.reason = 'The preview failed to build.'; }
      }
      if (state === 'building') {
        // Fallback: Vercel's commit status plus its predictable branch preview address.
        const combined = await gh(`/repos/${REPO}/commits/${pr.head.sha}/status`);
        const vercel = combined.statuses.find((x) => /vercel/i.test(x.context));
        if (vercel?.state === 'success') {
          state = 'ready';
          const [owner, name] = REPO.split('/');
          update.previewUrl = `https://${name}-git-${d.branch.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${owner.toLowerCase()}.vercel.app`;
        } else if (vercel?.state === 'failure' || vercel?.state === 'error') {
          state = 'failed';
          update.reason = 'The preview failed to build.';
        }
      }
      update.state = state;
    }
  }
  if (Object.keys(update).length) await ref.set({ ...update, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { ...d, ...update };
};

const publicView = (d) => ({
  id: d.id, text: d.text, by: d.by, byName: adminName(d.by), state: d.state, attempt: d.attempt, kind: d.kind || 'design', base: d.base || 'main',
  history: (d.history || []).map((h) => ({ ...h, byName: adminName(h.by) })), reason: d.reason || '', summary: d.summary || '', qa: d.qa || '',
  messages: (d.messages || []).map((m) => ({ role: m.role, text: m.text, byName: m.role === 'assistant' ? 'Claude' : adminName(m.by), at: m.at || null })),
  brief: d.brief || '', analystStatus: d.analystStatus || '',
  previewUrl: withBypass(d.previewUrl || ''), prUrl: d.prUrl || '', runUrl: d.runUrl || '',
  createdAt: d.createdAt?.toMillis?.() || null,
});

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Method not allowed' }); }
  res.setHeader('Cache-Control', 'no-store');

  let user;
  try { user = await verifyAdminToken(bearerToken(req)); } catch { return res.status(401).json({ error: 'Please sign in again.' }); }
  if (!process.env.GITHUB_DESIGN_TOKEN) return res.status(500).json({ error: 'Design changes aren’t set up yet (missing GITHUB_DESIGN_TOKEN in Vercel).' });

  const body = readJsonBody(req);
  const col = getDb().collection(COLLECTION);

  try {
    if (body.action === 'create' && body.kind === 'cleanup') {
      const c = body.cleanup || {};
      const content = c.content;
      const bases = Array.isArray(c.bases) ? [...new Set(c.bases)] : [];
      if (!Array.isArray(content?.sections) || !bases.length || bases.length > 40
        || !bases.every((b) => /^sections\.\d+$/.test(b) && content.sections[Number(b.split('.')[1])])
        || !Array.isArray(c.desktop) || !Array.isArray(c.phone)) {
        return res.status(400).json({ error: 'Invalid clean-up request.' });
      }
      const note = typeof c.note === 'string' ? c.note.trim().slice(0, 1000) : '';
      const payload = gzipSync(JSON.stringify({ content, bases, desktop: c.desktop, phone: c.phone, note })).toString('base64');
      if (payload.length > 60000) return res.status(400).json({ error: 'That’s too much to clean up in one go. Pick fewer sections.' });
      const labels = bases.map((b) => sectionLabel(content.sections[Number(b.split('.')[1])]));
      const all = bases.length === content.sections.filter((s) => s.visible !== false).length && bases.length > 2;
      const text = `${all ? 'The whole site' : labels.join(', ')}${note ? ` (${note})` : ''}`.slice(0, 1500);
      const request = `Clean up these sections: ${bases.map((b, i) => `${labels[i]} (id ${content.sections[Number(b.split('.')[1])].id})`).join('; ')}.${note ? `\n\nThe couple's note: ${note}` : ''}`;

      const id = newId();
      const doc = { id, text, by: user.email, branch: `design/${id}`, base: BASE, kind: 'cleanup', attempt: 1, state: 'working', history: [], createdAt: FieldValue.serverTimestamp() };
      await dispatch(doc, 1, request, false, payload);
      await col.doc(id).set(doc);
      return res.status(200).json({ ok: true, id });
    }

    if (body.action === 'chat') {
      const message = String(body.message || '').trim();
      if (message.length < 2 || message.length > 2000) return res.status(400).json({ error: 'Write a message of up to 2000 characters.' });
      if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'Claude isn’t set up yet (missing ANTHROPIC_API_KEY in Vercel).' });

      let ref;
      let d;
      if (body.id) {
        ref = col.doc(String(body.id));
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Request not found.' });
        d = snap.data();
        if (d.state !== 'planning') return res.status(400).json({ error: 'This one is already being built. Use “Ask for a tweak” instead.' });
      } else {
        const id = newId();
        d = { id, text: message, by: user.email, branch: `design/${id}`, base: BASE, kind: 'design', attempt: 0, state: 'planning', messages: [], brief: '', analystStatus: '', history: [], createdAt: FieldValue.serverTimestamp() };
        ref = col.doc(id);
        await ref.set(d);
      }
      const mine = { role: 'user', by: user.email, text: message, at: Date.now() };
      await ref.set({ messages: FieldValue.arrayUnion(mine), updatedAt: FieldValue.serverTimestamp() }, { merge: true });

      const [published, decisions] = await Promise.all([
        getDb().doc('settings/content').get().then((s) => s.data()?.content).catch(() => null),
        recentDecisions(col, d.id).catch(() => ''),
      ]);
      let turn;
      try {
        turn = await analystTurn({ messages: [...(d.messages || []), mine], siteSections: describeSections(published), recentDecisions: decisions });
      } catch (err) {
        console.error('analyst failed', err);
        return res.status(502).json({ error: 'Claude couldn’t answer just now. Please send that again.', id: d.id });
      }
      const theirs = { role: 'assistant', by: 'claude', text: turn.reply, at: Date.now() };
      await ref.set({
        messages: FieldValue.arrayUnion(theirs),
        analystStatus: turn.status,
        // Keep the last agreed brief while they keep chatting; replace it when there's a new one.
        ...(turn.status === 'ready' ? { brief: turn.brief } : turn.status === 'asking' ? {} : { brief: '' }),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return res.status(200).json({ ok: true, id: d.id });
    }

    if (body.action === 'build') {
      const ref = col.doc(String(body.id || ''));
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Request not found.' });
      const d = snap.data();
      if (d.state !== 'planning') return res.status(400).json({ error: 'This one is already being built.' });
      if (!d.brief || d.analystStatus !== 'ready') return res.status(400).json({ error: 'There’s no plan to build yet. Keep chatting until Claude writes one.' });
      const decisions = await recentDecisions(col, d.id).catch(() => '');
      await dispatch(d, 1, buildRequest(d, decisions), false);
      await ref.set({ state: 'working', attempt: 1, builtBy: user.email, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return res.status(200).json({ ok: true, id: d.id });
    }

    if (body.action === 'create') {
      const request = String(body.request || '').trim();
      if (request.length < 5 || request.length > 2000) return res.status(400).json({ error: 'Describe the change in 5–2000 characters.' });

      if (body.followUpOf) {
        const ref = col.doc(String(body.followUpOf));
        const snap = await ref.get();
        if (!snap.exists) return res.status(404).json({ error: 'Request not found.' });
        const d = snap.data();
        if (['published', 'discarded'].includes(d.state)) return res.status(400).json({ error: 'That change is already finished. Start a new request.' });
        const attempt = (d.attempt || 1) + 1;
        const original = d.brief ? `Brief agreed earlier:\n${d.brief}` : `Original request: ${d.text}`;
        const combined = `${original}\n\nFollow-up from ${adminName(user.email)} after seeing the preview (adjust the existing change): ${request}`;
        await dispatch({ ...d, by: user.email }, attempt, combined, true); // a clean-up reuses the request stored on its branch
        await ref.set({ attempt, state: 'working', reason: '', previewUrl: '', history: FieldValue.arrayUnion({ text: request, by: user.email, at: Date.now() }), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        return res.status(200).json({ ok: true, id: d.id });
      }

      const id = newId();
      const doc = { id, text: request, by: user.email, branch: `design/${id}`, base: BASE, kind: 'design', attempt: 1, state: 'working', history: [], createdAt: FieldValue.serverTimestamp() };
      await dispatch(doc, 1, request, false);
      await col.doc(id).set(doc);
      return res.status(200).json({ ok: true, id });
    }

    if (body.action === 'list') {
      const snap = await col.orderBy('createdAt', 'desc').limit(15).get();
      const items = await Promise.all(snap.docs.map(async (s) => {
        try { return await refresh(s.ref, s.data()); } catch (err) { return { ...s.data(), reason: s.data().reason || err.message }; }
      }));
      return res.status(200).json({ items: items.map(publicView) });
    }

    if (body.action === 'approve' || body.action === 'discard') {
      const ref = col.doc(String(body.id || ''));
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Request not found.' });
      const d = await refresh(ref, snap.data());

      if (body.action === 'approve') {
        if (d.state !== 'ready' || !d.prNumber) return res.status(409).json({ error: 'This change isn’t ready to publish yet.' });

        // A clean-up's content patch lives on its branch; take it out (so it never
        // reaches main) and keep it to apply to the content below.
        let patch = [];
        const file = await gh(`/repos/${REPO}/contents/${PENDING}?ref=${encodeURIComponent(d.branch)}`).catch(() => null);
        if (file?.sha) {
          const blob = await gh(`/repos/${REPO}/git/blobs/${file.sha}`);
          let pending = null;
          try { pending = JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')); } catch { /* treat as none */ }
          if (pending) {
            patch = cleanPatch(pending.patch || []);
            await gh(`/repos/${REPO}/contents/${PENDING}`, {
              method: 'PUT',
              body: { message: 'Clear clean-up preview data before merging', content: Buffer.from('null\n').toString('base64'), sha: file.sha, branch: d.branch },
            });
          }
        }

        const title = `${d.kind === 'cleanup' ? 'Clean up' : 'Design'}: ${d.text.slice(0, 70)} (#${d.prNumber})`;
        for (let tries = 0; ; tries++) {
          try {
            await gh(`/repos/${REPO}/pulls/${d.prNumber}/merge`, { method: 'PUT', body: { merge_method: 'squash', commit_title: title } });
            break;
          } catch (err) {
            // Right after the commit above GitHub may still be working out mergeability.
            if (err.status === 405 && tries < 5) { await sleep(2000); continue; }
            if (err.status === 405 || err.status === 409) return res.status(409).json({ error: 'The site changed since this was made, so it can’t be merged automatically. Use “Request changes” and ask Claude to redo it.' });
            throw err;
          }
        }
        await gh(`/repos/${REPO}/git/refs/heads/${d.branch}`, { method: 'DELETE' }).catch(() => {});

        // The new code goes live with the next deploy of main; give the live content the
        // matching patch now. (From a feature branch's preview, the code doesn't go live,
        // so only the editor's draft gets the patch.)
        let publishedChanged = false;
        if (patch.length && (d.base || 'main') === 'main') {
          const db = getDb();
          const pubRef = db.doc('settings/content');
          await db.runTransaction(async (t) => {
            const snap = await t.get(pubRef);
            const current = snap.exists ? snap.data().content : null;
            if (!current?.sections) return;
            const r = applyPatch(current, patch);
            if (r.applied) { t.update(pubRef, { content: JSON.parse(JSON.stringify(r.content)) }); publishedChanged = true; }
          });
        }
        await ref.set({ state: 'published', approvedBy: user.email, patchCount: patch.length, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        return res.status(200).json({ ok: true, patch, publishedChanged });
      }

      if (d.prNumber) await gh(`/repos/${REPO}/pulls/${d.prNumber}`, { method: 'PATCH', body: { state: 'closed' } }).catch(() => {});
      await gh(`/repos/${REPO}/git/refs/heads/${d.branch}`, { method: 'DELETE' }).catch(() => {});
      await ref.set({ state: 'discarded', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (err) {
    console.error('design failed', err);
    if (err.status === 401 || err.status === 403) return res.status(500).json({ error: 'The GitHub token in Vercel is missing a permission or has expired.' });
    if (err.status === 404) return res.status(500).json({ error: 'GitHub couldn’t find the repo or the Design change workflow. Is it merged into main?' });
    if (err.status === 422) return res.status(500).json({ error: `GitHub refused to start the change: ${err.message}` });
    return res.status(500).json({ error: `Something went wrong${err.status ? ' talking to GitHub' : ''}: ${String(err.message || err).slice(0, 200)}. Please try again.` });
  }
}
