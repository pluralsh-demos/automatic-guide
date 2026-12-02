// ---------------------------------------------------------------------------
// Incident catalogue
// ---------------------------------------------------------------------------
const incidents = [
  {
    id: 'OOM-042', type: 'OOMKILLED', icon: '⌁', className: 'oom', severity: 'P2', time: 30, pos: [26, 25],
    title: 'Memory pressure on checkout-api',
    description: 'Pods are restarting in production. Inspect the pod to identify the resource limit, then patch the deployment.',
    alert: 'pod/checkout-api-7c89d8b9cd-mkpqf  ns=storefront  status=CrashLoopBackOff  restarts=6',
    inspect: 'kubectl describe pod checkout-api-7c89d8b9cd-mkpqf -n storefront',
    inspectNudge: 'Use kubectl describe on the crashing pod (name in the alert above) to see why its container was terminated.',
    fix: 'kubectl set resources deployment checkout-api -n storefront --limits=memory=512Mi',
    fixNudge: 'Raise the memory limit on the checkout-api deployment with kubectl set resources and a --limits=memory=… flag.',
    discovery: 'Last State:  Terminated\nReason:      OOMKilled\nMemory limit: 256Mi\nRecommendation: raise the deployment memory limit to 512Mi.',
    success: 'deployment.apps/checkout-api resource requirements updated'
  },
  {
    id: 'DEP-118', type: 'DEPLOYMENT', icon: '↻', className: 'deploy', severity: 'P1', time: 25, pos: [74, 25],
    title: 'Broken release: payments-api',
    description: 'The latest rollout is returning 5xx errors. Check rollout history and restore the last stable revision.',
    alert: 'deployment/payments-api  ns=payments  revision=9  http_5xx=38%',
    inspect: 'kubectl rollout history deployment/payments-api -n payments',
    inspectNudge: 'kubectl rollout has a subcommand that lists previous revisions of a deployment.',
    fix: 'kubectl rollout undo deployment/payments-api -n payments',
    fixNudge: 'kubectl rollout can also undo the current revision and go back to the previous one.',
    discovery: 'REVISION  CHANGE-CAUSE\n8         stable release\n9         image payments-api:2.4.0 (current)\nRecommendation: roll back revision 9.',
    success: 'deployment.apps/payments-api rolled back'
  },
  {
    id: 'SEC-091', type: 'SECURITY', icon: '⌑', className: 'security', severity: 'P1', time: 22, pos: [26, 75],
    title: 'Unauthorized cluster access',
    description: 'An overly permissive RoleBinding has appeared in the platform namespace. Find it, then remove it immediately.',
    alert: 'ns=platform  new RoleBinding grants ClusterRole/admin',
    inspect: 'kubectl get rolebinding -n platform',
    inspectNudge: 'List the RoleBindings in the platform namespace with kubectl get.',
    fix: 'kubectl delete rolebinding temp-admin -n platform',
    fixNudge: 'Delete the suspicious RoleBinding by name with kubectl delete rolebinding.',
    discovery: 'NAME          ROLE                 AGE\nreaders       Role/view            12d\ntemp-admin    ClusterRole/admin    2m\nRecommendation: delete temp-admin.',
    success: 'rolebinding.rbac.authorization.k8s.io "temp-admin" deleted'
  },
  {
    id: 'NET-207', type: 'NETWORK', icon: '⌘', className: 'network', severity: 'P2', time: 27, pos: [74, 75],
    title: 'Service traffic blocked',
    description: 'The frontend cannot reach inventory-api. Inspect NetworkPolicies, then remove the blocking policy.',
    alert: 'frontend → inventory-api  ns=storefront  connection timed out',
    inspect: 'kubectl get networkpolicy -n storefront',
    inspectNudge: 'List the NetworkPolicies in the storefront namespace with kubectl get.',
    fix: 'kubectl delete networkpolicy deny-inventory -n storefront',
    fixNudge: 'Delete the policy that selects app=inventory-api with kubectl delete networkpolicy.',
    discovery: 'NAME             POD-SELECTOR       AGE\ndefault-deny     <none>             5d\ndeny-inventory   app=inventory-api  4m\nRecommendation: delete deny-inventory.',
    success: 'networkpolicy.networking.k8s.io "deny-inventory" deleted'
  }
];

