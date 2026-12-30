'use strict'

/**
 * The dashboard page (dashboard.js serves it). Self-contained: no fonts or
 * scripts from elsewhere. It asks api/status every 2 s and sends buttons
 * as JSON POSTs to api/<action>.
 */
function page() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Troparcel</title>
<style>
  :root {
    --bg: #f3f4f6; --surface: #ffffff; --fg: #1d2127; --muted: #5b6370; --rule: #d8dce2;
    --accent: #2f5d8a; --ok: #2e7d4f; --warn: #a35c00; --bad: #b3261e; --code: #e9ecf1;
    --body: system-ui, -apple-system, "Segoe UI", sans-serif;
    --mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #121417; --surface: #1a1d22; --fg: #e8e9eb; --muted: #9aa1ab; --rule: #2c3138;
      --accent: #86acd6; --ok: #6fc28f; --warn: #e3a54f; --bad: #f08c84; --code: #20242a; color-scheme: dark; }
  }
  * { box-sizing: border-box }
  [hidden] { display: none !important }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.55 var(--body); padding: 32px 16px 64px; }
  main { max-width: 46rem; margin: 0 auto; display: grid; gap: 18px; }
  header h1 { font-size: 1.6rem; margin: 0 0 4px; }
  .state { display: flex; align-items: center; gap: 10px; font-size: 1.05rem; font-weight: 600; }
  .dot { width: 11px; height: 11px; border-radius: 50%; background: var(--muted); flex: none }
  .dot.ok { background: var(--ok) } .dot.warn { background: var(--warn) } .dot.bad { background: var(--bad) }
  .sub { color: var(--muted); margin: 2px 0 0 21px; }
  section { background: var(--surface); border: 1px solid var(--rule); border-radius: 8px; padding: 16px 18px; min-width: 0; }
  section h2 { font-size: 0.78rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); margin: 0 0 10px; }
  section.attention { border-color: var(--warn); }
  p { margin: 0 0 8px } p:last-child { margin: 0 }
  ul { margin: 0; padding-left: 1.1rem; display: grid; gap: 4px }
  .feed { list-style: none; padding: 0; gap: 6px }
  .feed li { display: flex; gap: 12px } .feed time { color: var(--muted); min-width: 4.5rem; font-variant-numeric: tabular-nums }
  .conflict { border-top: 1px solid var(--rule); padding-top: 10px; margin-top: 10px; display: grid; gap: 6px }
  .conflict:first-of-type { border-top: 0; padding-top: 0; margin-top: 0 }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px }
  @media (max-width: 520px) { .pair { grid-template-columns: 1fr } }
  .value { background: var(--code); border-radius: 6px; padding: 8px 10px; overflow-wrap: anywhere }
  .value b { display: block; font-size: 0.75rem; color: var(--muted); font-weight: 600; margin-bottom: 2px }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center }
  button { font: 600 0.9rem var(--body); border: 1px solid var(--rule); background: var(--surface); color: var(--fg);
    border-radius: 6px; padding: 7px 12px; cursor: pointer }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--bg) }
  button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
  button:disabled { opacity: 0.6; cursor: default }
  .code { font: 0.88rem var(--mono); background: var(--code); border-radius: 6px; padding: 9px 11px; overflow-x: auto;
    white-space: nowrap; flex: 1; min-width: 0 }
  label { display: grid; gap: 4px; font-weight: 600 } label span { font-weight: 400; color: var(--muted); font-size: 0.88rem }
  input, select { font: 0.95rem var(--body); padding: 8px 10px; border-radius: 6px; border: 1px solid var(--rule);
    background: var(--bg); color: var(--fg); width: 100% }
  form { display: grid; gap: 12px }
  fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; min-width: 0 }
  legend { font-weight: 600; padding: 0; margin-bottom: 4px }
  label.choice { display: flex; gap: 10px; align-items: flex-start }
  label.choice input { width: auto; margin: 4px 0 0; flex: none }
  label.choice span { display: block }
  .or { color: var(--muted); text-align: center; margin: 4px 0 }
  .toast { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); background: var(--fg); color: var(--bg);
    padding: 9px 14px; border-radius: 6px; font-weight: 600 }
  .muted { color: var(--muted) }
  footer { color: var(--muted); font-size: 0.85rem; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap }
