import { createBrowserRouter, NavLink, Outlet, RouterProvider, useLocation, useNavigate } from 'react-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  Alert, AlertDescription, Badge, BarChart, Button, Card, CardContent, CardHeader, CardTitle,
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  GenieChat, Input, Label, Sheet, SheetContent, SheetHeader, SheetTitle, Skeleton, Table, TableBody, TableCell,
  TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger, Textarea,
  useAnalyticsQuery,
} from '@databricks/appkit-ui/react';
import { Bot, LockKeyhole, Menu, Search, ShieldCheck, X } from 'lucide-react';
import type { QueryRegistry } from '@databricks/appkit-ui/react';

type WhoAmI = { email: string | null; authenticated: boolean };
type CaseSelection = { caseId: string; constituentId: string; purpose: string; name: string };
type ActionKind = 'Add case note' | 'Assign case owner' | 'Update case status' | 'Correct contact details' | 'Record consent change';
type QueryKey = keyof QueryRegistry;
type QueryResult<K extends QueryKey> = QueryRegistry[K]['result'];
type AnalyticsResult<K extends QueryKey> = { data: QueryResult<K> | null; loading: boolean; error: string | null };
type CaseRow = QueryResult<'priority_queue'>[number];
type Copy = { title: string; body: string };
type Failure = { title: string; body: string; detail: string };
type CaseContext = { selected: CaseSelection | null; purpose: string; restricted: string[]; signalsHidden: boolean };

const SELECTED_CASE_KEY = 'c360:selected-case';
const QUEUE_PAGE_SIZE = 25;
const RetryContext = createContext<() => void>(() => undefined);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: 'Request failed' })) as { error?: string };
    throw new Error(body.error ?? 'Request failed');
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

function failure(title: string, body: string, error: unknown): Failure {
  return { title, body, detail: error instanceof Error ? error.message : 'Unknown error' };
}

