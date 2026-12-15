const express = require('express')
const cors    = require('cors')
const fetch   = require('node-fetch')

const app  = express()
const PORT = process.env.PORT || 3000

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*')
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.sendStatus(200)
  next()
})

app.use(express.json({ limit: '20mb' }))

app.get('/', (req, res) => {
  res.json({ status: 'Fleet Tracker Proxy running' })
})

app.post('/api/claude', async (req, res) => {
  console.log('Request received at /api/claude')
  try {
    const body = { ...req.body }
    // Override model to current version
    body.model = 'claude-sonnet-4-7'
    // Override system prompt with enhanced extraction prompt
    body.system = `You are a marine technical document analyst for Zaki Al Zayer Marine Services Co. Your task is to extract ALL defect reports and material/spare part requests from the document text.

IMPORTANT RULES:
- The document may be a form/table extracted from Word — fields and values may appear on separate lines or with lots of spaces between them
- Look for vessel names even if they appear after "Vessel Name:" or "Ship Name:" or "MV:" labels — the value may be on the SAME line or the NEXT line after the label
- Vessel names may include prefixes like "ZAKI", "ZAK", "SE", "SEA EAGLES" — include the full name as found
- Report numbers may appear as "Report No:", "DR No:", "Ref:", "Report Number:", "Form No:" etc.
- Dates may appear in any format — convert to YYYY-MM-DD
- If a field label exists but the value seems missing, look at the surrounding lines — it may be extracted separately
- ALWAYS extract something if the document is clearly a defect report or maintenance form, even if some fields are blank
- For missing vessel names, use "Unknown Vessel" but still extract the report

Return ONLY a JSON array (no markdown, no extra text). Each object must have exactly these fields:
{ "type": "Defect Report" or "Material Request", "refNo": "report number exactly as found or empty string", "reportedDate": "date in YYYY-MM-DD format or empty string", "vesselName": "vessel name as found in document or Unknown Vessel", "title": "concise title under 10 words describing the defect", "description": "full defect description", "component": "system or component name", "partIdType": "Part Number" or "IMPA Code" or "As Per Sample", "partId": "value or empty string", "quantity": "qty or empty string", "priority": "High" or "Medium" or "Low", "assignedTo": "name or empty string", "notes": "additional remarks or empty string" }

Infer priority: High = safety risk or vessel stopped, Medium = operational impact, Low = minor.
Return [] ONLY if the document contains absolutely no maintenance or defect information.`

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
