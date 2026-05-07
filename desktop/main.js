const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const axios = require('axios')
const FormData = require('form-data')

function sha512hex(str) {
  return crypto.createHash('sha512').update(str).digest('hex')
}

function _iconPath() {
  const png = path.join(__dirname, 'assets', 'icon.png')
  const ico = path.join(__dirname, 'assets', 'icon.ico')
  if (process.platform === 'win32' && fs.existsSync(ico)) return ico
  if (fs.existsSync(png)) return png
  return undefined
}

function createWindow() {
  const iconPath = _iconPath()
  const win = new BrowserWindow({
    width: 720,
    height: 700,
    minWidth: 560,
    minHeight: 500,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0f0f1a',
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
}

app.whenReady().then(createWindow)
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })

// ─── Window controls ──────────────────────────────────────────────────────────
ipcMain.on('window-minimize', () => BrowserWindow.getFocusedWindow()?.minimize())
ipcMain.on('window-maximize', () => {
  const win = BrowserWindow.getFocusedWindow()
  win?.isMaximized() ? win.unmaximize() : win?.maximize()
})
ipcMain.on('window-close', () => BrowserWindow.getFocusedWindow()?.close())

// ─── File picker ──────────────────────────────────────────────────────────────
ipcMain.handle('open-file-dialog', async () => {
  const win = BrowserWindow.getFocusedWindow()
  const result = await dialog.showOpenDialog(win, {
    title: 'Select documents to upload',
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Supported files',
        extensions: ['pdf','docx','doc','odt','rtf','txt','md','csv','json',
                     'xlsx','xls','pptx','ppt','html','epub','eml','msg',
                     'png','jpg','jpeg','tiff','bmp'],
      },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (result.canceled) return []
  return result.filePaths.map(p => ({ path: p, name: path.basename(p) }))
})

// ─── JWT helpers ─────────────────────────────────────────────────────────────
function decodeJwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    return payload.exp || 0   // Unix seconds
  } catch {
    return 0
  }
}

// ─── Auth ─────────────────────────────────────────────────────────────────────
ipcMain.handle('login', async (_e, { serverUrl, username, password }) => {
  try {
    // Backend uses OAuth2PasswordRequestForm — must be multipart/form-data
    const form = new FormData()
    form.append('username', username)
    form.append('password', sha512hex(password))
    const res = await axios.post(
      `${serverUrl}/api/auth/login`,
      form,
      { headers: form.getHeaders(), timeout: 10000 }
    )
    const token = res.data.access_token
    return { ok: true, token, exp: decodeJwtExp(token) }
  } catch (err) {
    const msg = err.response?.data?.detail || err.message
    return { ok: false, error: msg }
  }
})

ipcMain.handle('logout', async (_e, { serverUrl, token }) => {
  try {
    await axios.post(`${serverUrl}/api/auth/logout`,
      {}, { headers: { Authorization: `Bearer ${token}` }, timeout: 5000 })
  } catch (_) {}
  return { ok: true }
})

ipcMain.handle('extend-session', async (_e, { serverUrl, token }) => {
  try {
    const res = await axios.post(
      `${serverUrl}/api/auth/extend-session`,
      {},
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 }
    )
    const newToken = res.data.access_token
    return {
      ok: true,
      token: newToken,
      exp: decodeJwtExp(newToken),
      extensionsUsed:      res.data.extensions_used,
      extensionsRemaining: res.data.extensions_remaining,
    }
  } catch (err) {
    const msg = err.response?.data?.detail || err.message
    return { ok: false, error: msg, status: err.response?.status }
  }
})

// ─── Upload ───────────────────────────────────────────────────────────────────
ipcMain.handle('upload-file', async (_e, { serverUrl, token, filePath, fileName, tags, divisionId, categoryId, subcategoryId, docType }) => {
  try {
    const form = new FormData()
    form.append('file', fs.createReadStream(filePath), fileName)
    if (tags         && tags.trim())         form.append('tags',           tags.trim())
    if (divisionId   && divisionId !== '')   form.append('division_id',    String(divisionId))
    if (categoryId   && categoryId !== '')   form.append('category_id',    String(categoryId))
    if (subcategoryId && subcategoryId !== '') form.append('subcategory_id', String(subcategoryId))
    if (docType      && docType !== '')      form.append('doc_type',       docType)

    const res = await axios.post(
      `${serverUrl}/api/documents/upload`,
      form,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          ...form.getHeaders(),
        },
        timeout: 120000,
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
      }
    )
    return { ok: true, docId: res.data.id, status: res.data.index_status }
  } catch (err) {
    const msg = err.response?.data?.detail || err.message
    return { ok: false, error: msg }
  }
})

// ─── Document status / reindex ───────────────────────────────────────────────
ipcMain.handle('get-doc-status', async (_e, { serverUrl, token, docId }) => {
  try {
    const res = await axios.get(
      `${serverUrl}/api/documents/${docId}`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 }
    )
    return { ok: true, data: res.data }
  } catch (err) {
    const msg = err.response?.data?.detail || err.message
    return { ok: false, error: msg, status: err.response?.status }
  }
})

ipcMain.handle('reindex-document', async (_e, { serverUrl, token, docId }) => {
  try {
    const res = await axios.post(
      `${serverUrl}/api/documents/${docId}/reindex`,
      {},
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 }
    )
    return { ok: true, data: res.data }
  } catch (err) {
    const msg = err.response?.data?.detail || err.message
    return { ok: false, error: msg, status: err.response?.status }
  }
})

// ─── Divisions / Categories / Subcategories ───────────────────────────────────
ipcMain.handle('get-divisions', async (_e, { serverUrl, token }) => {
  try {
    const res = await axios.get(`${serverUrl}/api/divisions/`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 })
    return { ok: true, data: res.data }
  } catch (err) {
    return { ok: false, error: err.message }
  }
})

ipcMain.handle('get-categories', async (_e, { serverUrl, token, divisionId }) => {
  try {
    const res = await axios.get(`${serverUrl}/api/divisions/${divisionId}/categories`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 })
    return { ok: true, data: res.data }
  } catch (err) {
    return { ok: false, error: err.message }
  }
})

ipcMain.handle('get-subcategories', async (_e, { serverUrl, token, categoryId }) => {
  try {
    const res = await axios.get(`${serverUrl}/api/divisions/categories/${categoryId}/subcategories`,
      { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 })
    return { ok: true, data: res.data }
  } catch (err) {
    return { ok: false, error: err.message }
  }
})