// ---------------------------------------------------------------------------
// Map layout — percentages of the map. The same data draws the racks and
// drives collision, so what you see is exactly what blocks you.
// Two rows of four identical racks; incidents sit in the gaps between them.
// ---------------------------------------------------------------------------
const RACK_W = 12, RACK_H = 14;
const racks = [];
for (const y of [18, 68]) for (const x of [8, 32, 56, 80]) racks.push([x, y, RACK_W, RACK_H]);
const PLAYER_START = { x: 50, y: 50 };
const PLAYER_RADIUS = 12;   // px — half of #player's 24px size
const PLAYER_SPEED = 230;   // px per second
const INTERACT_RANGE = 85;  // px

// Difficulty settings.
const MODES = {
  beginner: { label: 'BEGINNER', timeScale: 2, spreadAfter: () => 20, nudgeAt: 4, revealAt: 10, nudgeAfterWrong: 1, revealAfterWrong: 2 },
  advanced: { label: 'ADVANCED', timeScale: 1, spreadAfter: repeat => Math.max(5, 8 - repeat), nudgeAt: 20, revealAt: Infinity, nudgeAfterWrong: 1, revealAfterWrong: Infinity }
};

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------
const $ = s => document.querySelector(s);
const map = $('#map'), rackLayer = $('#racks'), stations = $('#stations'), player = $('#player'), prompt = $('#prompt');
const els = {
  health: $('#health'), healthBar: $('#healthBar'), score: $('#score'), clock: $('#clock'), incidentCount: $('#incidentCount'),
  modeTag: $('#modeTag'), queueTitle: $('#queueTitle'), queueInfo: $('#queueInfo'), start: $('#startButton'), intro: $('#intro'),
  terminal: $('#terminalOverlay'), close: $('#closeTerminal'), terminalType: $('#terminalType'), terminalId: $('#terminalId'),
  terminalSeverity: $('#terminalSeverity'), terminalTimer: $('#terminalTimer'), terminalTitle: $('#terminalTitle'),
  terminalDescription: $('#terminalDescription'), terminalOutput: $('#terminalOutput'), form: $('#commandForm'), command: $('#commandInput'),
  hintStep: $('#hintStep'), hintText: $('#hintText'), gameOver: $('#gameOver'), finalScore: $('#finalScore'),
  restart: $('#restartButton'), changeMode: $('#changeModeButton')
};

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let state, mode = 'beginner', held = {}, raf, last, openIncident = null, lastHintHtml = '';

function drawRacks() {
  rackLayer.innerHTML = racks.map(([x, y, w, h]) =>
    `<div class="rack" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%"></div>`).join('');
}

// ---------------------------------------------------------------------------
// Game lifecycle
// ---------------------------------------------------------------------------
function init() {
  state = { running: false, health: 100, score: 0, elapsed: 0, player: { ...PLAYER_START }, active: [], resolved: 0, spawned: 0 };
  stations.innerHTML = '';
  closeTerminal();
  render();
  updateQueue();
}

function start(selectedMode = mode) {
  mode = selectedMode;
  els.modeTag.textContent = MODES[mode].label;
  cancelAnimationFrame(raf);
  init();
  state.running = true;
  held = {};
  spawn();
  els.intro.classList.add('hidden');
  els.gameOver.classList.add('hidden');
  els.start.textContent = 'SHIFT IN PROGRESS';
  els.start.disabled = true;
  last = performance.now();
  raf = requestAnimationFrame(loop);
}

