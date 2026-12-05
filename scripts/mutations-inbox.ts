import { forModule, type Mutation } from './mutation-types.ts';


export const INBOX: Mutation[] = [
  // A security finding is not in /api/state: only a count per repo; findings.read gives them for one repo (src/findings.ts).
  ...forModule('src/findings.ts', ['test/findings.test.ts'], [
    ['local-types', 'a security finding is no longer one that stays in its repo', "LOCAL_FINDING_TYPES: readonly FindingType[] = ['security'];", 'LOCAL_FINDING_TYPES: readonly FindingType[] = [];'],
    ['kept-open-only', 'a closed security finding counts as open in its repo', 'if (isLocalFinding(f) && isOpenFinding(f)) counts.set', 'if (isLocalFinding(f)) counts.set'],
    ['repo-any', 'a repo reads the security findings of every repo', 'f.repo !== null && refs.includes(f.repo)', 'f.repo !== null'],
    ['repo-none-empty', 'the findings in no repo cannot be read', 'refs === null ? f.repo === null :', 'refs === null ? false :'],
  ]),
  ...forModule('src/state.ts', ['test/findings.test.ts'], [
    ['state-security-open', 'the state carries the open security findings, with their title and evidence', 'isOpenFinding(f) && !isLocalFinding(f)).map(findingView)', 'isOpenFinding(f)).map(findingView)'],
    ['state-security-closed', 'the state counts the closed security findings with the others', '!isOpenFinding(f) && !isLocalFinding(f)).length', '!isOpenFinding(f)).length'],
    ['state-no-kept', 'the state does not say how many security findings are open in each repo', 'kept: keptCounts(findings.findings),', 'kept: [],'],
  ]),
  ...forModule('src/actions/findings.ts', ['test/e2e/notes.spec.ts'], [
    ['read-repo-refs', 'a repo is read by its name only, not by its path', "known ? [known.path, known.name] : [body.repo]", '[body.repo]'],
    ['closed-local', 'the closed findings list carries the closed security ones for every repo', '!isOpenFinding(f) && !isLocalFinding(f)).map(findingView)', '!isOpenFinding(f)).map(findingView)'],
    ['closed-open', 'the closed findings list carries the open ones instead', '!isOpenFinding(f) && !isLocalFinding(f)).map(findingView)', 'isOpenFinding(f) && !isLocalFinding(f)).map(findingView)'],
  ]),
  ...forModule('src/orchestrator.ts', ['test/findings.test.ts'], [
    ['brief-asked', 'the orchestrator triages findings only when asked again', 'You triage them without being asked: when new findings arrive and you are idle, read them, merge', 'When ${you} asks, read the folder, merge'],
    ['brief-security-close', 'the orchestrator closes a security finding without the person saying so', '; close one only after ${you} says so.', '.'],
    ['brief-close','the orchestrator is not told how to close a finding', '(\\`${bb} findings status <file> dropped|done\\`)', '(\\`${bb} nothing\\`)'],
  ]),
  ...forModule('src/actions/reviews.ts', ['test/reviews-seen-all.test.ts'], [
    ['inbox-no-undo', 'Mark all as read hands back no inverse', "!unread && ids.length > 0 ? { action: 'reviews.seen'", "false ? { action: 'reviews.seen'"],
  ]),
  ...forModule('public/app.js', ['test/e2e/inbox.spec.ts'], [
    ['inbox-reviews-counted', 'a finished review counts as something to decide', 'const inbox = blockingNeeds().length;', 'const inbox = blockingNeeds().length + (s.reviews?.items ?? []).filter(reviewToRead).length;'],
    ['inbox-slot-no-row', 'the call the slot holds has no row of its own in To decide, so the badge counts a call nothing lists', 'items: nowCalls().map((c) => waiting(c.need, c.since)),', 'items: nowCalls().slice(1).map((c) => waiting(c.need, c.since)),'],
    ['inbox-row-since', 'a call’s row does not say since when it waits', 'since ? waitedFor(since) : null].filter(Boolean)', 'null].filter(Boolean)'],
    ['task-review-link', 'the details of a task list the reviews of other tasks', '(ui.state.reviews?.items ?? []).filter((r) => r.task === task.id);', '(ui.state.reviews?.items ?? []).filter((r) => r.task !== task.id);'],
    ['task-review-part', 'the details of a task do not list its reviews', "      taskReviews(task),\n      detailPart('History'", "      detailPart('History'"],
    ['task-review-stays-open', 'the link to a review leaves the details of the task open over Agent notes', 'closeTaskDetail(false);\n    showReview(id);', 'showReview(id);'],
    ['inbox-bare-detail', 'an empty To decide list has its details panel, saying that nothing needs you', 'const bare = items.length === 0;', 'const bare = false;'],
    ['guardrail-line-singular', 'one guardrail that waits is told as "1 guardrails wait"', "need.count === 1 ? '1 guardrail waits for your tap'", "false ? '1 guardrail waits for your tap'"],
    ['guardrail-line-count', 'the guardrail line gives no count', '`${need.count} guardrails wait for your tap`', "'guardrails wait for your tap'"],
    ['guardrail-line-link', 'the guardrail line leads to Agent notes, not to the guardrail that waits', 'if (first) showNotes(`guardrail:${first.id}`);', 'if (first) showNotes();'],
    ['notices-always-shown', 'the For your information section shows with no notice', "$('notices').hidden = notices.length === 0;", "$('notices').hidden = false;"],
  ]),
  // Agent notes (public/notes.js holds what it decides, public/app.js draws it): read-only, one line a note, a security finding only counted
  // in the view of every repo, a guardrail with who wrote it and how often it came back.
  ...forModule('public/app.js', ['test/e2e/notes.spec.ts'], [
    ['notes-finding-accept', 'a finding has an Accept button for the person again', "h('div', { class: 'detail-actions' }, button('Hand to orchestrator', () => handToOrchestrator(f, key), { key: `${key}:hand`, pending })),", "h('div', { class: 'detail-actions' }, button('Accept', () => act('findings.setStatus', { file: f.file, status: 'accepted' }, key), { key: `${key}:accept` }), button('Hand to orchestrator', () => handToOrchestrator(f, key), { key: `${key}:hand`, pending })),"],
    ['notes-badge', 'Agent notes has a count on its link, though nothing there waits for you', "own('notes', 'Agent notes', '9', 35, { render: drawNotesSection });", "own('notes', 'Agent notes', '9', 35, { badge: 'count', count: () => navCounts().inbox, render: drawNotesSection });"],
    ['notes-not-dense', 'a note takes two lines, not one', "h('ul', { class: 'queue', dataset: { dense: 'true' } },", "h('ul', { class: 'queue' },"],
    ['notes-no-provenance', 'a guardrail does not say who wrote it', '${guardrailProvenance(l, ago(l.createdAt))} (', '${ago(l.createdAt)} ('],
    ['notes-recurrence-gone', 'a guardrail does not say how often it came back', '`${recurrenceNote(l.recurred)} since it was written${', '`Written${'],
    ['notes-row-no-recurrence', 'the line of a guardrail does not say how often it came back', "l.recurred > 0 ? `back ${l.recurred}×` : null].filter(Boolean)", 'null].filter(Boolean)'],
    ['notes-filter-ignored', 'the repo filter of Agent notes changes nothing', 'const repos = notesRepos();\n  const shown = shownNotesRepo();', 'const repos = notesRepos();\n  const shown = REPO_ALL;'],
    ['notes-filter-reviews', 'the reviews of every repo show under one repo', '.filter((r) => inRepo({ repo: reviewRepo(r, repos) }, shown));', ';'],
    ['notes-filter-not-kept', 'the repo chosen is forgotten after a reload', 'keepRepoChoice(NOTES_REPO_KEY, value);', 'void value;'],
    ['notes-global-group-filtered', 'a guardrail promoted to every session is not listed with the ones of every session', 'const active = (own) => (own ? guardrails.own : guardrails.global).filter(activeGuardrail);', 'const active = (own) => (own ? guardrails.own : guardrails.global.filter((l) => !l.repo)).filter(activeGuardrail);'],
  ]),
  ...forModule('public/notes.js', ['test/notes.test.ts', 'test/e2e/notes.spec.ts'], [
    ['security-uncounted', 'the view of every repo does not say how many security findings it keeps back', 'kept: shown === REPO_ALL ? kept.reduce((sum, k) => sum + k.count, 0) : 0 }', 'kept: 0 }'],
    ['security-counted-in-repo', 'the view of one repo also says how many it keeps back, though it lists them', 'kept: shown === REPO_ALL ? kept.reduce((sum, k) => sum + k.count, 0) : 0 }', 'kept: kept.reduce((sum, k) => sum + k.count, 0) }'],
    ['filter-kept-repo', 'a repo with only a security finding open is not offered in the filter', '...kept.map((k) => ({ repo: repoOf(k.repo, repos) })),', ''],
    ['guardrail-global-missing', 'a global guardrail shows only under every repo', 'global: guardrails.filter(global),', 'global: guardrails.filter((l) => global(l) && shown === REPO_ALL),'],
    ['guardrail-own-everywhere', 'a repo’s own guardrail shows under every repo', 'own: guardrails.filter((l) => !global(l) && inRepo({ repo: repoOf(l.repo, repos) }, shown)),', 'own: guardrails.filter((l) => !global(l)),'],
    ['provenance-promoted', 'a guardrail does not say who made it global', "return l.promoted && l.repo ? `${wrote}; made global by ${l.promotedBy ?? 'a session'}` : wrote;", 'return wrote;'],
    ['recurrence-zero', 'a guardrail that never came back says nothing', ": 'Has not come back';", ": '';"],
    ['filter-global-guardrail', 'a global guardrail offers No repo in the filter', 'guardrails.filter((l) => l.repo && !l.promoted)', 'guardrails.filter((l) => l.repo)'],
  ]),
  // Where the Inbox draws a need (public/needs.js, which the page and the visual checks both read), and its headings.
  ...forModule('public/needs.js', ['test/e2e/inbox.spec.ts'], [
    ['own-home-waiting', 'a session that waits for its first task is a notice too', "new Set(['waiting', 'findings', 'mcp'])", "new Set(['findings', 'mcp'])"],
    ['own-home-findings', 'the new findings are a notice too', "new Set(['waiting', 'findings', 'mcp'])", "new Set(['waiting', 'mcp'])"],
    ['own-home-guardrails', 'the guardrails that wait for a tap have no line in the Inbox', "new Set(['waiting', 'findings', 'mcp'])", "new Set(['waiting', 'findings', 'guardrails', 'mcp'])"],
    ['own-home-mcp', 'a failed MCP server is a notice too', "new Set(['waiting', 'findings', 'mcp'])", "new Set(['waiting', 'findings'])"],
    ['notice-default-hidden', 'a need no list names is not drawn', "n.weight === 'informational' && !OWN_HOME.has(n.kind)", "n.weight === 'informational' && OWN_HOME.has(n.kind)"],
    ['notice-blockers', 'a blocker is drawn again as a notice', "n.weight === 'informational' && !OWN_HOME.has(n.kind)", '!OWN_HOME.has(n.kind)'],
    ['band-waiting', 'a session that waits is drawn in Needs you too', "blockingNeeds(needs).filter((n) => n.kind !== 'waiting')", 'blockingNeeds(needs)'],
  ]),
  ...forModule('public/index.html', ['test/e2e/inbox.spec.ts'], [
    ['heading-needs-you', 'Needs you is called Blocks work again', '<h3 id="needs-title">Needs you</h3>', '<h3 id="needs-title">Blocks work</h3>'],
    ['heading-for-information', 'the notices have another heading', '<h3 id="notices-title">For your information</h3>', '<h3 id="notices-title">Notices</h3>'],
  ]),
  // The weight of a need: one field in the state that the Inbox count, its band, the rail's badge and the briefing read.
  ...forModule('src/state.ts', ['test/needs-you.test.ts'], [
    ['mcp-auth', 'a server that is not signed in needs you again (it is calm)', "if (server.health === 'failed') needsYou", "if (server.health === 'failed' || server.health === 'needs-auth') needsYou"],
    ['mcp-failed', 'a server that failed no longer needs you', "if (server.health === 'failed') needsYou", 'if (false) needsYou'],
    ['weight-fresh-blocks', 'a session that has not got its task yet is a hold-up', "if (need.kind === 'waiting') return need.fresh ? 'informational' : 'blocking';", "if (need.kind === 'waiting') return 'blocking';"],
    ['weight-cleanup-kept-blocks', 'the sessions the cleanup kept block work', "'guardrails', 'cleanup-kept', 'claude-old'", "'guardrails', 'claude-old'"],
    ['weight-findings-block', 'new findings block work', "'queued', 'findings', 'guardrails'", "'queued', 'guardrails'"],
    ['weight-unset', 'a need has no weight', 'needsYou: needsYou.map((n) => ({ ...n, weight: needWeight(n) })),', 'needsYou: needsYou as WeighedNeed[],'],
    ['guardrails-own-counted', 'a worker’s proposal for one repo turns the Inbox line on', 'filter((l) => isProposed(l) && isGlobal(l)).length', 'filter((l) => isProposed(l)).length'],
  ]),
  // The guardrail line's weight is also seen on the page: a blocker would sit in Needs you with a warn lamp and be counted.
  ...forModule('src/state.ts', ['test/needs-you.test.ts', 'test/e2e/inbox.spec.ts'], [
    ['weight-guardrails-block', 'guardrails that wait for a tap block work: a warn lamp and a count in the Inbox', "'findings', 'guardrails', 'cleanup-kept'", "'findings', 'cleanup-kept'"],
  ]),
  ...forModule('src/guardrails.ts', ['test/needs-you.test.ts'], [
    ['proposed-tap-auto', 'a repo guardrail made active by the orchestrator makes the Inbox say a guardrail waits for a tap', 'l.retiredAt === null && !l.approved && l.autoActive !== true;', 'l.retiredAt === null && !l.approved;'],
  ]),
  ...forModule('src/review.ts', ['test/review.test.ts'], [
    ['rejected-any-must', 'a review with no MUST rejects something', 'r.result.must > 0)', 'r.result.must >= 0)'],
    ['rejected-blocked', 'a blocked review does not reject something', " || r.result.verdict === 'blocked'", ''],
    ['rejected-read', 'a review marked as read still rejects something', 'r.seenAt === null && r.status === \'done\' && r.result !== null &&', "r.status === 'done' && r.result !== null &&"],
  ]),
  ...forModule('src/review.ts', ['test/review-spec.test.ts'], [
    ['review-task-unkept', 'a review does not keep the task it was started for', 'task: request.task ?? null,', 'task: null,'],
  ]),
  ...forModule('src/briefing.ts', ['test/briefing.test.ts'], [
    ['needs-informational-first', 'the briefing lists a notice before a blocker', "return [...lines('blocking'), ...lines('informational').map((l) => `for information, nothing waits on it: ${l}`)];", "return [...lines('informational').map((l) => `for information, nothing waits on it: ${l}`), ...lines('blocking')];"],
    ['needs-informational-unmarked', 'a notice reads as a hold-up in the briefing', '...lines(\'informational\').map((l) => `for information, nothing waits on it: ${l}`)', "...lines('informational')"],
    ['needs-review-line', 'the briefing says nothing of a rejected review', "return `${n.count} finished review${n.count === 1 ? '' : 's'} reject", "return null && `${n.count} finished review${n.count === 1 ? '' : 's'} reject"],
  ]),
  // A worker that ends its turn with a question or a wait waits on the orchestrator first, not in Calls for you (src/workerAsks.ts).
  ...forModule('src/workerAsks.ts', ['test/worker-asks.test.ts'], [
    ['route-passed-on', 'a question the orchestrator passed on is still the orchestrator\'s', "if (this.passedOn(s) !== null) return 'person';", ''],
    ['route-no-task', 'a session that works on no task is routed to the orchestrator', '|| !this.#deps.hasTask(s)', ''],
    ['route-not-background', 'a session in a terminal is routed to the orchestrator', "s.kind !== 'background' ||", ''],
    ['orchestrator-stopped', 'a stopped orchestrator is told about the workers that wait on it', "sessions.filter((s) => s.live && s.kind === 'background'", "sessions.filter((s) => s.kind === 'background'"],
    ['route-orchestrator-self', 'the orchestrator\'s own question is routed to itself', 'this.#deps.isOrchestrator(s) ||', ''],
    ['route-no-orchestrator', 'a worker is routed to an orchestrator that does not run', "return this.#orchestrator(sessions) ? 'orchestrator' : 'person';", "return 'orchestrator';"],
    ['route-not-asked', 'a worker on a dialog is routed to the orchestrator', 'if (!s.asked) return null;', ''],
    ['notice-repeat', 'the same stop is told again at every read', 'if (this.#notified.has(key)) continue;', ''],
    ['notice-unrecorded', 'a notice that was sent is not remembered', 'this.#notified.set(key, this.#now());', ''],
    ['notice-retry-flood', 'a notice the orchestrator refused is tried again at every read', 'if (refused !== undefined && this.#now() - refused < RETRY_AFTER_MS) continue;', ''],
    ['notice-stop-key', 'another reply of the worker is not another stop', '`${s.sessionId}:${s.context?.at ?? 0}`', '`${s.sessionId}`'],
    ['notice-name', 'the notice does not name the worker', 'worker ${untrusted(name)} is waiting', 'worker is waiting'],
    ['notice-last-line', 'the notice does not quote the last line of the reply', 'its reply ended: "${untrusted(s.lastLine)}"', 'its reply ended: ""'],
    ['notice-last-line-fenced', 'the reply is quoted as it is, backticks included', '${untrusted(s.lastLine)}', '${s.lastLine}'],
    ['notice-ask-person', 'the notice does not name ask-person', 'ask-person ${untrusted(name)}', 'ask ${untrusted(name)}'],
    ['passed-lapse', 'a question passed on stays after the worker replied again', '&& passed.replyAt === (s.context?.at ?? null)', ''],
    ['passon-empty', 'an empty question is passed on', "if (text === '')", 'if (false)'],
    ['passon-long', 'a question of any length is passed on', 'if (text.length > MAX_QUESTION)', 'if (false)'],
    ['passon-not-asked', 'a worker that waits on nothing has its question passed on', 'if (!s.live || !s.asked)', 'if (false)'],
    ['save-notified', 'the notices sent are not kept in the file', 'notified: Object.fromEntries(this.#notified)', 'notified: {}'],
    ['save-passed', 'the questions passed on are not kept in the file', 'passed: [...this.#passed.values()]', 'passed: []'],
  ]),
  ...forModule('src/state.ts', ['test/needs-you.test.ts', 'test/tasks-server.test.ts'], [
    ['asked-routed-called', 'a worker that waits on the orchestrator is in Calls for you', "if (s.asked && s.askedTo === 'orchestrator') continue;", ''],
    ['asked-question-dropped', 'the question the orchestrator passed on is left out of its call', '...(s.passedQuestion ? { question: s.passedQuestion } : {}),', ''],
  ]),
  ...forModule('src/state.ts', ['test/needs-you.test.ts'], [
    ['asked-last-line', 'the view of a session does not carry the last line of its reply', 'lastLine: transcript.lastLine ?? null,', 'lastLine: null,'],
  ]),
  ...forModule('src/state.ts', ['test/cli-wait.test.ts'], [
    ['asked-api-default', 'a session nobody routed is asked of nobody in the CLI\'s list', "askedTo: s.asked ? (s.askedTo ?? 'person') : null,", 'askedTo: s.askedTo ?? null,'],
  ]),
  ...forModule('src/tasks.ts', ['test/tasks-server.test.ts'], [
    ['asked-routed-waits-for-you', 'a task whose worker waits on the orchestrator waits for you', '&& !waitsOnOrchestrator(s);', ';'],
    ['asked-routed-lamp', 'a worker that waits on the orchestrator has the waiting-on-you lamp on its task', "waitsOnOrchestrator(s) ? 'others' : 'waiting'", "'waiting'"],
    ['asked-routed-check', 'the orchestrator\'s wait is told by the asked flag alone, not by whom it waits on', "s.asked === true && s.askedTo === 'orchestrator';", 's.asked === true;'],
  ]),
  ...forModule('src/keepAwake.ts', ['test/keep-awake.test.ts'], [
    ['asked-routed-sleeps', 'the Mac sleeps while a worker waits on the orchestrator', "return s.asked === true && s.askedTo === 'orchestrator';", 'return false;'],
    ['asked-person-awake', 'the Mac stays awake for a question that waits on you', "return s.asked === true && s.askedTo === 'orchestrator';", 'return s.asked === true;'],
  ]),
  ...forModule('src/menubar.ts', ['test/menubar.test.ts'], [
    ['asked-routed-listed', 'the menu bar lists a worker that waits on the orchestrator as calling you', "&& !(s.asked && s.askedTo === 'orchestrator')", ''],
    ['waiting-fresh-listed', 'the menu bar lists a session that has not got its task as calling you', "s.activity === 'waiting' && !s.fresh && !(s.asked", "s.activity === 'waiting' && !(s.asked"],
    ['working-on-hold-lit', 'the menu bar lights a working session that waits on another as working', "s.activity === 'busy' && !s.waitingOn).length;", "s.activity === 'busy').length;"],
  ]),
  ...forModule('src/transcripts.ts', ['test/where-stopped.test.ts'], [
    ['last-line-first', 'the first line of the reply is quoted, not the last', ".filter((l) => l !== '').at(-1)", ".filter((l) => l !== '')[0]"],
    ['last-line-whitespace', 'the line keeps its runs of spaces', ".map((l) => l.replace(/\\s+/g, ' ').trim())", '.map((l) => l.trim())'],
    ['last-line-thinking', 'a reply of thinking only ends the search with no line', 'if (last === undefined) continue;', 'if (last === undefined) return null;'],
    ['last-line-cut', 'a long line is not cut', 'return last.length > LAST_LINE_CHARS ? `${last.slice(0, LAST_LINE_CHARS - 1)}…` : last;', 'return last;'],
    ['last-line-tool', 'a reply that went on to a tool has a line', "if (blocks.some((b) => isRecord(b) && b.type === 'tool_use')) return null;", ''],
  ]),
  ...forModule('src/transcripts.ts', ['test/asked-in-text.test.ts'], [
    ['last-line-unread', 'the reader leaves the last line out of its reading', 'lastLine: lastReplyLine(tail),', 'lastLine: null,'],
  ]),
  ...forModule('src/main.ts', ['test/tasks-server.test.ts'], [
    ['asked-route-unwired', 'no session read is routed: every asked worker calls you', 'workerAsks.route(s, read)', "(s.asked ? 'person' : null)"],
    ['asked-awake-unwired', 'a routed worker keeps the awake reading of before it was routed', 'keepsAwake: keepsAwake({ ...s, askedTo })', 'keepsAwake: s.keepsAwake'],
    ['asked-check-unwired', 'the orchestrator is never told which worker waits on it', 'void workerAsks.check(data.sessions);', ''],
  ]),
  ...forModule('src/actions/sessions.ts', ['test/tasks-server.test.ts'], [
    ['ask-person-any-caller', 'a worker passes its own question on to you', "if (author.kind !== 'orchestrator') return refuse", 'if (false) return refuse'],
    ['ask-person-unpassed', 'ask-person says it passed the question on and keeps nothing', 'await ctx.workerAsks.passOn(session, body.question)', "({ ok: true as const, message: 'Passed.' })"],
  ]),
  ...forModule('bin/bulbboard.mjs', ['test/cli-wait.test.ts'], [
    ['asked-activity-words', 'sessions says a worker the orchestrator answers asked you a question', "return s.askedTo === 'orchestrator' ? 'waiting on the orchestrator' : 'asked you a question';", "return 'asked you a question';"],
    ['asked-wait-words', 'wait says a worker the orchestrator answers asked a question in its reply', '? `${w} is waiting on the orchestrator (its reply ended with a question or a wait), not on the user;', '? `${w} asked a question in its reply;'],
    ['asked-wait-ask-person', 'wait does not name ask-person', "; pass it on only when it is the user's: bulbboard ask-person ${w} \"<question>\"", ''],
  ]),
  ...forModule('bin/bulbboard.mjs', ['test/cli.test.ts'], [
    ['ask-person-question', 'ask-person sends only the first word of the question', "question: words.join(' ')", 'question: words[0]'],
    ['ask-person-usage', 'ask-person without a worker or a question sends an empty action', "if (!session || words.length === 0) throw new CliError('Usage: bulbboard ask-person", "if (false) throw new CliError('Usage: bulbboard ask-person"],
  ]),
  ...forModule('public/app.js', ['test/menubar.test.ts'], [
    ['asked-routed-lamp', 'the page lights a worker that waits on the orchestrator as calling you', "session.asked === true && session.askedTo === 'orchestrator' ? 'others' : 'waiting'", "'waiting'"],
  ]),
  ...forModule('public/app.js', ['test/e2e/now.spec.ts'], [
    ['asked-routed-words', 'a worker that waits on the orchestrator says it waits for you', "return 'Waiting on the orchestrator';", "return 'Waiting for you';"],
    ['asked-question-call', 'the call does not show the question the orchestrator passed on', 'need.question ? `The orchestrator asks: ${need.question}` : null,', 'null,'],
  ]),
  ...forModule('public/app.js', ['test/e2e/inbox.spec.ts'], [
    ['asked-question-detail', 'the Inbox detail does not show the question the orchestrator passed on', "need.question ? h('p', {}, `The orchestrator asks: ${need.question}`) : null,", ''],
  ]),
  ...forModule('src/orchestrator.ts', ['test/work-rules.test.ts'], [
    ['brief-answers-itself', 'the brief no longer tells the orchestrator to answer its workers itself', 'and answer it yourself with', 'and pass it to ${you} with'],
    ['brief-passes-on', 'the brief passes every question on to the person', 'Pass a question on only when it is', 'Pass every question on when it is'],
    ['brief-ask-person', 'the brief does not name ask-person', 'ask-person <worker>', 'ask <worker>'],
  ]),
  ...forModule('src/briefing.ts', ['test/briefing.test.ts'], [
    ['worker-waits-on-orchestrator', 'the anchor says nothing of a worker that waits on the orchestrator', "s.asked && s.askedTo === 'orchestrator' ?", 'false ?'],
    ['passed-question-line', 'the anchor does not show the question that was passed on', 'n.asked && n.question ?', 'false ?'],
  ]),
];
