/* Eligibility Review Workbench — client behaviour.
 * Interactions ported from design/eligibility-review-workbench.html (tabs, filters,
 * search, case selection, decision dialog, toast) and wired to the FastAPI backend.
 */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    queue: [],
    filter: 'all',
    search: '',
    selectedId: null,
    caseData: null,
    policies: null,
    loadingCase: 0,
  };

  // ------------------------------------------------------------------ API
  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      ...options,
    });
    let body = null;
    try { body = await res.json(); } catch (_) { /* non-JSON */ }
    if (!res.ok) {
      const detail = body && body.detail;
      const message = Array.isArray(detail) ? detail.map((d) => d.msg).join('; ') : (detail || `Request failed (${res.status})`);
      const err = new Error(message);
      err.status = res.status;
      err.code = body && body.code;
      throw err;
    }
    return body;
  }

  // ------------------------------------------------------------------ Formatting
  const fmtDateTime = (iso) => {
    if (!iso) return '';
    const d = new Date(String(iso).replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return esc(iso);
    return `${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })} · ${d.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
  };
  const fmtTime = (iso) => {
    const d = new Date(String(iso || '').replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  };

  // Errors reach the user as plain copy; the raw message stays in the console for support.
  function plainError(err, scope = 'record') {
    if (err && err.code === 'DATA_NOT_READY') return 'The eligibility data has not been produced yet. Ask the team that runs the determination job, then try again.';
    if (err && (err.status === 401 || err.status === 403)) return "You don't have access to this information. Ask your workbench administrator if you need it.";
    if (err && err.status === 404 && scope === 'queue') return 'The application queue could not be found. Try again, and tell the workbench team if this keeps happening.';
    if (err && err.status === 404) return 'This record could not be found, or you do not have access to it.';
    if (err && err.status) return 'The workbench could not get this from its data services. Try again in a moment.';
    return 'Check your connection, then try again.';
  }

  // One sentence that says what is wrong, built from the criteria data (not from model prose).
  function leadSentence(criteria) {
    const names = (rows) => rows.map((r) => r.criterion_name).join(', ');
    const failed = criteria.filter((r) => r.result === 'fail');
    const review = criteria.filter((r) => r.result !== 'pass' && r.result !== 'fail');
    const parts = [];
    if (failed.length) parts.push(`Not met: ${names(failed)}`);
    if (review.length) parts.push(`${failed.length ? 'needs judgement' : 'Needs judgement'}: ${names(review)}`);
    if (!parts.length) return 'Every evaluated criterion passed. The reasoning below explains the recommendation.';
    return `${parts.join('; ')}.`;
  }

  // Split model prose into list items, dropping markdown markers the UI does not render.
  // A list marker or a blank line starts a new item; other lines continue the current one.
  function reasoningItems(text) {
    const items = [];
    let continuing = false;
    String(text || '').replace(/\r/g, '').replace(/\*\*/g, '').split('\n').forEach((raw) => {
      const line = raw.trim();
      if (!line) { continuing = false; return; }
      const marker = /^(?:\d+[.)]|[-*•])\s+/.test(line) || /^#+\s/.test(line);
      const body = line.replace(/^#+\s*/, '').replace(/^(?:\d+[.)]|[-*•])\s+/, '');
      if (marker || !continuing || !items.length) {
        items.push(body);
      } else {
        items[items.length - 1] = `${items[items.length - 1]} ${body}`;
      }
      continuing = true;
    });
    return items;
  }
  const REASON_PREVIEW = 3;

  function setCount(text) {
    const el = $('#case-count');
    el.hidden = !text;
    el.textContent = text || '';
  }

  function pillFor(tokens, decision) {
    if (decision) return { cls: 'decided', text: 'Decided' };
    if (tokens.includes('urgent')) return { cls: 'urgent', text: 'Urgent' };
    if (tokens.includes('borderline')) return { cls: '', text: 'Borderline' };
    if (tokens.includes('ready')) return { cls: 'ready', text: 'Ready' };
    if (tokens.includes('declined')) return { cls: 'declined', text: 'Declined' };
    return { cls: '', text: 'Review' };
  }

  function detailPill(c) {
    const latest = c.decisions && c.decisions[0];
    if (latest) return { cls: 'decided', text: `Decided · ${latest.outcome}` };
    if (c.status_tokens.includes('urgent')) return { cls: 'urgent', text: 'Action due today' };
    if (c.status_tokens.includes('borderline')) return { cls: '', text: 'Review required' };
    if (c.status_tokens.includes('ready')) return { cls: 'ready', text: 'Ready for approval' };
    if (c.status_tokens.includes('declined')) return { cls: 'declined', text: 'Rules not met' };
    return { cls: '', text: 'Review' };
  }

  // ------------------------------------------------------------------ Toast & banners
  let toastTimer;
  function toast(message, isError = false) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }
  function banner(el, message, isError = false) {
    if (!message) { el.hidden = true; return; }
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.hidden = false;
  }

  // ------------------------------------------------------------------ Routing
  function route() {
    const [, view = 'queue', id] = (location.hash || '#/queue').split('/');
    const name = ['queue', 'policies', 'audit'].includes(view) ? view : 'queue';
    $$('.view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
    $$('.nav-link').forEach((a) => a.classList.toggle('active', a.dataset.view === name));
    $('#mobile-nav').value = name;
    if (name === 'policies') loadPolicies();
    if (name === 'audit') loadAudit();
    if (name === 'queue' && id && id !== state.selectedId) selectCase(decodeURIComponent(id), false);
  }
  window.addEventListener('hashchange', route);
  $('#mobile-nav').addEventListener('change', (e) => { location.hash = `#/${e.target.value}`; });

  // ------------------------------------------------------------------ Identity
  async function loadMe() {
    try {
      const me = await api('/api/me');
      const badge = $('#user-badge');
      badge.textContent = me.initials;
      badge.title = `${me.display_name} · ${me.email}`;
      badge.setAttribute('aria-label', `Signed in as ${me.display_name}`);
      if (me.environment && me.environment !== 'prod') {
        $('#environment').textContent = `Protected · Casework · ${me.environment}`;
      }
    } catch (err) {
      console.error('Identity load failed', err);
      $('#user-badge').title = 'Signed-in user could not be loaded';
    }
  }

  // ------------------------------------------------------------------ Queue
  // One error state for the queue: the same title and copy in the list and the detail pane.
  function showQueueError(err) {
    const title = err.code === 'DATA_NOT_READY' ? 'Queue not available yet' : 'Applications could not be loaded';
    const body = plainError(err, 'queue');
    console.error('Queue load failed', err);
    state.queue = [];
    setCount(null);
    $('#case-list').innerHTML = `<div class="state-block"><h3>${esc(title)}</h3><p>${esc(body)}</p><button class="btn" type="button" id="retry-queue">Retry</button></div>`;
    $('#retry-queue').addEventListener('click', loadQueue);
    $('#detail-body').hidden = true;
    const empty = $('#detail-empty');
    empty.hidden = false;
    empty.innerHTML = `<h3>${esc(title)}</h3><p>${esc(body)}</p>`;
  }

  const DETAIL_EMPTY_HTML = $('#detail-empty').innerHTML;

  async function loadQueue() {
    const list = $('#case-list');
    list.setAttribute('aria-busy', 'true');
    try {
      const data = await api('/api/queue');
      state.queue = data.items;
      if (!state.selectedId) $('#detail-empty').innerHTML = DETAIL_EMPTY_HTML; // clear a previous error state
      banner($('#queue-banner'), data.lakebase_error ? `Decision status is temporarily unavailable (${data.lakebase_error}). Case data is still shown.` : '');
      renderQueue();
      if (!state.selectedId && state.queue.length && !location.hash.split('/')[2]) {
        selectCase(state.queue[0].application_id);
      }
    } catch (err) {
      showQueueError(err);
    } finally {
      list.setAttribute('aria-busy', 'false');
    }
  }

  function renderQueue() {
    const list = $('#case-list');
    const q = state.search.trim().toLowerCase();
    const visible = state.queue.filter((c) => {
      const matchesFilter = state.filter === 'all' || c.status_tokens.includes(state.filter);
      const matchesSearch = !q || `${c.full_name} ${c.application_id}`.toLowerCase().includes(q);
      return matchesFilter && matchesSearch;
    });
    setCount(`${visible.length} ${visible.length === 1 ? 'case' : 'cases'}`);
    if (!visible.length) {
      list.innerHTML = `<div class="state-block"><h3>No matching cases</h3><p>${state.queue.length ? 'Try a different search or filter.' : 'The queue is empty.'}</p></div>`;
      return;
    }
    list.innerHTML = visible.map((c) => {
      const pill = pillFor(c.status_tokens, c.decision);
      return `<button class="case-card${c.application_id === state.selectedId ? ' active' : ''}" type="button" data-id="${esc(c.application_id)}" aria-pressed="${c.application_id === state.selectedId}">
        <span class="case-topline"><span class="case-name">${esc(c.full_name)}</span><span class="pill ${pill.cls}">${esc(pill.text)}</span></span>
        <span class="case-summary">${esc(c.summary)}${c.decision ? ` · ${esc(c.decision.outcome)}` : ''}</span>
      </button>`;
    }).join('');
  }

  $('#case-list').addEventListener('click', (e) => {
    const card = e.target.closest('.case-card[data-id]');
    if (card) selectCase(card.dataset.id);
  });
  $('#case-search').addEventListener('input', (e) => { state.search = e.target.value; renderQueue(); });
  $$('.filter').forEach((f) => f.addEventListener('click', () => {
    state.filter = f.dataset.filter;
    $$('.filter').forEach((x) => {
      const on = x === f;
      x.classList.toggle('active', on);
      x.setAttribute('aria-pressed', String(on));
    });
    renderQueue();
  }));
  $('#export-queue').addEventListener('click', () => { window.location.href = '/api/queue/export'; });

  // ------------------------------------------------------------------ Case detail
  function showPanel(name) {
    $$('.tab').forEach((tab) => {
      const active = tab.dataset.panel === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${name}`));
  }
  $$('.tab').forEach((tab) => tab.addEventListener('click', () => showPanel(tab.dataset.panel)));

  function detailLoading() {
    $('#detail-empty').hidden = true;
    $('#detail-body').hidden = false;
    $('#d-name').innerHTML = '<span class="skeleton w-40" style="height:22px"></span>';
    $('#d-app-id').textContent = 'Loading application';
    $('#d-program').textContent = '';
    $('#d-status').hidden = true;
    ['#d-household', '#d-income', '#d-residence'].forEach((s) => { $(s).innerHTML = '<span class="skeleton w-60"></span>'; });
    $('#d-criteria').innerHTML = '<span class="skeleton w-80"></span><span class="skeleton w-60"></span><span class="skeleton w-80"></span>';
    $('#d-verdict').innerHTML = '<span class="skeleton w-60" style="height:24px"></span>';
    $('#d-reco-lead').textContent = '';
    $('#d-reco-points').innerHTML = '';
    $('#d-reco-toggle').hidden = true;
    $('#open-decision').disabled = true;
  }

  async function selectCase(id, pushHash = true) {
    state.selectedId = id;
    renderQueue();
    if (pushHash) history.replaceState(null, '', `#/queue/${encodeURIComponent(id)}`);
    const ticket = ++state.loadingCase;
    detailLoading();
    try {
      const c = await api(`/api/cases/${encodeURIComponent(id)}`);
      if (ticket !== state.loadingCase) return; // a newer selection superseded this one
      state.caseData = c;
      renderCase(c);
    } catch (err) {
      if (ticket !== state.loadingCase) return;
      $('#detail-body').hidden = true;
      const empty = $('#detail-empty');
      empty.hidden = false;
      console.error('Case load failed', err);
      empty.innerHTML = `<h3>This application could not be opened</h3><p>${esc(plainError(err))}</p><button class="btn" type="button" id="retry-case">Retry</button>`;
      $('#retry-case').addEventListener('click', () => selectCase(id));
    }
  }

  function renderCase(c) {
    $('#detail-empty').hidden = true;
    $('#detail-body').hidden = false;
    $('#d-app-id').textContent = `Application ${c.application_id}`;
    $('#d-name').textContent = c.full_name;
    $('#d-program').textContent = `${c.program_name} · Lodged ${c.lodged_date}`;
    const pill = detailPill(c);
    const statusEl = $('#d-status');
    statusEl.hidden = false;
    statusEl.className = `pill ${pill.cls}`;
    statusEl.textContent = pill.text;
    banner($('#detail-banner'), c.lakebase_error ? `Human decision history is temporarily unavailable (${c.lakebase_error}).` : '', true);

    // Review · summary
    $('#d-refreshed').textContent = c.refreshed_at ? `Applicant 360 refreshed ${fmtTime(c.refreshed_at)}` : '';
    $('#d-household').textContent = c.summary.household;
    $('#d-income').textContent = c.summary.income;
    $('#d-residence').textContent = c.summary.residence;

    // Review · criteria
    $('#d-ruleset').textContent = c.ruleset ? `Ruleset ${c.ruleset}` : '';
    $('#d-criteria').innerHTML = c.criteria.length ? c.criteria.map((r) => {
      const pass = r.result === 'pass';
      const fail = r.result === 'fail';
      const stateCls = pass ? 'pass' : fail ? 'fail' : 'review';
      const stateLabel = pass ? 'Passed' : fail ? 'Not met' : 'Review needed';
      return `<div class="criterion">
        <span class="state ${stateCls}" aria-label="${stateLabel}">${pass ? '✓' : fail ? '✕' : '!'}</span>
        <div><strong>${esc(r.criterion_name)}</strong>${r.note ? `<p class="muted" style="margin-top: var(--space-1);">${esc(r.note)}</p>` : ''}<span class="citation">${esc(r.citation)}</span></div>
        <span class="pill ${pass ? 'ready' : fail ? 'urgent' : ''}">${pass ? 'Passed' : fail ? 'Not met' : 'Review'}</span>
      </div>`;
    }).join('') : '<div class="state-block"><p>No rules evaluated for this application.</p></div>';

    // Review · recommendation
    // The lead sentence comes from the criteria; the model's reasoning is a list beneath it.
    // The model ID is recorded in the audit trail rather than shown on the card.
    const reco = c.recommendation;
    const items = reco ? reasoningItems(reco.text) : [];
    if (reco) {
      $('#d-verdict').textContent = reco.verdict || 'Recommendation';
      $('#d-reco-lead').textContent = leadSentence(c.criteria);
      $('#d-reco-meta').textContent = `Generated ${fmtDateTime(reco.generated_at)}`;
      $('#d-reco-provenance').textContent = `Recommendation generated ${fmtDateTime(reco.generated_at)} by ${reco.model_endpoint || 'a model with no recorded endpoint'}.`;
    } else {
      const passed = c.rules_outcome === 'eligible';
      $('#d-verdict').textContent = passed ? 'Rules passed' : c.rules_outcome === 'ineligible' ? 'Rules not met' : 'No recommendation';
      $('#d-reco-lead').textContent = passed
        ? 'All criteria passed deterministically. No agent triage was required.'
        : c.rules_outcome === 'ineligible'
          ? `${c.counts.failed} hard criteria were not met under the current ruleset. Confirm the evidence before recording a decision.`
          : 'No system recommendation is available for this application.';
      $('#d-reco-meta').textContent = c.ruleset ? `Deterministic rules · ${c.ruleset}` : '';
      $('#d-reco-provenance').textContent = 'No agent recommendation was generated for this application.';
    }
    $('#d-reco-points').innerHTML = items.map((t, i) => `<li${i >= REASON_PREVIEW ? ' hidden' : ''}>${esc(t)}</li>`).join('');
    const toggle = $('#d-reco-toggle');
    toggle.hidden = items.length <= REASON_PREVIEW;
    toggle.textContent = 'Show full reasoning';
    toggle.setAttribute('aria-expanded', 'false');
    $('#open-decision').disabled = false;

    // Latest human decision
    const latest = c.decisions && c.decisions[0];
    $('#d-decision-card').hidden = !latest;
    if (latest) {
      $('#d-decision-outcome').textContent = latest.outcome;
      $('#d-decision-rationale').textContent = latest.rationale;
      $('#d-decision-meta').textContent = `${latest.caseworker_name || latest.caseworker_email} · ${fmtDateTime(latest.decided_at)} · ${latest.decision_id}`;
      const override = $('#d-decision-override');
      override.hidden = !latest.checklist_override_reason;
      override.textContent = latest.checklist_override_reason ? `Recorded without completing the checklist. Reason: ${latest.checklist_override_reason}` : '';
      $('#open-decision').textContent = 'Record new decision';
    } else {
      $('#open-decision').textContent = 'Record decision';
    }

    // Checklist
    $$('[data-check]').forEach((box) => { box.checked = !!(c.checklist && c.checklist[box.dataset.check]); box.disabled = !!c.lakebase_error; });

    // Applicant 360
    $('#d-360').innerHTML = c.applicant_360.length
      ? c.applicant_360.map((r) => `<tr><td>${esc(r.domain)}</td><td>${esc(r.record)}</td><td>${esc(r.source)}</td><td class="meta">${esc(r.freshness)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="muted">No applicant 360 record available.</td></tr>';

    // Evidence & citations
    const statusPill = (s) => s === 'verified' ? '<span class="pill ready">Verified</span>'
      : s === 'needs_context' ? '<span class="pill">Needs context</span>'
        : '<span class="pill urgent">Unverified</span>';
    const citedBy = (section) => c.criteria.filter((r) => r.policy_section === section).map((r) => `${r.rule_id} · ${r.criterion_name}`);
    const docs = c.evidence.map((d) => `<article class="card"><div class="section-head"><h3>${esc(d.document_name)}</h3>${statusPill(d.verification_status)}</div><p class="muted" style="margin-top:var(--space-2);">Submitted ${esc(d.submitted_date)} · ${esc(d.category)} · ${esc(d.summary)}</p><span class="citation">${esc(d.document_id)}</span></article>`);
    const pols = c.policies.map((p) => {
      const refs = citedBy(p.section);
      return `<article class="card"><div class="section-head"><h3>Policy ${esc(p.section)} · ${esc(p.title)}</h3><span class="meta">Policy version ${esc(p.version)}</span></div><p style="margin-top:var(--space-2);">${esc(p.text)}</p><span class="citation">${refs.length ? `Cited by ${esc(refs.join('; '))}` : `Effective ${esc(p.effective_date)}`}</span></article>`;
    });
    $('#d-evidence').innerHTML = [...docs, ...pols].join('') || '<div class="state-block"><p>No evidence or policy citations recorded.</p></div>';

    // Audit timeline
    $('#d-timeline').innerHTML = c.timeline.length ? c.timeline.map((e) => `<div class="event ${e.origin === 'human' ? 'human' : ''}">
      <strong>${esc(e.title)}</strong><span class="pill plain origin">${e.origin === 'human' ? 'Human' : 'System'}</span>
      <p class="muted">${esc(e.description)}${e.detail ? ` · ${esc(e.detail)}` : ''}</p>
      <span class="meta">${fmtDateTime(e.timestamp)} · ${esc(e.actor)}</span>
    </div>`).join('') : '<p class="muted">No audit events recorded.</p>';
  }

  $('#d-reco-toggle').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const expanded = btn.getAttribute('aria-expanded') === 'true';
    $$('#d-reco-points li').forEach((li, i) => { if (i >= REASON_PREVIEW) li.hidden = expanded; });
    btn.setAttribute('aria-expanded', String(!expanded));
    btn.textContent = expanded ? 'Show full reasoning' : 'Show less';
  });

  async function saveChecklist(updates) {
    if (!state.selectedId) return;
    try {
      const result = await api(`/api/cases/${encodeURIComponent(state.selectedId)}/checklist`, { method: 'PUT', body: JSON.stringify(updates) });
      if (state.caseData) state.caseData.checklist = result;
    } catch (err) {
      console.error('Checklist save failed', err);
      toast(`Checklist not saved. ${plainError(err)}`, true);
      $$('[data-check]').forEach((box) => { box.checked = !!(state.caseData && state.caseData.checklist[box.dataset.check]); });
    }
  }
  $$('[data-check]').forEach((box) => box.addEventListener('change', () => saveChecklist({ [box.dataset.check]: box.checked })));

  $('#open-citations').addEventListener('click', () => {
    showPanel('evidence');
    const box = $('[data-check="citations_opened"]');
    if (!box.checked && !box.disabled) { box.checked = true; saveChecklist({ citations_opened: true }); }
  });
  $('#download-record').addEventListener('click', () => {
    if (state.selectedId) window.location.href = `/api/cases/${encodeURIComponent(state.selectedId)}/record`;
  });

  // ------------------------------------------------------------------ Decision dialog
  const dialog = $('#decision-dialog');
  const labels = { rules_reviewed: 'Rules result reviewed', citations_opened: 'Policy citations opened', conflicts_resolved: 'Conflicting evidence resolved' };
  // Each field owns one error slot; the form-level slot is for save failures only.
  const fieldErrors = {
    outcome: ['#outcome', '#outcome-error'],
    reason: ['#reason', '#reason-error'],
    override: ['#override-check', '#override-error'],
    overrideReason: ['#override-reason', '#override-reason-error'],
  };
  const pendingChecklist = () => {
    const c = state.caseData;
    return Object.keys(labels).filter((k) => !(c && c.checklist && c.checklist[k]));
  };

  function syncOverride() {
    const pending = pendingChecklist();
    const show = pending.length > 0;
    $('#override-field').hidden = !show;
    const ticked = $('#override-check').checked;
    $('#override-reason-group').hidden = !(show && ticked);
    if (!show || !ticked) {
      $('#override-check').checked = false;
      $('#override-reason').value = '';
    }
    $('#checklist-warning').hidden = !show;
    $('#checklist-warning').innerHTML = show
      ? `<strong>Checklist incomplete.</strong> Not yet confirmed: ${esc(pending.map((k) => labels[k]).join(', '))}. Save is blocked until the checklist is complete, or until you record an override with a reason.`
      : '';
  }

  function showFieldErrors(errors) {
    Object.entries(fieldErrors).forEach(([key, [input, slot]]) => {
      const msg = errors[key] || '';
      $(slot).textContent = msg;
      $(input).setAttribute('aria-invalid', String(!!msg));
    });
  }

  function validateDecision() {
    const errors = {};
    if (!$('#outcome').value) errors.outcome = 'Select an outcome.';
    if ($('#reason').value.trim().length < 20) errors.reason = 'Explain how the evidence and policy support your decision (at least 20 characters).';
    if (pendingChecklist().length) {
      if (!$('#override-check').checked) {
        errors.override = 'Complete the checklist first, or tick this box and give a reason.';
      } else if ($('#override-reason').value.trim().length < 20) {
        errors.overrideReason = 'Give a reason for recording without the checklist (at least 20 characters).';
      }
    }
    return errors;
  }

  $('#open-decision').addEventListener('click', () => {
    const c = state.caseData;
    if (!c) return;
    $('#decision-title').textContent = `Record eligibility decision · ${c.application_id}`;
    $('#form-error').textContent = '';
    showFieldErrors({});
    syncOverride();
    dialog.showModal();
    $('#outcome').focus();
  });
  $('#cancel-decision').addEventListener('click', () => dialog.close());

  // Clear a field's error as soon as the person changes that field.
  Object.values(fieldErrors).forEach(([input, slot]) => {
    $(input).addEventListener('input', () => { $(slot).textContent = ''; $(input).setAttribute('aria-invalid', 'false'); });
    $(input).addEventListener('change', () => { $(slot).textContent = ''; $(input).setAttribute('aria-invalid', 'false'); });
  });
  $('#override-check').addEventListener('change', () => {
    $('#override-reason-group').hidden = !$('#override-check').checked;
  });

  $('#decision-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const errors = validateDecision();
    showFieldErrors(errors);
    $('#form-error').textContent = '';
    const firstInvalid = Object.keys(fieldErrors).find((k) => errors[k]);
    if (firstInvalid) { $(fieldErrors[firstInvalid][0]).focus(); return; }

    const outcome = $('#outcome').value;
    const rationale = $('#reason').value.trim();
    const body = { outcome, rationale };
    if (pendingChecklist().length) body.checklist_override_reason = $('#override-reason').value.trim();
    const errorEl = $('#form-error');
    const btn = $('#save-decision');
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = 'Saving…';
    try {
      await api(`/api/cases/${encodeURIComponent(state.selectedId)}/decision`, { method: 'POST', body: JSON.stringify(body) });
      dialog.close();
      $('#decision-form').reset();
      toast('Decision saved to the audit trail.');
      await Promise.all([selectCase(state.selectedId), loadQueue()]);
    } catch (err) {
      console.error('Decision save failed', err);
      errorEl.textContent = err.status === 422 ? err.message : 'Decision was not saved. Your entries are still here, so you can try again.';
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = 'Save decision';
    }
  });

  // ------------------------------------------------------------------ Policy library
  async function loadPolicies() {
    const list = $('#policy-list');
    if (!state.policies) {
      list.innerHTML = '<span class="skeleton w-80"></span><span class="skeleton w-60"></span><span class="skeleton w-80"></span>';
      try {
        state.policies = await api('/api/policies');
      } catch (err) {
        console.error('Policies load failed', err);
        list.innerHTML = `<div class="state-block"><h3>Policies could not be loaded</h3><p>${esc(plainError(err))}</p></div>`;
        return;
      }
    }
    renderPolicies();
  }
  function renderPolicies() {
    const q = $('#policy-search').value.trim().toLowerCase();
    const items = (state.policies || []).filter((p) => !q || `${p.program_name} ${p.section} ${p.title} ${p.text}`.toLowerCase().includes(q));
    $('#policy-count').textContent = `${items.length} ${items.length === 1 ? 'section' : 'sections'}`;
    $('#policy-list').innerHTML = items.length ? items.map((p) => `<article class="card"><div class="section-head"><h3>${esc(p.program_name)} · ${esc(p.section)} · ${esc(p.title)}</h3><span class="meta">Version ${esc(p.version)}</span></div><p class="policy-text">${esc(p.text)}</p><span class="citation">${esc(p.policy_id)} · Effective ${esc(p.effective_date)}</span></article>`).join('')
      : '<div class="state-block"><h3>No matching policy sections</h3></div>';
  }
  $('#policy-search').addEventListener('input', renderPolicies);

  // ------------------------------------------------------------------ Audit view
  async function loadAudit() {
    const rows = $('#audit-rows');
    rows.innerHTML = '<tr><td colspan="7"><span class="skeleton w-80"></span><span class="skeleton w-60"></span></td></tr>';
    try {
      const data = await api('/api/decisions');
      banner($('#audit-banner'), data.lakebase_error ? `Decision history unavailable: ${data.lakebase_error}` : '', true);
      rows.innerHTML = data.items.length ? data.items.map((d) => `<tr>
        <td class="meta">${fmtDateTime(d.decided_at)}</td>
        <td><a href="#/queue/${encodeURIComponent(d.application_id)}">${esc(d.application_id)}</a><br /><span class="muted">${esc(d.applicant_name)} · ${esc(d.program_name)}</span></td>
        <td><strong>${esc(d.outcome)}</strong></td>
        <td>${esc(d.agent_verdict || '—')}</td>
        <td>${esc(d.rules_outcome || '—')}${d.ruleset_version ? `<br /><span class="meta">${esc(d.ruleset_version)}</span>` : ''}</td>
        <td>${d.agrees_with_system === null ? '<span class="meta">n/a</span>' : d.agrees_with_system ? '<span class="pill ready">Aligned</span>' : '<span class="pill">Differs</span>'}</td>
        <td>${esc(d.caseworker_name || d.caseworker_email)}</td>
      </tr>`).join('') : '<tr><td colspan="7" class="muted">No human decisions recorded yet.</td></tr>';
    } catch (err) {
      console.error('Decisions load failed', err);
      rows.innerHTML = `<tr><td colspan="7"><div class="state-block"><h3>Decisions could not be loaded</h3><p>${esc(plainError(err))}</p></div></td></tr>`;
    }
  }

  // ------------------------------------------------------------------ Boot
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA' && !dialog.open) {
      e.preventDefault();
      $('#case-search').focus();
    }
  });

  loadMe();
  loadQueue().then(route);
})();