function spawn() {
  // Never stack two incidents on the same station.
  const occupied = new Set(state.active.map(i => i.id));
  const order = incidents.map((_, k) => incidents[(state.spawned + k) % incidents.length]);
  const base = order.find(b => !occupied.has(b.id));
  if (!base) return;
  const repeat = Math.floor(state.spawned / incidents.length);
  const settings = MODES[mode];
  const incident = {
    ...base, uid: `${base.id}-${state.spawned}`,
    remaining: Math.max(15, base.time - repeat * 2) * settings.timeScale,
    age: 0, spreadAfter: settings.spreadAfter(repeat), didSpread: false,
    discovered: false, hintClock: 0, wrong: 0
  };
  state.spawned++;
  state.active.push(incident);
  const node = document.createElement('div');
  node.className = `station ${incident.className} fire`;
  node.dataset.uid = incident.uid;
  node.style.left = `calc(${incident.pos[0]}% - 33px)`;
  node.style.top = `calc(${incident.pos[1]}% - 33px)`;
  node.innerHTML = `<span class="station-icon">${incident.icon}</span><span class="station-name">${incident.type}</span>`;
  stations.append(node);
  updateQueue();
}

function loop(now) {
  if (!state.running) return;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  state.elapsed += dt;
  move(dt);
  for (const i of state.active.slice()) {
    i.remaining -= dt;
    i.age += dt;
    if (!i.didSpread && i.age >= i.spreadAfter) { i.didSpread = true; spawn(); }
    if (i.remaining <= 0) fail(i);
  }
  if (openIncident) {
    openIncident.hintClock += dt;
    els.terminalTimer.textContent = `${Math.max(0, Math.ceil(openIncident.remaining))}s`;
    renderHint();
  }
  render();
  updateQueue();
  if (state.running) raf = requestAnimationFrame(loop);
}

function render() {
  els.health.textContent = state.health;
  els.healthBar.style.width = `${state.health}%`;
  els.healthBar.style.background = state.health > 45 ? '#46b878' : '#ff684d';
  els.score.textContent = String(state.score).padStart(4, '0');
  els.clock.textContent = `${String(Math.floor(state.elapsed / 60)).padStart(2, '0')}:${String(Math.floor(state.elapsed % 60)).padStart(2, '0')}`;
  els.incidentCount.textContent = state.active.length;
  player.style.left = `${state.player.x}%`;
  player.style.top = `${state.player.y}%`;
}

function updateQueue() {
  const first = state.active[0];
  els.incidentCount.textContent = state.active.length;
  if (!first) {
    els.queueTitle.textContent = 'SYSTEM NOMINAL';
    els.queueInfo.textContent = state.running ? 'All active incidents resolved. Hold the line.' : 'Awaiting the next alert.';
    return;
  }
  els.queueTitle.textContent = `${first.type} — ${first.severity}`;
  els.queueInfo.textContent = `${first.title} · ${Math.ceil(first.remaining)}s remaining`;
}

// ---------------------------------------------------------------------------
// Movement & collision (pixel space, circle vs. rectangle)
// ---------------------------------------------------------------------------
function mapSize() { return { w: map.clientWidth, h: map.clientHeight }; }

function blocked(x, y, { w, h }) {
  const px = x / 100 * w, py = y / 100 * h;
  return racks.some(([rx, ry, rw, rh]) => {
    const left = rx / 100 * w, top = ry / 100 * h, right = left + rw / 100 * w, bottom = top + rh / 100 * h;
    const cx = Math.max(left, Math.min(px, right)), cy = Math.max(top, Math.min(py, bottom));
    return Math.hypot(px - cx, py - cy) < PLAYER_RADIUS;
  });
}