function humanize(value: string) {
  const text = value.replace(/_/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
const purposeLabel = (code?: string | null) => code ? humanize(code) : 'No purpose set';
const columnLabels: Record<string, string> = {
  display_name: 'Name', constituent_id: 'Constituent ID', suburb: 'Suburb', open_cases: 'Open cases', priority_band: 'Priority',
  source_record_count: 'Source records', event_ts: 'Time', officer_name: 'Officer', event_type: 'Event', decision: 'Decision',
  detail: 'Detail', domain_name: 'Data domain', access_rule: 'Access rule', visible: 'Visible', reason: 'Reason',
  session_expires_at: 'Session ends', data_domain: 'Data domain', is_active: 'Active', expires_at: 'Expires', source_system: 'Source system',
};
const dueDate = (value?: string | null) => {
  const time = Date.parse(value ?? '');
  return Number.isNaN(time) ? '—' : new Date(time).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
};
function readSelection(): CaseSelection | null {
  try {
    const saved = sessionStorage.getItem(SELECTED_CASE_KEY);
    return saved ? JSON.parse(saved) as CaseSelection : null;
  } catch { return null; }
}

function StateNotice({ tone, title, body, onRetry, detail }: { tone: 'empty' | 'blocked' | 'error'; title: string; body: string; onRetry?: () => void; detail?: string | null }) {
  return <div className={`state-notice ${tone}`} role={tone === 'error' ? 'alert' : undefined}>
    {tone === 'blocked' && <LockKeyhole size={18} aria-hidden="true"/>}
    <strong>{title}</strong><p>{body}</p>
    {onRetry && <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>}
    {detail && <details><summary>Technical details</summary><code>{detail}</code></details>}
  </div>;
}

// Order matters: gate (no session) > loading > blocked (restricted, when no rows) > error > empty.
function QueryState({ loading, error, empty, label, emptyCopy, gate, blocked, children }: { loading: boolean; error: string | null; empty: boolean; label: string; emptyCopy?: Copy; gate?: Copy | null; blocked?: Copy | null; children: React.ReactNode }) {
  const retry = useContext(RetryContext);
  if (gate) return <StateNotice tone="empty" {...gate}/>;
  if (loading) return <div className="state"><Skeleton className="h-5 w-2/3"/><Skeleton className="h-16 w-full"/><Skeleton className="h-16 w-full"/></div>;
  if (blocked && (error || empty)) return <StateNotice tone="blocked" {...blocked}/>;
  if (error) return <StateNotice tone="error" title={`Couldn't load ${label}`} body="Try again. If it keeps happening, contact the service desk." onRetry={retry} detail={error}/>;
  if (empty) return <StateNotice tone="empty" title={emptyCopy?.title ?? 'Nothing to show yet'} body={emptyCopy?.body ?? ''}/>;
  return children;
}

// Re-mounts a page (and so re-runs its queries) when the user presses Retry, without a full reload.
function retryable(Page: () => React.ReactElement) {
  return function RetryablePage() {
    const [attempt, setAttempt] = useState(0);
    const retry = useCallback(() => setAttempt(value => value + 1), []);
    return <RetryContext.Provider value={retry}><Page key={attempt}/></RetryContext.Provider>;
  };
}

const workspaceNav = [['/', 'Overview'], ['/constituents', 'Constituents'], ['/interactions', 'Interactions'], ['/insights', 'Service insights']] as const;
const governanceNav = [['/consent', 'Consent & access'], ['/lineage', 'Data lineage']] as const;

function Layout() {
  const [mobile, setMobile] = useState(false);
  const [policy, setPolicy] = useState(false);
  const [identity, setIdentity] = useState<WhoAmI>({ email: null, authenticated: false });
  useEffect(() => { void api<WhoAmI>('/api/whoami').then(setIdentity).catch(() => undefined); }, []);
  const links = <>{[['Workspace', workspaceNav], ['Governance', governanceNav]].map(([group, items]) => <nav className="nav" key={group as string}><span className="nav-label">{group as string}</span>{(items as typeof workspaceNav).map(([to,label]) => <NavLink key={to} to={to} end={to === '/'} onClick={() => setMobile(false)}>{label}</NavLink>)}</nav>)}</>;
  return <div className="app-shell">
    <aside className="sidebar"><div className="brand"><span className="mark">NBA</span><span>Nation Building Authority<small>Constituent intelligence</small></span></div>{links}<div className="security"><LockKeyhole size={16}/><span><strong>Protected · OFFICIAL</strong><small>Unity Catalog policies apply to every field shown.</small></span></div></aside>
    <main><header className="topbar"><Button aria-label="Open navigation" className="mobile-menu" variant="ghost" size="icon" onClick={() => setMobile(true)}><Menu/></Button><span className="crumb">Citizen services / <strong>Constituent 360</strong></span><div className="user"><Button variant="outline" onClick={() => setPolicy(true)}>View access policy</Button><span className="avatar">{identity.email?.slice(0,2).toUpperCase() ?? 'JC'}</span><span><strong>{identity.email?.split('@')[0].replace('.', ' ') ?? 'Signed-in officer'}</strong><small>{identity.authenticated ? 'OBO identity verified' : 'Identity pending'}</small></span></div></header><Outlet/></main>
    <Sheet open={mobile} onOpenChange={setMobile}><SheetContent side="left"><SheetHeader><SheetTitle>Constituent 360</SheetTitle></SheetHeader>{links}</SheetContent></Sheet>
    <Dialog open={policy} onOpenChange={setPolicy}><DialogContent><DialogHeader><DialogTitle>Purpose-based access policy</DialogTitle><DialogDescription>Every protected query runs on behalf of your signed-in Databricks identity. Row filters, masks, consent and purpose-of-use policies are evaluated in Unity Catalog.</DialogDescription></DialogHeader><Alert><ShieldCheck/><AlertDescription>Access is minimum-necessary, audited, and expires with the active purpose session.</AlertDescription></Alert></DialogContent></Dialog>
  </div>;
}

function PageHeading({ eyebrow, title, children, action }: { eyebrow: string; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return <section className="page-heading"><div><p>{eyebrow}</p><h1>{title}</h1><span>{children}</span></div>{action}</section>;
}

const openCopy = (what: string): Copy => ({ title: `Open a case to see ${what}`, body: 'Choose a case in the priority queue and confirm your purpose of use. Records load under that purpose.' });
const gateOf = (ctx: CaseContext, what: string) => ctx.selected ? null : openCopy(what);
const deniedCopy = (what: string, names: string[], purpose: string): Copy => ({ title: `You don't have access to ${what} under ${purpose}`, body: `Restricted for this purpose: ${names.join(', ')}. Ask your case owner or data steward to request access, then reopen the case.` });

function OverviewPage() {
  const location = useLocation();
  const queue = useAnalyticsQuery('priority_queue', {});
  const kpis = useAnalyticsQuery('service_kpis', {});
  const [selected, setSelected] = useState<CaseSelection | null>(readSelection);
  // A case the officer picked: by case ID from the queue, or by constituent ID when handed over from the Constituents directory.
  const [pick, setPick] = useState<{ caseId: string | null; constituentId: string | null } | null>(() => {
    const target = (location.state as { openConstituentId?: string } | null)?.openConstituentId;
    return target ? { caseId: null, constituentId: target } : null;
  });
  const [epoch, setEpoch] = useState(0);
  const [search, setSearch] = useState('');
  const [band, setBand] = useState('all');
  const [sort, setSort] = useState<'priority' | 'due'>('priority');
  const [limit, setLimit] = useState(QUEUE_PAGE_SIZE);
  const [assistant, setAssistant] = useState(false);
  const [action, setAction] = useState<ActionKind | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<Failure | null>(null);

  const bands = useMemo(() => [...new Set((queue.data ?? []).map(row => row.priority_band ?? 'Unbanded'))], [queue.data]);
  const visibleRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rows = (queue.data ?? []).filter(row => (band === 'all' || (row.priority_band ?? 'Unbanded') === band) && (!term || `${row.display_name} ${row.case_id} ${row.constituent_id} ${row.service_type}`.toLowerCase().includes(term)));
    const dueTime = (row: CaseRow) => { const time = Date.parse(row.due_at ?? ''); return Number.isNaN(time) ? Number.MAX_SAFE_INTEGER : time; };
    return [...rows].sort(sort === 'due'
      ? (a, b) => dueTime(a) - dueTime(b)
      : (a, b) => Number(b.priority_score ?? 0) - Number(a.priority_score ?? 0));
  }, [queue.data, search, band, sort]);
  const selectedRow = (queue.data ?? []).find(row => row.case_id === selected?.caseId);
  const pending = pick && queue.data ? queue.data.find(row => pick.caseId ? row.case_id === pick.caseId : row.constituent_id === pick.constituentId) ?? null : null;
  // Directory hand-over for a constituent with no case in the queue.
  const handoffMissing = Boolean(pick?.constituentId && queue.data && !pending);

  const startSession = async (row: CaseRow, justification: string) => {
    await api('/api/access-sessions', { method: 'POST', body: JSON.stringify({ purpose: row.case_purpose, caseId: row.case_id, constituentId: row.constituent_id, justification }) });
    const next = { caseId: row.case_id ?? '', constituentId: row.constituent_id ?? '', purpose: row.case_purpose ?? '', name: row.display_name ?? 'Constituent' } satisfies CaseSelection;
    sessionStorage.setItem(SELECTED_CASE_KEY, JSON.stringify(next));
    setSelected(next);
    setPick(null);
    setSessionError(null);
    setEpoch(value => value + 1);
    setNotice(`Access session started for ${purposeLabel(next.purpose)} · audit event recorded`);
  };

  const endSession = async () => {
    try {
      setSessionError(null);
      await api('/api/access-sessions/current', { method: 'DELETE' });
      sessionStorage.removeItem(SELECTED_CASE_KEY);
      setSelected(null);
      setEpoch(value => value + 1);
      setNotice('Access session ended · audit event recorded');
    } catch (error) {
      setSessionError(failure("Couldn't end the access session", 'It is still open. Try again.', error));
    }
  };

  const metric = kpis.data?.[0];
  const pct = (value: number | null | undefined) => value == null ? '—' : `${(value * 100).toFixed(1)}%`;
  const repeatRate = metric?.repeat_contact_7d_rate;
  const repeatTarget = metric?.repeat_contact_target;
  const repeatStatus: { text: string; tone: 'good' | 'bad' } | null = repeatRate != null && repeatTarget != null
    ? (repeatRate <= repeatTarget ? { text: 'Within target', tone: 'good' } : { text: 'Above target', tone: 'bad' })
    : null;
  const tiles: Array<{ label: string; value: string | number; meta: string; status?: { text: string; tone: 'good' | 'bad' } | null }> = [
    { label: 'Open service journeys', value: metric?.open_journeys ?? '—', meta: `${metric?.opened_today ?? '—'} opened today` },
    { label: 'Repeat contact within 7 days', value: pct(repeatRate), meta: `Target ${pct(repeatTarget)}`, status: repeatStatus },
    { label: 'High-need cases awaiting action', value: metric?.high_need_awaiting ?? '—', meta: `${metric?.high_need_consent_restricted ?? '—'} consent-restricted` },
    { label: 'Resolved identity confidence', value: pct(metric?.identity_confidence), meta: `${metric?.multi_source_constituents ?? '—'} multi-source constituents` },
  ];
  const queueEmpty: Copy = (queue.data?.length ?? 0) > 0
    ? { title: 'No cases match these filters', body: 'Clear the search or choose all priority bands.' }
    : { title: 'No cases in your queue', body: 'Cases appear here when they are open and within a purpose you are authorised for.' };
  const pendingVisible = pending && pending.case_id !== selected?.caseId;

  return <div className="page"><PageHeading eyebrow="Operations overview" title="Constituent service overview" action={<span className="freshness">Live governed data · refreshed {metric?.snapshot_date ?? 'pending'}</span>}>Review active cases, cross-channel interactions, identity resolution and purpose-based access controls.</PageHeading>
    {sessionError && <StateNotice tone="error" title={sessionError.title} body={sessionError.body} detail={sessionError.detail}/>}
    {handoffMissing && <StateNotice tone="empty" title="No open case for this constituent" body="They don't have a case in your priority queue under a purpose you are authorised for."/>}
    <section className="kpis">
      {tiles.map(tile => <Card key={tile.label}><CardContent className="kpi"><span>{tile.label}</span><strong>{tile.value}</strong>{tile.status && <em className={`kpi-status ${tile.status.tone}`}>{tile.status.text}</em>}<small>{tile.meta} · refreshed {metric?.snapshot_date ?? 'pending'}</small></CardContent></Card>)}
    </section>
    <section className="workbench">
      <Card className="queue"><CardHeader><div className="queue-title"><span><CardTitle>Priority queue</CardTitle><small>Needs attention · governed</small></span><Badge variant="outline">{Math.min(limit, visibleRows.length)} of {visibleRows.length} cases</Badge></div>
        <div className="search"><Search size={16}/><Input aria-label="Search cases" placeholder="Search name, case or constituent ID" value={search} onChange={event => { setSearch(event.target.value); setLimit(QUEUE_PAGE_SIZE); }}/></div>
        <div className="queue-controls">
          <select aria-label="Filter by priority band" className="queue-select" value={band} onChange={event => { setBand(event.target.value); setLimit(QUEUE_PAGE_SIZE); }}>
            <option value="all">All bands</option>
            {bands.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
          <select aria-label="Sort cases" className="queue-select" value={sort} onChange={event => setSort(event.target.value as 'priority' | 'due')}>
            <option value="priority">By priority</option>
            <option value="due">By due date</option>
          </select>
        </div></CardHeader>
        <CardContent><QueryState loading={queue.loading} error={queue.error} empty={!visibleRows.length} label="the priority queue" emptyCopy={queueEmpty}>
          {visibleRows.slice(0, limit).map(row => <button className={`case-row ${selected?.caseId === row.case_id || pending?.case_id === row.case_id ? 'active' : ''}`} key={row.case_id ?? ''} onClick={() => { setPick({ caseId: row.case_id ?? null, constituentId: null }); setSessionError(null); }}>
            <span className="initial">{row.initials}</span>
            <span><strong>{row.display_name}</strong><small>{row.case_id} · {row.constituent_id} · due {dueDate(row.due_at)}</small><small>{row.service_type} · {row.recommended_action}</small></span>
            <Badge variant="outline">{row.priority_band}</Badge>
          </button>)}
          {visibleRows.length > limit && <Button variant="outline" size="sm" className="queue-more" onClick={() => setLimit(value => value + QUEUE_PAGE_SIZE)}>Show {Math.min(QUEUE_PAGE_SIZE, visibleRows.length - limit)} more</Button>}
        </QueryState></CardContent></Card>
      <CaseWorkspace key={epoch} selected={selected} pending={pendingVisible ? pending : null} selectedRow={selectedRow} onStartSession={startSession} onCancelPending={() => setPick(null)} onEndSession={endSession} onAction={setAction} onAssistant={() => setAssistant(true)}/>
    </section>
    <ActionDialog action={action} onClose={() => setAction(null)} onSuccess={setNotice}/>
    <Sheet open={assistant} onOpenChange={setAssistant}><SheetContent className="assistant-sheet"><SheetHeader><SheetTitle>Constituent 360 Case Assistant</SheetTitle></SheetHeader><div className="trust"><Badge>Signed in</Badge><span>Runs OBO as the current user · AI-generated — verify against source records.</span></div><div className="chat"><GenieChat alias="constituent360" placeholder="Ask for a case briefing or unresolved actions…"/></div></SheetContent></Sheet>
    {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice(null)}><X size={15}/></button></div>}
  </div>;
}

// Remounted (via key) whenever the access session changes so its queries re-run under the new purpose.
function CaseWorkspace({ selected, pending, selectedRow, onStartSession, onCancelPending, onEndSession, onAction, onAssistant }: {
  selected: CaseSelection | null;
  pending: CaseRow | null;
  selectedRow?: CaseRow;
  onStartSession: (row: CaseRow, justification: string) => Promise<void>;
  onCancelPending: () => void;
  onEndSession: () => Promise<void>;
  onAction: (action: ActionKind) => void;
  onAssistant: () => void;
}) {
  const profile = useAnalyticsQuery('constituent_profile', {});
  const journey = useAnalyticsQuery('journey', {});
  const signals = useAnalyticsQuery('need_signals', {});
  const graph = useAnalyticsQuery('identity_graph', {});
  const audit = useAnalyticsQuery('access_audit', {});
  const scope = useAnalyticsQuery('access_scope', {});
  const [ending, setEnding] = useState(false);
  const purpose = purposeLabel(selected?.purpose);
  const scopeRows = scope.data ?? [];
  const ctx: CaseContext = {
    selected,
    purpose,
    restricted: selected ? scopeRows.filter(row => !row.visible).map(row => row.domain_name ?? humanize(row.data_domain)) : [],
    signalsHidden: Boolean(selected) && scopeRows.length > 0 && scopeRows.every(row => !row.signals_visible),
  };
  const journeyBlocked = ctx.restricted.length ? deniedCopy('interactions', ctx.restricted, purpose) : null;
  const signalsBlocked = ctx.signalsHidden ? deniedCopy('needs and signals', ['needs and signals'], purpose) : null;

  const end = async () => {
    setEnding(true);
    try { await onEndSession(); } finally { setEnding(false); }
  };

  let middle: React.ReactNode;
  if (pending) {
    middle = <OpenCasePanel key={pending.case_id} row={pending} replacing={selected} onStart={onStartSession} onCancel={onCancelPending}/>;
  } else if (!selected) {
    middle = <StateNotice tone="empty" title="Select a case" body="Choose a case from the priority queue. You'll confirm your purpose of use before its records load."/>;
  } else {
    middle = <QueryState loading={profile.loading} error={selectedRow ? null : profile.error} empty={false} label="this case">
      {profile.data?.[0] ? <Profile profile={profile.data[0]} journey={journey} signals={signals} graph={graph} audit={audit} onAction={onAction} ctx={ctx} journeyBlocked={journeyBlocked} signalsBlocked={signalsBlocked}/>
        : selectedRow ? <ProfileFallback row={selectedRow} journey={journey} onAction={onAction} ctx={ctx} journeyBlocked={journeyBlocked}/>
        : <StateNotice tone="empty" title="This case isn't in your priority queue" body="Choose it again from the queue, or check the Constituents directory."/>}
    </QueryState>;
  }

  return <>
    <Card className="profile">{middle}</Card>
    <aside className="rail">
      <Card><CardHeader><div className="rail-heading"><span><CardTitle>Needs & signals</CardTitle><small>Generated from permitted records</small></span><Badge variant="outline">AI summary</Badge></div></CardHeader><CardContent>
        <QueryState loading={signals.loading} error={signals.error} empty={!signals.data?.length} label="needs and signals" emptyCopy={{ title: 'No needs signals yet', body: 'Signals appear once this case has permitted evidence to summarise.' }} gate={gateOf(ctx, 'needs and signals')} blocked={signalsBlocked}>
          <div className="signal-summary"><strong>{signals.data?.[0]?.need_label ?? 'Permitted need signal'}</strong><p>{signals.data?.[0]?.evidence_count ?? 0} evidence items · urgency {signals.data?.[0]?.avg_urgency ?? '—'}</p>{signals.data?.slice(0,2).map(item => <div className="rail-row" key={item.need_code ?? item.need_label}><span>{item.need_label}</span><strong>{item.avg_urgency}</strong></div>)}</div>
        </QueryState>
      </CardContent></Card>
      <Card><CardHeader><div className="rail-heading"><span><CardTitle>Current access scope</CardTitle><small>{selected ? `Purpose: ${purpose}` : 'No active purpose'}</small></span><Badge variant={selected ? 'default' : 'outline'}>{selected ? 'Policy passed' : 'No session'}</Badge></div></CardHeader><CardContent>
        <QueryState loading={scope.loading} error={scope.error} empty={!scopeRows.length} label="your access scope" emptyCopy={{ title: 'No data domains to show', body: 'Your purpose does not expose any data domains for this case.' }} gate={gateOf(ctx, 'what your purpose allows')}>
          {scopeRows.slice(0,3).map(item => <div className="access-row" key={item.data_domain ?? item.domain_name}><strong>{item.visible ? '✓' : '—'} {item.domain_name}</strong><small>{item.visible ? 'Visible' : 'Restricted'} · {item.reason}</small></div>)}
        </QueryState>
        {selected && <Button variant="outline" className="end-session" onClick={() => void end()} disabled={ending}>{ending ? 'Ending session…' : 'End access session'}</Button>}
      </CardContent></Card>
      <Card className="assistant-card"><CardHeader><CardTitle><Bot size={18}/> Case briefing assistant</CardTitle><small>Permitted records only</small></CardHeader><CardContent>{['What changed since the last contact?','Draft a plain-language callback brief','Why is this case marked urgent?'].map(prompt => <Button className="prompt-button" key={prompt} variant="outline" onClick={onAssistant} disabled={!selected}>{prompt}</Button>)}<p>AI-generated answers show sources, SQL and execution identity.</p></CardContent></Card>
    </aside>
  </>;
}

function OpenCasePanel({ row, replacing, onStart, onCancel }: { row: CaseRow; replacing: CaseSelection | null; onStart: (row: CaseRow, justification: string) => Promise<void>; onCancel: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const [justification, setJustification] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const purpose = purposeLabel(row.case_purpose);
  const ready = confirmed && justification.trim().length >= 8 && !saving;
  const start = async () => {
    setSaving(true);
    setError(null);
    try { await onStart(row, justification.trim()); }
    catch (caught) { setError(failure("Couldn't open this case", 'Check that you have access to it under this purpose, then try again.', caught)); setSaving(false); }
  };
  return <>
    <CardHeader className="profile-head"><div className="person"><span className="avatar large">{row.initials}</span><div><CardTitle>Open case {row.case_id}</CardTitle><small>{row.display_name} · {row.constituent_id} · {row.service_type}</small></div></div></CardHeader>
    <CardContent className="open-case">
      <p className="muted">Opening a case starts an audited purpose-of-use session. Records are limited to what this purpose allows, and the session stays open until you end it.</p>
      {replacing && <Alert><AlertDescription>This replaces your current session for {replacing.name}.</AlertDescription></Alert>}
      <div className="purpose-check"><span className="muted">Purpose of use</span><strong>{purpose}</strong>
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/> I confirm my purpose for this case is {purpose.toLowerCase()}</label></div>
      <Label htmlFor="justification">Reason for opening this case</Label>
      <Textarea id="justification" value={justification} onChange={event => setJustification(event.target.value)} placeholder="e.g. Follow up on the housing application raised by phone"/>
      <small className="muted">Recorded in the audit log. At least 8 characters.</small>
      {error && <StateNotice tone="error" title={error.title} body={error.body} detail={error.detail}/>}
      <div className="actions"><Button variant="outline" onClick={onCancel}>Cancel</Button><Button onClick={() => void start()} disabled={!ready}>{saving ? 'Starting…' : 'Start access session'}</Button></div>
    </CardContent>
  </>;
}

function Profile({ profile, journey, signals, graph, audit, onAction, ctx, journeyBlocked, signalsBlocked }: { profile: QueryResult<'constituent_profile'>[number]; journey: AnalyticsResult<'journey'>; signals: AnalyticsResult<'need_signals'>; graph: AnalyticsResult<'identity_graph'>; audit: AnalyticsResult<'access_audit'>; onAction: (action: ActionKind) => void; ctx: CaseContext; journeyBlocked: Copy | null; signalsBlocked: Copy | null }) {
  const actions: Array<[string, ActionKind]> = [['Add note','Add case note'],['Assign case','Assign case owner'],['Update status','Update case status'],['Edit details','Correct contact details']];
  const openServices = Array.isArray(profile.open_services) ? profile.open_services.map(String).join(', ') : String(profile.open_services ?? 'Restricted');
  return <><CardHeader className="profile-head"><div className="person"><span className="avatar large">{profile.initials}</span><div><CardTitle>{profile.display_name}</CardTitle><small>Synthetic constituent · {profile.constituent_id}</small></div><Badge>Identity resolved · {(Number(profile.identity_confidence) * 100).toFixed(1)}%</Badge></div><div className="actions">{actions.map(([label,action]) => <Button key={action} variant="outline" size="sm" onClick={() => onAction(action)}>{label}</Button>)}</div><div className="facts"><span><small>Preferred channel</small><strong>{profile.last_channel ?? 'Masked'}</strong></span><span><small>Primary intent</small><strong>{openServices}</strong></span><span><small>Current sentiment</small><strong>{profile.latest_sentiment ?? 'Masked'}</strong></span></div></CardHeader><CardContent><CaseTabs journey={journey} signals={signals} graph={graph} audit={audit} ctx={ctx} journeyBlocked={journeyBlocked} signalsBlocked={signalsBlocked}/></CardContent></>;
}

function CaseTabs({ journey, signals, graph, audit, ctx, journeyBlocked, signalsBlocked }: { journey: AnalyticsResult<'journey'>; signals: AnalyticsResult<'need_signals'>; graph: AnalyticsResult<'identity_graph'>; audit: AnalyticsResult<'access_audit'>; ctx: CaseContext; journeyBlocked: Copy | null; signalsBlocked: Copy | null }) {
  return <Tabs defaultValue="journey"><TabsList><TabsTrigger value="journey">Journey</TabsTrigger><TabsTrigger value="signals">Needs & signals</TabsTrigger><TabsTrigger value="identity">Identity graph</TabsTrigger><TabsTrigger value="audit">Access audit</TabsTrigger></TabsList>
    <TabsContent value="journey"><Timeline query={journey} gate={gateOf(ctx, 'its journey')} blocked={journeyBlocked} restricted={ctx.restricted} emptyCopy={{ title: 'No journey events recorded for this case yet', body: 'New contacts, applications and case updates appear here as they are recorded.' }}/></TabsContent>
    <TabsContent value="signals"><SignalList query={signals} gate={gateOf(ctx, 'needs and signals')} blocked={signalsBlocked}/></TabsContent>
    <TabsContent value="identity"><IdentityGraph query={graph} gate={gateOf(ctx, 'identity links')}/></TabsContent>
    <TabsContent value="audit"><SimpleTable query={audit} columns={['event_ts','officer_name','event_type','decision','detail']} label="access events" gate={gateOf(ctx, 'its access audit')} emptyCopy={{ title: 'No access events yet', body: 'Opening, changing or ending this case is recorded here.' }}/></TabsContent>
  </Tabs>;
}

function ProfileFallback({ row, journey, onAction, ctx, journeyBlocked }: { row: CaseRow; journey: AnalyticsResult<'journey'>; onAction: (action: ActionKind) => void; ctx: CaseContext; journeyBlocked: Copy | null }) {
  return <><CardHeader className="profile-head"><div className="person"><span className="avatar large">{row.initials}</span><div><CardTitle>{row.display_name}</CardTitle><small>Governed constituent · {row.constituent_id}</small></div><Badge>{row.priority_band} priority</Badge></div><div className="actions">{(['Add case note','Assign case owner','Update case status','Correct contact details'] as ActionKind[]).map(item => <Button key={item} variant="outline" size="sm" onClick={() => onAction(item)}>{item}</Button>)}</div><div className="facts"><span><small>Service journey</small><strong>{row.service_type}</strong></span><span><small>Recommended follow-up</small><strong>{row.recommended_action ?? 'Restricted'}</strong></span><span><small>Case status</small><strong>{row.case_status} · {row.sla_status}</strong></span></div></CardHeader><CardContent><Tabs defaultValue="journey"><TabsList><TabsTrigger value="journey">Journey</TabsTrigger><TabsTrigger value="signals">Needs & signals</TabsTrigger><TabsTrigger value="identity">Identity graph</TabsTrigger><TabsTrigger value="audit">Access audit</TabsTrigger></TabsList><TabsContent value="journey"><div className="recommendation"><Badge variant="outline">Recommended follow-up</Badge><h3>{row.recommended_action}</h3><p>Review the governed journey events and confirm the next action with the constituent.</p></div><Timeline query={journey} gate={gateOf(ctx, 'its journey')} blocked={journeyBlocked} restricted={ctx.restricted} emptyCopy={{ title: 'No journey events recorded for this case yet', body: 'New contacts, applications and case updates appear here as they are recorded.' }}/></TabsContent><TabsContent value="signals"><StateNotice tone="blocked" title="Signals not available" body="No additional permitted signals are available for this purpose."/></TabsContent></Tabs></CardContent></>;
}

function Timeline({ query, gate, blocked, restricted, emptyCopy }: { query: AnalyticsResult<'journey'>; gate?: Copy | null; blocked?: Copy | null; restricted?: string[]; emptyCopy: Copy }) {
  return <QueryState loading={query.loading} error={query.error} empty={!query.data?.length} label="journey events" emptyCopy={emptyCopy} gate={gate} blocked={blocked}>
    {restricted && restricted.length > 0 && <p className="muted restricted-note">Restricted under this purpose: {restricted.join(', ')}</p>}
    <div className="timeline">{query.data?.map(row => <article key={row.interaction_id ?? ''}><span className="event-icon">{row.channel === 'phone' ? '☎' : '↗'}</span><div><strong>{row.channel_label} · {row.subject ?? row.intent ?? 'Interaction'}</strong><time>{row.event_ts}</time><p>{row.summary ?? 'Summary masked for this purpose.'}</p><Badge variant="outline">{row.data_domain}</Badge></div></article>)}</div>
  </QueryState>;
}
function SignalList({ query, gate, blocked }: { query: AnalyticsResult<'need_signals'>; gate?: Copy | null; blocked?: Copy | null }) {
  return <QueryState loading={query.loading} error={query.error} empty={!query.data?.length} label="needs and signals" emptyCopy={{ title: 'No need signals found for this case yet', body: 'Signals appear once the case has enough permitted evidence, such as repeat contacts or stated needs.' }} gate={gate} blocked={blocked}>
    <div className="signal-grid">{query.data?.map(row => <Card key={`${row.data_domain}-${row.need_code}`}><CardContent><Badge>{row.strength}</Badge><h3>{row.need_label}</h3><p>{row.evidence_count} permitted evidence items · urgency {row.avg_urgency}</p></CardContent></Card>)}</div>
  </QueryState>;
}
function IdentityGraph({ query, gate }: { query: AnalyticsResult<'identity_graph'>; gate?: Copy | null }) {
  const nodes = query.data ?? [];
  return <QueryState loading={query.loading} error={query.error} empty={!nodes.length} label="the identity graph" emptyCopy={{ title: 'No linked source records yet', body: 'Identity links appear once records from more than one source are matched to this constituent.' }} gate={gate}>
    <svg className="identity-svg" viewBox="0 0 760 360" role="img" aria-label="Identity source graph"><line x1="380" y1="180" x2="120" y2="80"/><line x1="380" y1="180" x2="120" y2="280"/><line x1="380" y1="180" x2="640" y2="80"/><line x1="380" y1="180" x2="640" y2="280"/><circle className="root" cx="380" cy="180" r="72"/><text x="380" y="177">Resolved person</text><text x="380" y="199">{nodes.length} source records</text>{nodes.slice(0,4).map((row,index) => { const point = [[120,80],[120,280],[640,80],[640,280]][index]; return <g key={row.source_record_id ?? `${index}`}><circle cx={point[0]} cy={point[1]} r="56"/><text x={point[0]} y={point[1]}>{row.source_system}</text><text x={point[0]} y={point[1]+20}>{row.link_state} · {row.link_probability}</text></g>; })}</svg>
  </QueryState>;
}

function ActionDialog({ action, onClose, onSuccess }: { action: ActionKind | null; onClose: () => void; onSuccess: (message: string) => void }) {
  const [details, setDetails] = useState(''); const [error, setError] = useState<string | null>(null); const [saving, setSaving] = useState(false);
  const submit = async () => { if (!action) return; try { setSaving(true); setError(null); await api('/api/record-change-requests', { method: 'POST', body: JSON.stringify({ changeType: action, details, reasonCode: action === 'Record consent change' ? 'consent_update' : 'case_management' }) }); onClose(); setDetails(''); onSuccess('Change staged for review · audit event created'); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Change not staged'); } finally { setSaving(false); } };
  return <Dialog open={Boolean(action)} onOpenChange={open => !open && onClose()}><DialogContent><DialogHeader><DialogTitle>{action}</DialogTitle><DialogDescription>Changes are staged through a governed procedure and never edit source records directly.</DialogDescription></DialogHeader><Label htmlFor="details">Details and justification</Label><Textarea id="details" value={details} onChange={event => setDetails(event.target.value)} placeholder="Describe the requested change…"/>{error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}<DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={() => void submit()} disabled={saving || details.length < 3}>{saving ? 'Staging…' : 'Stage for review'}</Button></DialogFooter></DialogContent></Dialog>;
}

type DirectoryRow = QueryResult<'constituent_directory'>[number];
function Directory() {
  const query = useAnalyticsQuery('constituent_directory', {});
  const navigate = useNavigate();
  const openCase = (row: DirectoryRow) => {
    if ((row.open_cases ?? 0) > 0) void navigate('/', { state: { openConstituentId: row.constituent_id } });
  };
  return <DataPage eyebrow="Governed directory" title="Constituents" description="Browse minimum-necessary directory attributes for constituents within your authorised purposes. Select a constituent with an open case to review it.">
    <QueryState loading={query.loading} error={query.error} empty={!query.data?.length} label="the constituent directory" emptyCopy={{ title: 'No constituents to show', body: 'Directory entries appear for constituents with records under a purpose you are authorised for.' }}>
      <div className="table-wrap"><Table><TableHeader><TableRow>{['Name','Constituent ID','Suburb','Open cases','Priority','Source records'].map(label => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader><TableBody>{query.data?.map(row => {
        const openable = (row.open_cases ?? 0) > 0;
        return <TableRow key={row.constituent_id ?? ''} className={openable ? 'row-link' : 'row-static'} tabIndex={openable ? 0 : undefined} aria-label={openable ? `Open case for ${row.display_name}` : undefined} onClick={() => openCase(row)} onKeyDown={event => { if (event.key === 'Enter') openCase(row); }}>
          <TableCell><strong>{row.display_name}</strong></TableCell><TableCell>{row.constituent_id}</TableCell><TableCell>{row.suburb}</TableCell>
          <TableCell>{openable ? row.open_cases : 'None open'}</TableCell><TableCell>{row.priority_band ?? '—'}</TableCell><TableCell>{row.source_record_count}</TableCell>
        </TableRow>;
      })}</TableBody></Table></div>
    </QueryState>
  </DataPage>;
}
function Interactions() { const query = useAnalyticsQuery('journey', {}); return <DataPage eyebrow="Cross-channel history" title="Interactions" description="An active case session is required; restricted domains and AI-derived fields remain masked."><Timeline query={query} emptyCopy={{ title: 'No interactions visible', body: 'Open a case from the Overview to see its interactions under your purpose, or check that the case has recorded contacts.' }}/></DataPage>; }
function Insights() { const query = useAnalyticsQuery('service_insights', {}); const data = (query.data ?? []).map(row => ({ service: row.service_line ?? 'Other', rate: Number(row.repeat_contact_rate ?? 0) * 100 })); return <DataPage eyebrow="Suppressed aggregates" title="Service insights" description="Compare repeat-contact patterns without exposing small cells."><QueryState loading={query.loading} error={query.error} empty={!data.length} label="service insights" emptyCopy={{ title: 'Nothing to compare yet', body: 'Service insights appear once enough cases are recorded in a service line. Small groups are suppressed.' }}><Card><CardHeader><CardTitle>Repeat contact by service</CardTitle></CardHeader><CardContent className="chart"><BarChart data={data} xKey="service" yKey="rate"/></CardContent></Card></QueryState></DataPage>; }
function Consent() {
  const scope = useAnalyticsQuery('access_scope', {});
  const consent = useAnalyticsQuery('consent_decisions', {});
  const [action,setAction] = useState<ActionKind|null>(null);
  return <DataPage eyebrow="Purpose-aware governance" title="Consent & access" description="Inspect policy outcomes, recorded consent and restricted access." action={<Button onClick={() => setAction('Record consent change')}>Record consent change</Button>}><div className="two-column"><Card><CardHeader><CardTitle>Current access scope</CardTitle></CardHeader><CardContent><SimpleTable query={scope} columns={['domain_name','access_rule','visible','reason','session_expires_at']} label="access scope" emptyCopy={{ title: 'No access rules to show', body: 'Open a case to see which data domains your purpose allows.' }}/></CardContent></Card><Card><CardHeader><CardTitle>Consent decisions</CardTitle></CardHeader><CardContent><SimpleTable query={consent} columns={['data_domain','decision','is_active','expires_at','source_system']} label="consent decisions" emptyCopy={{ title: 'No consent decisions recorded', body: 'Decisions appear here once a constituent has recorded consent for a purpose.' }}/></CardContent></Card></div><ActionDialog action={action} onClose={() => setAction(null)} onSuccess={() => undefined}/></DataPage>;
}
function Lineage() { const query = useAnalyticsQuery('lineage', {}); return <DataPage eyebrow="Unity Catalog lineage" title="From channel event to governed 360 view." description="Trace each insight to its source, transformation and serving policy."><QueryState loading={query.loading} error={query.error} empty={!query.data?.length} label="data lineage" emptyCopy={{ title: 'No lineage recorded yet', body: 'Lineage appears once Unity Catalog has observed table reads and writes in the last 90 days.' }}><Card><CardContent><svg className="lineage-svg" viewBox="0 0 980 360" role="img" aria-label="Data lineage graph"><line x1="150" y1="90" x2="420" y2="180"/><line x1="150" y1="180" x2="420" y2="180"/><line x1="150" y1="270" x2="420" y2="180"/><line x1="480" y1="180" x2="700" y2="180"/><line x1="760" y1="180" x2="910" y2="180"/>{[['Phone',150,90],['Web',150,180],['Email',150,270],['Lakeflow',450,180],['Gold 360',730,180],['App',910,180]].map(([label,x,y]) => <g key={label}><circle cx={Number(x)} cy={Number(y)} r="54"/><text x={Number(x)} y={Number(y)}>{label}</text></g>)}</svg><p className="muted">{query.data?.length} observed table lineage edges in the last 90 days.</p></CardContent></Card></QueryState></DataPage>; }

function DataPage({ eyebrow,title,description,action,children }: { eyebrow:string; title:string; description:string; action?:React.ReactNode; children:React.ReactNode }) { return <div className="page"><PageHeading eyebrow={eyebrow} title={title} action={action}>{description}</PageHeading>{children}</div>; }
function displayCell(column: string, value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (column === 'purpose_code' && typeof value === 'string') return humanize(value);
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') return JSON.stringify(value);
  return '—';
}
function SimpleTable<K extends 'access_audit'|'access_scope'|'consent_decisions'>({ query, columns, label, emptyCopy, gate, blocked }: { query: AnalyticsResult<K>; columns: string[]; label: string; emptyCopy: Copy; gate?: Copy | null; blocked?: Copy | null }) {
  return <QueryState loading={query.loading} error={query.error} empty={!query.data?.length} label={label} emptyCopy={emptyCopy} gate={gate} blocked={blocked}><div className="table-wrap"><Table><TableHeader><TableRow>{columns.map(column => <TableHead key={column}>{columnLabels[column] ?? humanize(column)}</TableHead>)}</TableRow></TableHeader><TableBody>{query.data?.map(row => { const record = row as Record<string, unknown>; const key = columns.map(column => displayCell(column, record[column])).join('|'); return <TableRow key={key}>{columns.map(column => <TableCell key={column}>{displayCell(column, record[column])}</TableCell>)}</TableRow>; })}</TableBody></Table></div></QueryState>;
}

const OverviewRoute = retryable(OverviewPage);
const DirectoryRoute = retryable(Directory);
const InteractionsRoute = retryable(Interactions);
const InsightsRoute = retryable(Insights);
const ConsentRoute = retryable(Consent);
const LineageRoute = retryable(Lineage);

const router = createBrowserRouter([{ element: <Layout/>, children: [{path:'/',element:<OverviewRoute/>},{path:'/constituents',element:<DirectoryRoute/>},{path:'/interactions',element:<InteractionsRoute/>},{path:'/insights',element:<InsightsRoute/>},{path:'/consent',element:<ConsentRoute/>},{path:'/lineage',element:<LineageRoute/>}]}]);
export default function App() { return <RouterProvider router={router}/>; }
