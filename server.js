const express = require('express')
const cors    = require('cors')
const fetch   = require('node-fetch')

const app  = express()
const PORT = process.env.PORT || 3000

// Model used for ALL requests (overrides whatever the app sends).
// To change the model in future, edit only this line on GitHub.
const MODEL = 'claude-sonnet-5-5'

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

app.listen(PORT, () => {
  console.log(`Fleet Proxy running on port ${PORT}`)
})