function move(dt) {
  if (openIncident) return;
  const size = mapSize();
  let dx = (held.d ? 1 : 0) - (held.a ? 1 : 0), dy = (held.s ? 1 : 0) - (held.w ? 1 : 0);
  if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }
  const stepX = dx * PLAYER_SPEED * dt / size.w * 100, stepY = dy * PLAYER_SPEED * dt / size.h * 100;
  const padX = PLAYER_RADIUS / size.w * 100, padY = PLAYER_RADIUS / size.h * 100;
  const nextX = Math.max(padX, Math.min(100 - padX, state.player.x + stepX));
  const nextY = Math.max(padY, Math.min(100 - padY, state.player.y + stepY));
  if (!blocked(nextX, state.player.y, size)) state.player.x = nextX;
  if (!blocked(state.player.x, nextY, size)) state.player.y = nextY;
  checkNearby(size);
}

function checkNearby({ w, h } = mapSize()) {
  let near = null, min = INTERACT_RANGE;
  for (const i of state.active) {
    const d = Math.hypot((state.player.x - i.pos[0]) / 100 * w, (state.player.y - i.pos[1]) / 100 * h);
    if (d < min) { min = d; near = i; }
  }
  if (near) {
    prompt.style.display = 'block';
    prompt.style.left = `${near.pos[0]}%`;
    prompt.style.top = `calc(${near.pos[1]}% - 75px)`;
    prompt.dataset.uid = near.uid;
  } else prompt.style.display = 'none';
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------
function openNearby() {
  const uid = prompt.dataset.uid;
  if (!uid || prompt.style.display === 'none' || !state.running) return;
  openIncident = state.active.find(i => i.uid === uid);
  if (!openIncident) return;
  const i = openIncident;
  els.terminalType.textContent = i.type;
  els.terminalId.textContent = '#' + i.id;
  els.terminalSeverity.textContent = i.severity;
  els.terminalTitle.textContent = i.title;
  els.terminalDescription.textContent = i.description;
  els.terminalTimer.textContent = `${Math.ceil(i.remaining)}s`;
  els.terminalOutput.innerHTML = `<span class="muted">$ connected to prod-cluster</span>\n<span class="warn">ALERT</span> ${esc(i.alert)}` +
    (i.discovered ? `\n\n<span class="ok">✓ investigation complete</span>\n${esc(i.discovery)}` : '');
  els.command.value = '';
  lastHintHtml = '';
  renderHint();
  els.terminal.classList.remove('hidden');
  setTimeout(() => els.command.focus(), 0);
}

function closeTerminal() {
  els.terminal.classList.add('hidden');
  openIncident = null;
  held = {};
}

function renderHint() {
  const i = openIncident;
  if (!i) return;
  const s = MODES[mode];
  const fixing = i.discovered;
  const nudge = fixing ? i.fixNudge : i.inspectNudge;
  const cmd = fixing ? i.fix : i.inspect;
  const showNudge = i.hintClock >= s.nudgeAt || i.wrong >= s.nudgeAfterWrong;
  const showCmd = i.hintClock >= s.revealAt || i.wrong >= s.revealAfterWrong;
  const lines = [fixing ? 'Apply the fix the investigation pointed to.' : 'Find the cause before you change anything in production.'];
  if (showNudge) lines.push(`<span class="hint-nudge">→ ${esc(nudge)}</span>`);
  if (showCmd) lines.push(`Type this: <code>${esc(cmd)}</code>`);
  else if (mode === 'beginner') lines.push(`<span class="muted">Full command revealed in ${Math.ceil(s.revealAt - i.hintClock)}s…</span>`);
  else if (!showNudge) lines.push(`<span class="muted">A hint unlocks after a wrong command or ${Math.ceil(s.nudgeAt - i.hintClock)}s.</span>`);
  const html = lines.join('<br>');
  if (html !== lastHintHtml) {
    els.hintStep.textContent = `${MODES[mode].label} · STEP ${fixing ? '2/2 · REMEDIATE' : '1/2 · INVESTIGATE'}`;
    els.hintText.innerHTML = html;
    lastHintHtml = html;
  }
}

// Normalise a kubectl command so equivalent spellings match:
// namespace flag position/style, resource aliases/plurals, and type/name vs. "type name".
const ALIASES = { deploy: 'deployment', deployments: 'deployment', po: 'pod', pods: 'pod', rolebindings: 'rolebinding', netpol: 'networkpolicy', networkpolicies: 'networkpolicy' };
function normalize(cmd) {
  const tokens = cmd.trim().split(/\s+/);
  let ns = '';
  const out = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t === '-n' || t === '--namespace') { ns = tokens[++k] || ''; continue; }
    if (t.startsWith('--namespace=')) { ns = t.slice(12); continue; }
    for (const part of t.includes('/') && !t.startsWith('-') ? t.split('/') : [t]) out.push(ALIASES[part] || part);
  }
  return `${out.join(' ')} @ns=${ns}`;
}

