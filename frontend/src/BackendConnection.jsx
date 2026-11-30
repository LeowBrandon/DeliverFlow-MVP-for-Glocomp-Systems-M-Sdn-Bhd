import { useState } from 'react'

// Retains the original health-check interaction alongside the new portal.
export default function BackendConnection() {
  const [message, setMessage] = useState(''), [loading, setLoading] = useState(false)
  async function checkBackend() {
    setLoading(true); setMessage('Connecting…')
    try {
      const response = await fetch('/api/health')
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      setMessage(`${data.service}: ${data.status}`)
    } catch (error) { setMessage(`Connection failed: ${error.message}`) }
    finally { setLoading(false) }
  }
  return <div className="connection-check"><button type="button" className="text-button" onClick={checkBackend} disabled={loading}>{loading ? 'Checking…' : 'Check backend connection'}</button><span role="status">{message}</span></div>
}
