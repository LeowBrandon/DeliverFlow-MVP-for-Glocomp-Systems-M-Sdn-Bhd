import { useCallback, useEffect, useState } from 'react'

export function useQuery(api, path, mode) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState(null)
  const reload = useCallback(() => setRevision(r => r + 1), [])
  useEffect(() => {
    let active = true
    if (!path) return
    const pending = mode === 'requests' ? api.collection(path, 'requests') : mode === 'pages' ? api.collection(path) : api.request(path)
    pending.then(data => { if (active) setResult({api, path, revision, data}) })
      .catch(error => { if (active) setResult({api, path, revision, error: error.message}) })
    return () => { active = false }
  }, [api, path, mode, revision])
  const current = result?.api === api && result?.path === path && result?.revision === revision ? result : null
  return {data: current?.data, error: current?.error, loading: Boolean(path) && !current, reload}
}

export function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  async function run(work) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try { return await work(setNotice) }
    catch (failure) { setError(failure.message); return null }
    finally { setBusy(false) }
  }
  return {busy, error, notice, run}
}
