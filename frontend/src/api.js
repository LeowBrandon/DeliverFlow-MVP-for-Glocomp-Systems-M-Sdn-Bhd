export class ApiError extends Error {
  constructor(message, status = 0) { super(message); this.status = status }
}

// Credentials live only in this closure and React memory; never browser storage.
export function createApi(token, onExpired = () => {}, fetcher = fetch) {
  async function request(path, options = {}) {
    let response
    try {
      response = await fetcher(`/api${path}`, {
        method: options.method ?? 'GET',
        headers: {Authorization: `Bearer ${token}`, ...(options.body ? {'Content-Type': 'application/json'} : {})},
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
      })
    } catch {
      throw new ApiError('Cannot reach DeliverFlow. Check the backend connection and try again.')
    }
    const data = await response.json().catch(() => null)
    if (response.status === 401) onExpired()
    if (!response.ok) throw new ApiError(data?.error ?? `Request failed (${response.status}).`, response.status)
    if (data === null) throw new ApiError('The backend returned an unexpected response.')
    return data
  }
  async function collection(path, field) {
    const result = [], seen = new Set()
    let after = null
    for (let page = 0; page < 100; page++) {
      const data = await request(`${path}?${field ? 'limit=100&' : ''}${after ? `after=${encodeURIComponent(after)}` : ''}`)
      const rows = field ? data[field] : data
      if (!Array.isArray(rows)) throw new ApiError('Unexpected list response.')
      result.push(...rows)
      const next = field ? data.next_after : rows.length === 100 ? rows.at(-1)?.id : null
      if (!next) return result
      if (seen.has(String(next))) throw new ApiError('Pagination did not advance. Please refresh.')
      seen.add(String(next)); after = next
    }
    throw new ApiError('This list is too large to load safely. Please contact the administrator.')
  }
  async function media(path) {
    let response
    try { response=await fetcher(`/api${path}`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)}) }
    catch { throw new ApiError('Cannot load POD media. Check your connection.') }
    if(response.status===401) onExpired()
    if(!response.ok) { const data=await response.json().catch(()=>null);throw new ApiError(data?.error ?? 'POD media is unavailable.',response.status) }
    if(!['image/jpeg','image/png','video/mp4'].includes(response.headers.get('Content-Type')?.split(';')[0])) throw new ApiError('Unsupported POD media type.')
    return response.blob()
  }
  async function uploadDocument(file,type,origin='unknown') {
    const response=await fetcher('/api/documents?'+new URLSearchParams({name:file.name,type,origin}),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':file.type},body:file,signal:AbortSignal.timeout(30000)})
    if(response.status===401)onExpired()
    const data=await response.json().catch(()=>null)
    if(!response.ok)throw new ApiError(data?.error??'Upload could not finish.',response.status)
    return data
  }
  async function documentFile(id) {
    const response=await fetcher('/api/documents/'+id+'/file',{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)})
    if(response.status===401)onExpired()
    if(!response.ok)throw new ApiError('Cannot open the source form.',response.status)
    return response.blob()
  }
  return {request, collection, media, uploadDocument, documentFile}
}