</style>
</head>
<body>
<main id="app"><p class="muted">Loading…</p></main>
<div class="toast" id="toast" hidden></div>
<script>
const $ = (t, a = {}, ...kids) => {
  const el = document.createElement(t)
  for (const [k, v] of Object.entries(a)) {
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid))
  return el
}
const ago = at => {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 10) return 'just now'
  if (s < 60) return s + ' s ago'
  if (s < 3600) return Math.round(s / 60) + ' min ago'
  if (s < 172800) return Math.round(s / 3600) + ' h ago'
  return Math.round(s / 86400) + ' days ago'
}
const field = uri => {
  const name = String(uri).split(/[\\/#]/).pop()
  return name.charAt(0).toUpperCase() + name.slice(1)
}
let busy = false
let typing = false
function toast(text) {
  const t = document.getElementById('toast')
  t.textContent = text; t.hidden = false
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true }, 3200)
}
async function act(name, input = {}) {
  busy = true
  try {
    const res = await fetch('api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
    const body = await res.json()
    toast(body.ok ? (body.message || 'Done') : (body.error || 'That did not work'))
  } catch {
    toast('Troparcel did not answer. Is Tropy still open?')
  } finally {
    busy = false
    refresh()
  }
}
function stateOf(s) {
  if (!s.configured) return ['', 'Not set up yet', 'Choose your name, then join your group or start a new room.']
  if (!s.engine) return ['warn', 'Starting…', s.problems[0] ? s.problems[0].text : 'Waiting for the project to load.']
  const e = s.engine
  if (e.state === 'connected') return ['ok', 'In sync', 'Room “' + e.room + '” in a shared folder, last synced ' + ago(new Date(e.lastSync).getTime()) + '.']
  if (e.state === 'connecting') return ['warn', 'Starting…', 'Room “' + e.room + '”. Waiting for the project to load.']
  return ['bad', 'Offline: working on this computer only', 'Your changes are kept and shared once Troparcel can reach the shared folder again.']
}
function setup(s) {
  const name = $('input', { id: 'name', placeholder: 'e.g. Ada L.', value: s.options.userId || '', oninput: () => { typing = true } })
  const conn = $('input', { id: 'conn', placeholder: 'e.g. troparcel://folder/tropy-letters', value: s.options.connection || '', oninput: () => { typing = true } })
  const kids = [
    $('h2', {}, 'Your name'),
    $('label', {}, $('span', {}, 'How others see your work. Use one nobody else in the group uses.'), name),
    $('h2', { style: 'margin-top:18px' }, 'Join a group'),
    $('form', { onsubmit: e => { e.preventDefault(); typing = false; act('setup', { connection: conn.value.trim(), userId: name.value.trim() }) } },
      $('label', {}, $('span', {}, 'Paste the invite someone in your group sent you.'), conn),
      $('div', { class: 'row' }, $('button', { class: 'primary', type: 'submit' }, 'Join')))
  ]
  const roots = s.syncRoots
  const OTHER = 'other'
  const touch = () => { typing = true }
  const root = $('select', { id: 'root', onchange: () => { touch(); elsewhere.hidden = root.value !== OTHER } },
    roots.map(([label, p]) => $('option', { value: p }, label + ' (' + p + ')')),
    $('option', { value: OTHER }, 'Another folder…'))
  const where = $('input', { id: 'where', placeholder: 'e.g. /mnt/share/research', oninput: touch })
  const elsewhere = $('label', { hidden: roots.length > 0 }, 'Folder', $('span', {}, 'Its full path on this computer: a network share, or a sync folder Troparcel did not find.'), where)
  const room = $('input', { id: 'room', placeholder: 'e.g. tropy-letters', oninput: touch })
  const kind = (value, title, hint, checked) => $('label', { class: 'choice' },
    $('input', { type: 'radio', name: 'kind', value, checked, onchange: touch }),
    $('div', {}, title, $('span', {}, hint)))
  const encrypt = $('input', { type: 'checkbox', id: 'encrypt', onchange: touch })
  kids.push($('p', { class: 'or' }, 'or'), $('h2', {}, 'Start a new room'),
    $('form', { onsubmit: e => {
      e.preventDefault(); typing = false
      const other = root.value === OTHER
      const picked = document.querySelector('input[name=kind]:checked')
      act('create-room', {
        root: other ? null : root.value, path: other ? where.value.trim() : null,
        room: room.value.trim(), userId: name.value.trim(),
        photos: !!picked && picked.value === 'project', encrypt: encrypt.checked
      })
    } },
      $('label', {}, 'In', $('span', {}, 'A folder your sync app keeps the same on every computer.'), root),
      elsewhere,
      $('label', {}, 'Room name', $('span', {}, 'Troparcel makes a folder of this name there. Then share it with your group in that app.'), room),
      $('fieldset', {}, $('legend', {}, 'Photos'),
        kind('notes', 'Shared notes', 'Photos stay on each computer, and everyone imports the same files. Choose this when your photos may not be copied.', true),
        kind('project', 'Project room', 'Photos travel with the room, so a newcomer can start from an empty project.', false)),
      $('label', { class: 'choice' }, encrypt,
        $('div', {}, 'Private', $('span', {}, 'Encrypt everything, photos too, on this computer before it reaches the folder. Only people with the invite can read it.'))),
      $('div', { class: 'row' }, $('button', { class: 'primary', type: 'submit' }, 'Start the room'))))
  return $('section', {}, kids)
}
function attention(e) {
  const parts = []
  for (const c of e.conflicts) {
    parts.push($('div', { class: 'conflict' },
      $('p', {}, $('b', {}, field(c.field)), ' on ', $('b', {}, c.title), ': you and ' + (c.remoteAuthor || 'a collaborator') + ' changed it at the same time.'),
      $('div', { class: 'pair' },
        $('div', { class: 'value' }, $('b', {}, 'Yours'), c.localValue || '(empty)'),
        $('div', { class: 'value' }, $('b', {}, (c.remoteAuthor || 'Theirs') + '’s'), c.remoteValue || '(empty)')),
      $('div', { class: 'row' },
        $('button', { onclick: () => act('resolve', { key: c.key, choice: 'theirs' }) }, 'Use theirs'),
        $('button', { onclick: () => act('resolve', { key: c.key, choice: 'mine' }) }, 'Keep mine'))))
  }
  if (e.unmatched.count) {
    const n = e.unmatched.count
    parts.push($('div', { class: 'conflict' },
      $('p', {}, $('b', {}, n + (n === 1 ? ' item' : ' items')), ' from the group ' + (n === 1 ? 'has' : 'have') + ' no match in your project.'),
      $('p', { class: 'muted' }, 'Troparcel matches items by their photo files. Your copies of these photos differ from your collaborators’: re-saved, converted, or imported with other settings. Import the original files, or ask the group to switch to a project room, where the photos travel too.'),
      e.unmatched.examples.length ? $('ul', {}, e.unmatched.examples.map(x => $('li', {}, (x.title || 'An untitled item') + ' (from ' + x.from + ')'))) : null))
  }
  if (e.regrouped.count) {
    const n = e.regrouped.count
    parts.push($('div', { class: 'conflict' },
      $('p', {}, $('b', {}, n + (n === 1 ? ' item' : ' items')), (n === 1 ? ' is' : ' are') + ' split or merged differently in a collaborator’s project.'),
      $('p', { class: 'muted' }, 'Fields, tags and lists of these items wait until you both group the photos the same way. Notes still travel.'),
      $('ul', {}, e.regrouped.examples.map(x => $('li', {}, x.title + ' (grouped differently by ' + x.people.join(', ') + ')'))),
      n > e.regrouped.examples.length ? $('p', { class: 'muted' }, 'And ' + (n - e.regrouped.examples.length) + ' more.') : null))
  }
  for (const p of e.problems.slice(0, 3)) {
    parts.push($('div', { class: 'conflict' }, $('p', {}, p.text + (p.count > 1 ? ' (' + p.count + ' times)' : '')), $('p', { class: 'muted' }, ago(p.at))))
  }
  if (!parts.length) return null
  return $('section', { class: 'attention' }, $('h2', {}, 'Needs your attention'), parts)
}
function render(s) {
  const app = document.getElementById('app')
  if (typing && app.querySelector('input:focus')) return
  const [cls, title, sub] = stateOf(s)
  const kids = [$('header', {}, $('h1', {}, 'Troparcel'),
    $('div', { class: 'state' }, $('span', { class: 'dot ' + cls }), title), $('p', { class: 'sub' }, sub))]
  if (!s.configured) kids.push(setup(s))
  const e = s.engine
  if (e) {
    kids.push($('section', {}, $('h2', {}, 'People'),
      e.members.length
        ? $('ul', { class: 'feed' }, e.members.map(m => $('li', {}, $('time', {}, m.at ? ago(m.at) : ''), $('span', {}, m.name + ' last shared'))))
        : $('p', {}, 'Nobody else has shared anything here yet.')))
    const need = attention(e)
    if (need) kids.push(need)
    if (e.toMake) kids.push($('section', {}, $('h2', {}, 'Still arriving'),
      $('p', {}, e.toMake + (e.toMake === 1 ? ' region that a collaborator marked is' : ' regions that collaborators marked are') + ' still to be added to this project, with the notes on ' + (e.toMake === 1 ? 'it' : 'them') + '. You can go on working.')))
    if (e.photosWaiting) kids.push($('section', {}, $('h2', {}, 'Photos on their way'),
      $('p', {}, e.photosWaiting + (e.photosWaiting === 1 ? ' item waits' : ' items wait') + ' for photos a collaborator has not finished uploading.')))
    kids.push($('section', {}, $('h2', {}, 'Recent'),
      e.recent.length
        ? $('ul', { class: 'feed' }, e.recent.slice(0, 12).map(r => $('li', {}, $('time', {}, ago(r.at)), $('span', {}, r.text))))
        : $('p', { class: 'muted' }, 'Nothing has arrived yet in this session.')))
  }
  if (s.invite) {
    const code = $('div', { class: 'code', id: 'invite' }, s.invite.text)
    kids.push($('section', {}, $('h2', {}, 'Invite someone'),
      $('p', {}, s.invite.how),
      $('div', { class: 'row' }, code, $('button', { onclick: () => copy(s.invite.text) }, 'Copy'))))
  }
  if (e && e.syncMode !== 'auto') {
    kids.push($('section', {}, $('h2', {}, 'Sync by hand'),
      $('p', { class: 'muted' }, 'Mode is “' + e.syncMode + '”: changes move only when you say.'),
      $('div', { class: 'row' },
        e.syncMode !== 'pull' ? $('button', { onclick: () => act('share') }, 'Share my changes now') : null,
        e.syncMode !== 'push' ? $('button', { onclick: () => act('receive') }, 'Receive changes now') : null)))
  }
  kids.push($('footer', {}, $('span', {}, 'Troparcel ' + s.version), $('span', {}, 'This page is only on your computer.')))
  app.replaceChildren(...kids)
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied') } catch {
    const r = document.createRange(); r.selectNodeContents(document.getElementById('invite'))
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast('Selected: press Ctrl+C')
  }
}
async function refresh() {
  if (busy) return
  try {
    const res = await fetch('api/status', { cache: 'no-store' })
    render(await res.json())
  } catch {
    document.getElementById('app').replaceChildren($('header', {}, $('h1', {}, 'Troparcel'),
      $('div', { class: 'state' }, $('span', { class: 'dot bad' }), 'Tropy is closed'),
      $('p', { class: 'sub' }, 'This page shows Troparcel while Tropy is open. Open Tropy, then reload.')))
  }
}
refresh()
setInterval(refresh, 2000)
</script>
</body>
</html>`
}

module.exports = { page }
