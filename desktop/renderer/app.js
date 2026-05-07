'use strict'

// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  token:           null,
  username:        null,
  serverUrl:       'http://localhost',
  tokenExp:        0,      // Unix ms (token expiry)
  extensionsUsed:  0,
  staged:          [],     // { id, path, name, size, tags }
  queue:           [],     // { id, path, name, docId, status, statusEl }
  uploading:       false,
}

const WARNING_BEFORE_MS  = 5 * 60 * 1000   // show modal 5 min before expiry
const MAX_EXTENSIONS     = 4
const EXTENSION_MIN      = 15
const SESSION_TICK_MS    = 10_000           // check every 10 s
let   _sessionTimer      = null

const POLL_INTERVAL_MS  = 5_000   // poll document status every 5 s
const MAX_POLL_ATTEMPTS = 72      // give up after ~6 min

let nextId = 0

// ─── Helpers ──────────────────────────────────────────────────────────────────
function $(id) { return document.getElementById(id) }

function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => s.classList.add('hidden'))
  $('screen-' + name).classList.remove('hidden')
}

function fileIcon(name) {
  const ext = (name.split('.').pop() || '').toLowerCase()
  return ({
    pdf:'📄', docx:'📝', doc:'📝', xlsx:'📊', xls:'📊',
    pptx:'📑', ppt:'📑', txt:'📃', md:'📃', csv:'📊',
    png:'🖼️', jpg:'🖼️', jpeg:'🖼️', tiff:'🖼️', bmp:'🖼️',
    json:'🗃️', html:'🌐', epub:'📖', odt:'📝', rtf:'📝',
    eml:'📧', msg:'📧',
  })[ext] || '📄'
}

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

// ─── Login ────────────────────────────────────────────────────────────────────
async function doLogin() {
  const serverUrl = $('in-server').value.trim().replace(/\/$/, '') || 'http://localhost'
  const username  = $('in-user').value.trim()
  const password  = $('in-pass').value
  if (!username || !password) { showLoginError('Username and password are required.'); return }

  const btn = $('btn-login')
  btn.disabled = true
  btn.textContent = 'Signing in…'
  $('login-error').classList.add('hidden')

  const result = await window.api.login({ serverUrl, username, password })
  if (result.ok) {
    state.token          = result.token
    state.username       = username
    state.serverUrl      = serverUrl
    state.tokenExp       = (result.exp || 0) * 1000   // convert to ms
    state.extensionsUsed = 0
    await loadDivisions()
    showUploadScreen()
    startSessionTimer()
  } else {
    showLoginError(result.error || 'Login failed.')
    btn.disabled = false
    btn.textContent = 'Sign In'
  }
}

function showLoginError(msg) {
  const el = $('login-error')
  el.textContent = msg
  el.classList.remove('hidden')
}

$('in-pass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin() })
$('in-user').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin() })

// ─── Upload screen ────────────────────────────────────────────────────────────
function showUploadScreen() {
  $('lbl-user').textContent = state.username
  showScreen('upload')
}

async function doLogout() {
  stopSessionTimer()
  hideSessionModal()
  await window.api.logout({ serverUrl: state.serverUrl, token: state.token })
  _resetAppState()
  showScreen('login')
  const btn = $('btn-login')
  btn.disabled = false
  btn.textContent = 'Sign In'
}

async function forceLogout() {
  stopSessionTimer()
  hideSessionModal()
  await window.api.logout({ serverUrl: state.serverUrl, token: state.token })
  _resetAppState()
  showScreen('login')
  const btn = $('btn-login')
  btn.disabled = false
  btn.textContent = 'Sign In'
  showLoginError('Your session has ended. Please sign in again.')
}

function _resetAppState() {
  state.queue.forEach(i => { if (i._pollTimer) clearInterval(i._pollTimer) })
  state.queue          = []
  state.staged         = []
  state.token          = null
  state.username       = null
  state.tokenExp       = 0
  state.extensionsUsed = 0
  state.uploading      = false
  $('staged-list').innerHTML = '<div class="staged-empty" id="staged-empty">No files selected yet.</div>'
  $('queue').innerHTML = ''
  $('queue-section').style.display = 'none'
  $('lbl-summary').textContent = ''
  $('btn-clear-staged').style.display = 'none'
  resetDropdowns()
  updateUploadButton()
}

// ─── Division / Category / Sub-category ───────────────────────────────────────
async function loadDivisions() {
  const result = await window.api.getDivisions({ serverUrl: state.serverUrl, token: state.token })
  const sel = $('sel-division')
  sel.innerHTML = '<option value="">Select division…</option>'
  if (result.ok && result.data.length) {
    result.data.forEach(d => {
      const o = document.createElement('option')
      o.value = d.id
      o.textContent = d.name
      sel.appendChild(o)
    })
  }
}

