import { useState } from 'react'

function App() {
  const [message, setMessage] = useState('Not checked yet')
  const [loading, setLoading] = useState(false)

  async function checkBackend() {
    setLoading(true)
    setMessage('Connecting...')

    try {
      const response = await fetch('/api/health')

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      const data = await response.json()
      setMessage(`${data.service}: ${data.status}`)
    } catch (error) {
      setMessage(`Connection failed: ${error.message}`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <main>
      <h1>DeliverFlow</h1>
      <button onClick={checkBackend} disabled={loading}>
        {loading ? 'Checking...' : 'Check backend connection'}
      </button>
      <p role="status">{message}</p>
    </main>
  )
}

export default App