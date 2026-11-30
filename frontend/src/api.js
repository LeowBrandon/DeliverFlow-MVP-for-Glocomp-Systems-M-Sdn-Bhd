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
  async function download(path,body) {
    let response
    try {response=await fetcher(`/api${path}`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)})}
    catch {throw new ApiError('Cannot download the report. Check your connection.')}
    if(response.status===401)onExpired()
    if(!response.ok){const data=await response.json().catch(()=>null);throw new ApiError(data?.error??'Report download failed.',response.status)}
    if(!['application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(response.headers.get('Content-Type')?.split(';')[0]))throw new ApiError('Unexpected report file type.')
    return response.blob()
  }
  async function previewUpload(file) {
    let response
    try {response=await fetcher('/api/request-imports/preview',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name)},body:file,signal:AbortSignal.timeout(60000)})}
    catch {throw new ApiError('Cannot upload the file. Check your connection and try again.')}
    if(response.status===401)onExpired()
    const data=await response.json().catch(()=>null)
    if(!response.ok)throw new ApiError(data?.error??'File preview failed.',response.status)
    if(!data)throw new ApiError('The backend returned an unexpected preview.')
    return data
  }
  async function importTemplate(format) {
    let response
    try {response=await fetcher(`/api/request-imports/template?format=${encodeURIComponent(format)}`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(20000)})}
    catch {throw new ApiError('Cannot download the template. Check your connection.')}
    if(response.status===401)onExpired()
    if(!response.ok){const data=await response.json().catch(()=>null);throw new ApiError(data?.error??'Template download failed.',response.status)}
    const expected=format==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    if(response.headers.get('Content-Type')?.split(';')[0]!==expected)throw new ApiError('Unexpected template file type.')
    return response.blob()
  }
  async function logisticsPodTransport(scheduleId,url,options={}) {
    const prefix=`/api/schedules/${scheduleId}/carrier-pod`,suffix=url.slice(prefix.length)
    if(!url.startsWith(prefix)||!/^\/(media(?:\/[1-9][0-9]*)?|submit)$/.test(suffix))throw new ApiError('Invalid POD operation.')
    let response
    try {response=await fetcher(url,{...options,headers:{...options.headers,Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(60000)})}
    catch {throw new ApiError('Cannot reach DeliverFlow. Check your connection and try again.')}
    if(response.status===401)onExpired()
    return response
  }

  async function uploadQuotationFile(quoteId,revision,file) {
    let response
    try {response=await fetcher(`/api/outsourcing-quotes/${quoteId}/files`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name),'X-Quote-Revision':String(revision)},body:file,signal:AbortSignal.timeout(60000)})}
    catch {throw new ApiError('Cannot upload the quotation file. Check your connection.')}
    if(response.status===401)onExpired()
    const data=await response.json().catch(()=>null)
    if(!response.ok)throw new ApiError(data?.error??'Quotation upload failed.',response.status)
    if(!data)throw new ApiError('Unexpected quotation upload response.')
    return data
  }
  async function quotationFile(quoteId,fileId) {
    let response
    try {response=await fetcher(`/api/outsourcing-quotes/${quoteId}/files/${fileId}`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)})}
    catch {throw new ApiError('Cannot download the quotation file. Check your connection.')}
    if(response.status===401)onExpired()
    if(!response.ok){const data=await response.json().catch(()=>null);throw new ApiError(data?.error??'Quotation file unavailable.',response.status)}
    if(!['application/pdf','image/jpeg','image/png'].includes(response.headers.get('Content-Type')?.split(';')[0]))throw new ApiError('Unexpected quotation file type.')
    return response.blob()
  }
  return {request, collection, media, download,previewUpload,importTemplate,logisticsPodTransport,uploadQuotationFile,quotationFile}
}