async function onDivisionChange() {
  const divId = $('sel-division').value
  const catSel = $('sel-category')
  catSel.innerHTML = '<option value="">Select category…</option>'
  catSel.disabled = true
  $('grp-subcategory').style.display = 'none'
  $('sel-subcategory').innerHTML = '<option value="">Select sub-category…</option>'

  if (!divId) return

  const result = await window.api.getCategories({ serverUrl: state.serverUrl, token: state.token, divisionId: divId })
  if (result.ok && result.data.length) {
    result.data.forEach(c => {
      const o = document.createElement('option')
      o.value = c.id
      o.textContent = c.name
      catSel.appendChild(o)
    })
    catSel.disabled = false
  }
}

async function onCategoryChange() {
  const catId = $('sel-category').value
  const subSel = $('sel-subcategory')
  const grp    = $('grp-subcategory')
  subSel.innerHTML = '<option value="">Select sub-category…</option>'
  grp.style.display = 'none'

  if (!catId) return

  const result = await window.api.getSubcategories({ serverUrl: state.serverUrl, token: state.token, categoryId: catId })
  if (result.ok && result.data.length) {
    result.data.forEach(s => {
      const o = document.createElement('option')
      o.value = s.id
      o.textContent = s.name
      subSel.appendChild(o)
    })
    grp.style.display = 'block'
  }
}

function resetDropdowns() {
  $('sel-division').innerHTML  = '<option value="">Select division…</option>'
  $('sel-category').innerHTML  = '<option value="">Select category…</option>'
  $('sel-category').disabled   = true
  $('sel-subcategory').innerHTML = '<option value="">Select sub-category…</option>'
  $('grp-subcategory').style.display = 'none'
  $('sel-doctype').value = ''
}

// ─── File picking ─────────────────────────────────────────────────────────────
async function browseFiles() {
  const files = await window.api.openFileDialog()
  if (!files || !files.length) return
  files.forEach(f => addToStaged(f.path, f.name, 0))
  updateUploadButton()
}

function onDragOver(e) { e.preventDefault(); $('drop-zone').classList.add('drag-over') }
function onDragLeave()  { $('drop-zone').classList.remove('drag-over') }
function onDrop(e) {
  e.preventDefault()
  $('drop-zone').classList.remove('drag-over')
  Array.from(e.dataTransfer.files).forEach(f => addToStaged(f.path, f.name, f.size))
  updateUploadButton()
}

// ─── Staged list ──────────────────────────────────────────────────────────────
function addToStaged(filePath, fileName, fileSize) {
  const id = ++nextId
  const item = { id, path: filePath, name: fileName, size: fileSize, tags: '' }
  state.staged.push(item)

  const empty = $('staged-empty')
  if (empty) empty.remove()

  const el = document.createElement('div')
  el.className = 'staged-item'
  el.id = `si-${id}`
  el.innerHTML = `
    <div class="staged-row1">
      <span class="staged-icon">${fileIcon(fileName)}</span>
      <span class="staged-name" title="${fileName}">${fileName}</span>
      ${fileSize ? `<span class="staged-size">${fmtSize(fileSize)}</span>` : ''}
      <button class="staged-remove" onclick="removeStaged(${id})" title="Remove">✕</button>
    </div>
    <input class="staged-tags" type="text" placeholder="Tags (comma separated, optional)"
           oninput="updateStagedTags(${id}, this.value)" />
  `
  $('staged-list').appendChild(el)
  $('btn-clear-staged').style.display = 'inline-block'
  updateUploadButton()
}

function removeStaged(id) {
  const idx = state.staged.findIndex(i => i.id === id)
  if (idx !== -1) state.staged.splice(idx, 1)
  const el = $(`si-${id}`)
  if (el) el.remove()
  if (state.staged.length === 0) {
    $('staged-list').innerHTML = '<div class="staged-empty" id="staged-empty">No files selected yet.</div>'
    $('btn-clear-staged').style.display = 'none'
  }
  updateUploadButton()
}

function clearStaged() {
  state.staged = []
  $('staged-list').innerHTML = '<div class="staged-empty" id="staged-empty">No files selected yet.</div>'
  $('btn-clear-staged').style.display = 'none'
  updateUploadButton()
}

function updateStagedTags(id, value) {
  const item = state.staged.find(i => i.id === id)
  if (item) item.tags = value
}

function updateUploadButton() {
  const btn = $('btn-upload')
  const count = state.staged.length
  btn.disabled = count === 0
  btn.textContent = count > 0 ? `Upload ${count} File${count > 1 ? 's' : ''}` : 'Upload Files'
}

