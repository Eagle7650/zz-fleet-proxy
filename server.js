const express = require('express')
const cors    = require('cors')
const fetch   = require('node-fetch')

const app  = express()
const PORT = process.env.PORT || 3000

// Model used for ALL requests (overrides whatever the app sends).
// To change the model in future, edit only this line on GitHub.
const MODEL = 'claude-sonnet-5-5'

// Extraction instructions, used when the app sends no "system" prompt
// (file uploads). Other calls, such as repeat-defect detection, send their own.
const EXTRACTION_SYSTEM = `You extract maintenance records from vessel documents (Word, Excel or PDF text).
Extract ALL defect reports, material/spare part requests, non-conformities and near misses from the document. Return ONLY a JSON array (no markdown, no extra text). Each object must have exactly these fields:
{ "type": "Defect Report" or "Material Request" or "Non-Conformity" or "Near Miss", "refNo": "the report/request number exactly as it appears in the document, or empty string if not found", "reportedDate": "the report date in YYYY-MM-DD format, or empty string if not found", "vesselName": "vessel name as it appears - include any prefix like Zaki, SE, Sea Eagles", "title": "concise title under 10 words", "description": "full description", "component": "system or component name", "partIdType": "Part Number" or "IMPA Code" or "As Per Sample", "partId": "value or empty string", "quantity": "qty or empty", "priority": "High" or "Medium" or "Low", "assignedTo": "", "notes": "remarks or empty" }
For refNo: look for any document number, report number, job number, request number, reference number, DR number, MR number, form number.
For reportedDate: look for report date, issue date, request date, date raised.
Text extracted from Word tables may split field labels and values across separate lines. Read carefully and match each label with its value, and look hard for the vessel name even if it appears only in a header or footer.
Infer priority from urgency, safety impact or operational criticality.
If the document is clearly a defect/maintenance form, always extract it. Return [] ONLY if the document contains absolutely no maintenance or defect information.`

app.use(cors())
app.options('*', cors())
app.use(express.json({ limit: '25mb' }))

// Health check
app.get('/', (req, res) => {
  res.json({ status: 'Fleet Tracker Proxy running', route: '/api/claude' })
})

// Anthropic proxy used by the Fleet Maintenance Tracker
app.post('/api/claude', async (req, res) => {
  console.log('Request received at /api/claude')
  try {
    const body = { ...req.body, model: MODEL }
    if (!body.system) body.system = EXTRACTION_SYSTEM
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type':      'application/json',
        'x-api-key':         process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body)
    })
    const data = await response.json()
    console.log('Anthropic response status:', response.status)
    if (response.status !== 200) console.log('Anthropic error:', JSON.stringify(data).slice(0, 500))
    res.status(response.status).json(data)
  } catch (err) {
    console.error('Error:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// Keep-alive ping every 10 minutes
const SELF_URL = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`
setInterval(async () => {
  try { await fetch(`${SELF_URL}/`); console.log('Keep-alive ping sent') }
  catch (e) { console.log('Keep-alive failed:', e.message) }
}, 10 * 60 * 1000)

app.listen(PORT, () => {
  console.log(`Fleet Proxy running on port ${PORT}`)
})