function command(v) {
  const i = openIncident;
  if (!i || !v.trim()) return;
  const typed = normalize(v);
  let output = `<span class="warn">ALERT</span> ${esc(i.alert)}\n<span class="muted">$ ${esc(v.trim())}</span>\n`;
  if (typed === normalize(i.inspect)) {
    if (!i.discovered) { i.discovered = true; i.hintClock = 0; i.wrong = 0; }
    output += `<span class="ok">✓ investigation complete</span>\n${esc(i.discovery)}`;
  } else if (typed === normalize(i.fix) && i.discovered) {
    output += `<span class="ok">✓ ${esc(i.success)}</span>\n\nINCIDENT RESOLVED — +10 SCORE`;
    els.terminalOutput.innerHTML = output;
    setTimeout(() => resolve(i), 650);
    return;
  } else if (typed === normalize(i.fix)) {
    output += '<span class="warn">! Inspect the resource before changing production.</span>';
  } else {
    i.wrong++;
    output += '<span class="error">error: command did not resolve this incident</span>';
  }
  els.terminalOutput.innerHTML = output;
  els.terminalOutput.scrollTop = els.terminalOutput.scrollHeight;
  renderHint();
}

function resolve(i) {
  if (!state.active.includes(i)) return;
  removeIncident(i);
  state.score += 10;
  state.resolved++;
  if (state.active.length === 0) setTimeout(() => state.running && state.active.length === 0 && spawn(), 700);
  updateQueue();
  render();
}

function fail(i) {
  removeIncident(i);
  state.health = Math.max(0, state.health - 10);
  if (state.health === 0) {
    state.running = false;
    cancelAnimationFrame(raf);
    els.finalScore.textContent = String(state.score).padStart(4, '0');
    els.gameOver.classList.remove('hidden');
    els.start.textContent = 'START SHIFT';
    els.start.disabled = false;
  } else if (state.active.length === 0) spawn();
  updateQueue();
}

function removeIncident(i) {
  state.active = state.active.filter(x => x.uid !== i.uid);
  stations.querySelector(`[data-uid="${i.uid}"]`)?.remove();
  if (openIncident?.uid === i.uid) closeTerminal();
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
document.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'escape') { closeTerminal(); return; }
  // While the console is open (or any text field is focused) keys belong to the text field.
  if (openIncident || e.target.closest?.('input,textarea')) { held = {}; return; }
  if (['w', 'a', 's', 'd'].includes(k)) { held[k] = true; e.preventDefault(); }
  if (k === 'e' && !e.repeat) { e.preventDefault(); openNearby(); }
});
document.addEventListener('keyup', e => { held[e.key.toLowerCase()] = false; });
window.addEventListener('blur', () => { held = {}; });
els.form.addEventListener('submit', e => { e.preventDefault(); command(els.command.value); els.command.value = ''; });
els.close.addEventListener('click', closeTerminal);
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => start(b.dataset.mode)));
els.start.addEventListener('click', () => start());
els.restart.addEventListener('click', () => start());
els.changeMode.addEventListener('click', () => { els.gameOver.classList.add('hidden'); els.intro.classList.remove('hidden'); });

drawRacks();
init();