// ─── Upload ───────────────────────────────────────────────────────────────────
async function startUpload() {
  if (state.staged.length === 0) return

  const division_id    = $('sel-division').value
  const category_id    = $('sel-category').value
  const subcategory_id = $('sel-subcategory').value
  const doc_type       = $('sel-doctype').value

  // Move staged → queue
  const toUpload = [...state.staged]
  clearStaged()

  toUpload.forEach(staged => {
    const qItem = {
      id: staged.id, path: staged.path, name: staged.name,
      tags: staged.tags, division_id, category_id, subcategory_id, doc_type,
      docId: null, status: 'waiting', statusEl: null,
    }
    state.queue.push(qItem)
    addQueueRow(qItem)
  })

  showQueueSection()
  updateSummary()

  if (!state.uploading) {
    state.uploading = true
    processQueue()
  }
}

function addQueueRow(item) {
  const row = document.createElement('div')
  row.className = 'queue-item'
  row.id = `qi-${item.id}`
  row.innerHTML = `
    <span class="qi-icon">${fileIcon(item.name)}</span>
    <span class="qi-name" title="${item.name}">${item.name}</span>
    <span class="qi-status waiting" id="qs-${item.id}">Waiting</span>
    <span class="qi-action" id="qa-${item.id}"></span>
  `
  $('queue').appendChild(row)
  item.statusEl = $(`qs-${item.id}`)
}

function showQueueSection() {
  $('queue-section').style.display = 'flex'
}

async function processQueue() {
  while (true) {
    const item = state.queue.find(i => i.status === 'waiting')
    if (!item) break
    await uploadOne(item)
  }
  state.uploading = false
}

async function uploadOne(item) {
  setStatus(item, 'uploading', 'Uploading…')

  const result = await window.api.uploadFile({
    serverUrl:    state.serverUrl,
    token:        state.token,
    filePath:     item.path,
    fileName:     item.name,
    tags:         item.tags,
    divisionId:   item.division_id,
    categoryId:   item.category_id,
    subcategoryId:item.subcategory_id,
    docType:      item.doc_type,
  })

  if (result.ok) {
    item.docId = result.docId
    setStatus(item, 'processing', 'Processing…')
    startPolling(item)
  } else {
    if ((result.error || '').includes('401') || result.status === 401) {
      forceLogout(); return
    }
    setStatus(item, 'failed', 'Failed')
    setActionButton(item, true)
    console.error('[upload]', item.name, result.error)
  }
}

async function startPolling(item) {
  if (item._pollTimer) clearInterval(item._pollTimer)
  let attempts = 0
  item._pollTimer = setInterval(async () => {
    attempts++
    if (attempts > MAX_POLL_ATTEMPTS) {
      clearInterval(item._pollTimer)
      item._pollTimer = null
      setStatus(item, 'failed', 'Timeout')
      setActionButton(item, true)
      return
    }

    const result = await window.api.getDocStatus({
      serverUrl: state.serverUrl,
      token: state.token,
      docId: item.docId,
    })

    if (!result.ok) {
      if (result.status === 401) { forceLogout(); clearInterval(item._pollTimer); return }
      return  // transient error — retry next tick
    }

    const doc = result.data
    if (doc.is_indexed) {
      clearInterval(item._pollTimer)
      item._pollTimer = null
      setStatus(item, 'indexed', 'Indexed ✓')
      setActionButton(item, false)
    } else if (doc.index_status === 'failed' || doc.index_status === 'error') {
      clearInterval(item._pollTimer)
      item._pollTimer = null
      setStatus(item, 'failed', 'Failed')
      setActionButton(item, true)
    } else {
      const raw = doc.index_status || 'processing'
      const label = raw.charAt(0).toUpperCase() + raw.slice(1) + '…'
      setStatus(item, 'processing', label)
      setActionButton(item, false)
    }
  }, POLL_INTERVAL_MS)
}

function setActionButton(item, show) {
  const el = $(`qa-${item.id}`)
  if (!el) return
  el.innerHTML = show
    ? `<button class="btn-reindex" onclick="doReindex(${item.id})">↺ Reindex</button>`
    : ''
}

async function doReindex(id) {
  const item = state.queue.find(i => i.id === id)
  if (!item || !item.docId) return

  const actionEl = $(`qa-${item.id}`)
  if (actionEl) actionEl.innerHTML = '<span style="font-size:11px;color:var(--muted)">Requesting…</span>'

  const result = await window.api.reindexDocument({
    serverUrl: state.serverUrl,
    token: state.token,
    docId: item.docId,
  })

  if (result.ok) {
    setStatus(item, 'processing', 'Processing…')
    setActionButton(item, false)
    startPolling(item)
  } else {
    setActionButton(item, true)
  }
}

