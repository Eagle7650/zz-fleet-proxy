// ZZMS Fleet Tracker proxy v2 (secured)
// - username/password login with HASHED passwords (scrypt)
// - signs people into Firebase with a token carrying role + vessels
// - Technical Manager user-management API
// - protects the AI route (login required)
const express = require('express')
const cors    = require('cors')
const fetch   = require('node-fetch')
const crypto  = require('crypto')
const admin   = require('firebase-admin')

const PORT  = process.env.PORT || 3000
const MODEL = 'claude-sonnet-5-5' // change the AI model here only

// ── Firebase Admin ───────────────────────────────────────────────────────────
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) })
const fdb  = admin.firestore()
const auth = admin.auth()
const USERS = () => fdb.collection('users')

// ── Passwords (scrypt) ───────────────────────────────────────────────────────
function hashPassword(pw) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(pw, salt, 64)
  return salt.toString('base64') + ':' + hash.toString('base64')
}
function checkPassword(pw, stored) {
  try {
    const [s, h] = String(stored).split(':')
    const calc = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64)
    const want = Buffer.from(h, 'base64')
    return calc.length === want.length && crypto.timingSafeEqual(calc, want)
  } catch { return false }
}

// ── Helpers ──────────────────────────────────────────────────────────────────
const ROLES = ['admin', 'pe', 'ce']
const cleanUsername = u => String(u || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '')
const publicUser = (id, d) => ({ username: id, name: d.name || id, role: d.role, vessels: d.vessels || [], active: d.active !== false, createdAt: d.createdAt || null })

// login rate limit: 5 wrong tries -> 15 minutes lock (per username + IP)
const fails = new Map()
function limited(key) { const f = fails.get(key); return f && f.n >= 5 && Date.now() - f.t < 15 * 60 * 1000 }
function noteFail(key) { const f = fails.get(key); fails.set(key, { n: (f && Date.now() - f.t < 15 * 60 * 1000 ? f.n : 0) + 1, t: Date.now() }) }

async function requireUser(req, res, next) {
  try {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '')
    if (!m) return res.status(401).json({ error: 'Login required' })
    const dec = await auth.verifyIdToken(m[1], true)
    if (!ROLES.includes(dec.role)) return res.status(403).json({ error: 'No access' })
    req.user = dec
    next()
  } catch { res.status(401).json({ error: 'Session expired - please login again' }) }
}
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Technical Manager only' })
  next()
}

// ── App ──────────────────────────────────────────────────────────────────────
const app = express()
// Sites allowed to call this proxy. The tracker address is always allowed;
// ALLOWED_ORIGIN (optional, comma separated) can ADD more. Security does not depend on this
// list: every call needs a signed-in token.
const ORIGINS = [...new Set(['https://fleet-tracker.pages.dev', ...(process.env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean)])]
const corsOpts = {
  origin: (o, cb) => cb(null, !o || ORIGINS.includes(o) || /^https:\/\/[a-z0-9-]+\.fleet-tracker\.pages\.dev$/.test(o) || /^http:\/\/localhost(:\d+)?$/.test(o)),
  allowedHeaders: ['Content-Type', 'Authorization'],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  optionsSuccessStatus: 204
}
app.use(cors(corsOpts))
app.options('*', cors(corsOpts))
app.use(express.json({ limit: '25mb' }))

app.get('/', (req, res) => res.json({ status: 'Fleet Tracker Proxy running', secured: true }))

// Login -> Firebase custom token
app.post('/api/login', async (req, res) => {
  const username = cleanUsername(req.body?.username)
  const password = String(req.body?.password || '')
  const key = username + '|' + (req.headers['x-forwarded-for'] || req.ip)
  if (limited(key)) return res.status(429).json({ error: 'Too many wrong attempts. Try again in 15 minutes.' })
  try {
    const snap = await USERS().doc(username || '_none_').get()
    const d = snap.exists ? snap.data() : null
    if (!d || d.active === false || !checkPassword(password, d.passwordHash)) {
      noteFail(key)
      return res.status(401).json({ error: 'Incorrect username or password' })
    }
    fails.delete(key)
    const claims = { role: d.role, vessels: d.vessels || [], name: d.name || username }
    const token = await auth.createCustomToken(username, claims)
    res.json({ token, user: publicUser(username, d) })
  } catch (e) { console.error('login', e.message); res.status(500).json({ error: 'Login failed' }) }
})

// Who am I (fresh role/vessels)
app.get('/api/me', requireUser, async (req, res) => {
  const snap = await USERS().doc(req.user.uid).get()
  if (!snap.exists || snap.data().active === false) return res.status(401).json({ error: 'Account disabled' })
  res.json({ user: publicUser(snap.id, snap.data()) })
})

// ── Technical Manager: users ─────────────────────────────────────────────────
app.get('/api/admin/users', requireUser, requireAdmin, async (req, res) => {
  const s = await USERS().get()
  res.json({ users: s.docs.map(d => publicUser(d.id, d.data())).sort((a, b) => a.name.localeCompare(b.name)) })
})

function checkUserFields(b, isNew) {
  if (isNew) {
    if (!cleanUsername(b.username)) return 'Username required (letters/numbers)'
    if (!b.password || String(b.password).length < 6) return 'Password min 6 characters'
  } else if (b.password && String(b.password).length < 6) return 'Password min 6 characters'
  if (b.role !== undefined && !ROLES.includes(b.role)) return 'Invalid role'
  if (b.vessels !== undefined && !Array.isArray(b.vessels)) return 'Vessels must be a list'
  return null
}

app.post('/api/admin/users', requireUser, requireAdmin, async (req, res) => {
  const b = req.body || {}
  const bad = checkUserFields(b, true)
  if (bad) return res.status(400).json({ error: bad })
  const id = cleanUsername(b.username)
  const role = b.role || 'pe'
  const vessels = (b.vessels || []).map(String)
  if (role !== 'admin' && !vessels.length) return res.status(400).json({ error: 'Select at least one vessel' })
  if (role === 'ce' && vessels.length !== 1) return res.status(400).json({ error: 'A Chief Engineer account has exactly one vessel' })
  const ref = USERS().doc(id)
  if ((await ref.get()).exists) return res.status(409).json({ error: 'Username already exists' })
  await ref.set({ name: String(b.name || id).trim(), role, vessels: role === 'admin' ? [] : vessels, passwordHash: hashPassword(String(b.password)), active: true, createdAt: new Date().toISOString() })
  res.json({ ok: true })
})

app.put('/api/admin/users/:id', requireUser, requireAdmin, async (req, res) => {
  const id = cleanUsername(req.params.id)
  const b = req.body || {}
  const bad = checkUserFields(b, false)
  if (bad) return res.status(400).json({ error: bad })
  const ref = USERS().doc(id)
  const snap = await ref.get()
  if (!snap.exists) return res.status(404).json({ error: 'User not found' })
  const cur = snap.data()
  const upd = {}
  if (b.name !== undefined) upd.name = String(b.name).trim()
  if (b.role !== undefined) upd.role = b.role
  if (b.vessels !== undefined) upd.vessels = b.vessels.map(String)
  if (b.active !== undefined) upd.active = !!b.active
  if (b.password) upd.passwordHash = hashPassword(String(b.password))
  const role = upd.role || cur.role, vessels = upd.vessels || cur.vessels || []
  if (role === 'ce' && vessels.length !== 1) return res.status(400).json({ error: 'A Chief Engineer account has exactly one vessel' })
  if (role === 'pe' && !vessels.length) return res.status(400).json({ error: 'Select at least one vessel' })
  // do not let the last active Technical Manager be removed
  if (cur.role === 'admin' && (upd.role && upd.role !== 'admin' || upd.active === false)) {
    const admins = (await USERS().where('role', '==', 'admin').get()).docs.filter(d => d.id !== id && d.data().active !== false)
    if (!admins.length) return res.status(400).json({ error: 'Cannot remove the last Technical Manager' })
  }
  await ref.update(upd)
  // force the person to sign in again so new role/vessels/password apply
  try { await auth.revokeRefreshTokens(id) } catch {}
  res.json({ ok: true })
})

app.delete('/api/admin/users/:id', requireUser, requireAdmin, async (req, res) => {
  const id = cleanUsername(req.params.id)
  if (id === req.user.uid) return res.status(400).json({ error: 'You cannot delete your own account' })
  const ref = USERS().doc(id)
  const snap = await ref.get()
  if (!snap.exists) return res.status(404).json({ error: 'User not found' })
  if (snap.data().role === 'admin') {
    const admins = (await USERS().where('role', '==', 'admin').get()).docs.filter(d => d.id !== id && d.data().active !== false)
    if (!admins.length) return res.status(400).json({ error: 'Cannot delete the last Technical Manager' })
  }
  await ref.delete()
  try { await auth.revokeRefreshTokens(id) } catch {}
  res.json({ ok: true })
})