function setStatus(item, cls, label) {
  item.status = cls
  if (!item.statusEl) return
  const all = ['waiting','uploading','processing','indexed','failed']
  all.forEach(c => item.statusEl.classList.remove(c))
  item.statusEl.classList.add(cls)
  item.statusEl.textContent = label
  updateSummary()
}


function clearDone() {
  state.queue
    .filter(i => i.status === 'indexed' || i.status === 'failed')
    .forEach(i => {
      if (i._pollTimer) { clearInterval(i._pollTimer); i._pollTimer = null }
      const el = $(`qi-${i.id}`); if (el) el.remove()
    })
  state.queue = state.queue.filter(i => i.status !== 'indexed' && i.status !== 'failed')
  if (state.queue.length === 0) $('queue-section').style.display = 'none'
  updateSummary()
}

function updateSummary() {
  const c = { waiting:0, uploading:0, processing:0, indexed:0, failed:0 }
  state.queue.forEach(i => { if (i.status in c) c[i.status]++ })
  const parts = []
  if (c.uploading)   parts.push(`${c.uploading} uploading`)
  if (c.waiting)     parts.push(`${c.waiting} waiting`)
  if (c.processing)  parts.push(`${c.processing} processing`)
  if (c.indexed)     parts.push(`${c.indexed} indexed ✓`)
  if (c.failed)      parts.push(`${c.failed} failed`)
  $('lbl-summary').textContent = parts.join('  ·  ')
}

// ─── Session enforcement ──────────────────────────────────────────────────────
function startSessionTimer() {
  stopSessionTimer()
  _sessionTimer = setInterval(_checkSession, SESSION_TICK_MS)
  _checkSession()   // immediate first check
}

function stopSessionTimer() {
  if (_sessionTimer) { clearInterval(_sessionTimer); _sessionTimer = null }
}

function _checkSession() {
  if (!state.tokenExp) return
  const remaining = state.tokenExp - Date.now()

  // Expired
  if (remaining <= 0) {
    stopSessionTimer()
    hideSessionModal()
    forceLogout()
    return
  }

  // Within warning window — show modal
  if (remaining <= WARNING_BEFORE_MS) {
    showSessionModal(remaining)
  }
}

function showSessionModal(remaining) {
  const modal  = $('session-modal')
  const isLast = state.extensionsUsed >= MAX_EXTENSIONS - 1
  const isMax  = state.extensionsUsed >= MAX_EXTENSIONS

  modal.classList.remove('hidden')

  // Title & icon
  $('session-title').textContent = isMax
    ? 'Session Expiring — No Extensions Left'
    : isLast
      ? 'Last Extension Available'
      : 'Session Expiring Soon'

  // Countdown
  const countEl = $('session-countdown')
  countEl.textContent = _fmt(remaining)
  countEl.className   = remaining < 60_000 ? 'urgent' : ''

  // Timer bar
  const bar = $('session-timer-bar')
  const pct = Math.min((remaining / WARNING_BEFORE_MS) * 100, 100)
  bar.style.width = pct + '%'
  bar.className   = 'modal-timer-bar' + (remaining < 60_000 ? ' urgent' : '')

  // Extension note
  const note = $('session-ext-note')
  if (isMax) {
    note.textContent = 'Maximum extensions reached. Save your work and log in again.'
    note.classList.remove('hidden')
  } else if (isLast) {
    note.textContent = `This is your last extension (${MAX_EXTENSIONS - state.extensionsUsed} remaining).`
    note.classList.remove('hidden')
  } else {
    note.classList.add('hidden')
  }

  // Extend button
  const extBtn = $('btn-extend')
  extBtn.disabled    = isMax
  extBtn.textContent = `Extend +${EXTENSION_MIN} min`
  if (isMax) extBtn.style.opacity = '0.4'
  else       extBtn.style.opacity = '1'
}

function hideSessionModal() {
  $('session-modal').classList.add('hidden')
}

async function extendSession() {
  if (state.extensionsUsed >= MAX_EXTENSIONS) {
    forceLogout(); return
  }

  $('btn-extend').disabled    = true
  $('btn-extend').textContent = 'Extending…'

  const result = await window.api.extendSession({
    serverUrl: state.serverUrl,
    token:     state.token,
  })

  if (result.ok) {
    state.token          = result.token
    state.tokenExp       = (result.exp || 0) * 1000
    state.extensionsUsed = result.extensionsUsed

    hideSessionModal()
    // Restart timer with the new expiry
    startSessionTimer()
  } else {
    // 401 or max-extensions hit server-side
    stopSessionTimer()
    hideSessionModal()
    forceLogout()
  }
}

// Format ms → "m:ss"
function _fmt(ms) {
  if (ms <= 0) return '0:00'
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