// ── AI route (login required) ────────────────────────────────────────────────
const EXTRACTION_SYSTEM = `You extract maintenance records from vessel documents (Word, Excel or PDF text).
Extract ALL defect reports, material/spare part requests, non-conformities and near misses from the document. Return ONLY a JSON array (no markdown, no extra text). Each object must have exactly these fields:
{ "type": "Defect Report" or "Material Request" or "Non-Conformity" or "Near Miss", "refNo": "the report/request number exactly as it appears in the document, or empty string if not found", "reportedDate": "the report date in YYYY-MM-DD format, or empty string if not found", "vesselName": "vessel name as it appears - include any prefix like Zaki, SE, Sea Eagles", "title": "concise title under 10 words", "description": "full description", "component": "system or component name", "partIdType": "Part Number" or "IMPA Code" or "As Per Sample", "partId": "value or empty string", "quantity": "qty or empty", "priority": "High" or "Medium" or "Low", "assignedTo": "", "notes": "remarks or empty" }
For refNo: look for any document number, report number, job number, request number, reference number, DR number, MR number, form number.
For reportedDate: look for report date, issue date, request date, date raised.
Text extracted from Word tables may split field labels and values across separate lines. Read carefully and match each label with its value, and look hard for the vessel name even if it appears only in a header or footer.
Infer priority from urgency, safety impact or operational criticality.
If the document is clearly a defect/maintenance form, always extract it. Return [] ONLY if the document contains absolutely no maintenance or defect information.`

app.post('/api/claude', requireUser, async (req, res) => {
  console.log('AI request from', req.user.uid)
  try {
    const body = { ...req.body, model: MODEL }
    if (!body.system) body.system = EXTRACTION_SYSTEM
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body)
    })
    const data = await r.json()
    if (r.status !== 200) console.log('Anthropic error:', r.status, JSON.stringify(data).slice(0, 300))
    res.status(r.status).json(data)
  } catch (e) { console.error('Error:', e.message); res.status(500).json({ error: e.message }) }
})

// ── First start: create the first Technical Manager + bring over old Port Engineers ──
async function bootstrap() {
  const existing = await USERS().limit(1).get()
  if (!existing.empty) return
  const u = cleanUsername(process.env.BOOTSTRAP_ADMIN_USERNAME)
  const p = process.env.BOOTSTRAP_ADMIN_PASSWORD
  if (!u || !p || p.length < 8) { console.log('BOOTSTRAP: set BOOTSTRAP_ADMIN_USERNAME and BOOTSTRAP_ADMIN_PASSWORD (8+ chars) to create the first Technical Manager'); return }
  await USERS().doc(u).set({ name: 'Technical Manager', role: 'admin', vessels: [], passwordHash: hashPassword(p), active: true, createdAt: new Date().toISOString() })
  console.log('BOOTSTRAP: Technical Manager created:', u)
  try {
    const cfg = await fdb.collection('config').doc('main').get()
    for (const pe of (cfg.exists && cfg.data().peAccounts) || []) {
      const id = cleanUsername(pe.name) || cleanUsername(pe.id)
      if (!id || id === u || !pe.password) continue
      await USERS().doc(id).set({ name: pe.name, role: 'pe', vessels: pe.vessels || [], passwordHash: hashPassword(String(pe.password)), active: true, createdAt: new Date().toISOString(), migrated: true })
      console.log('BOOTSTRAP: Port Engineer migrated:', id)
    }
  } catch (e) { console.log('BOOTSTRAP PE migration skipped:', e.message) }
}

// keep-alive (free Render tier)
const SELF_URL = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`
setInterval(async () => { try { await fetch(`${SELF_URL}/`) } catch {} }, 10 * 60 * 1000)

module.exports = { app, bootstrap, hashPassword, checkPassword }
if (require.main === module) {
  bootstrap().catch(e => console.error('bootstrap failed:', e.message)).finally(() => app.listen(PORT, () => console.log(`Fleet Proxy running on port ${PORT}`)))
}
