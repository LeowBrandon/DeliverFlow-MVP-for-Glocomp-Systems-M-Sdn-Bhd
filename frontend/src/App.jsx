import {useQuery} from './hooks'
import RequestImport from './RequestImport'
import { BusinessConfiguration } from './BusinessDetails'
import { DeliveryAvailability } from './Availability'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createApi } from './api'
import { Dashboard, Records, NewRequest, ApprovalQueue, RequestDetail, Planning, Resources } from './DeliveryPages'
import { Configuration, ConfigurationAudit, Pricing } from './ConfigPages'
import { Feedback, Icon, Field } from './components'
import { isManager, isOperational, isRequester, roleNames, statusTitles } from './model'
import BackendConnection from './BackendConnection'
import ManagementReports from './ManagementReports'
import AdminUsers from './AdminUsers'
import CompletionNotifications from './CompletionNotifications'

function SignIn({onSignIn, message}) {
  const [token, setToken] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const value = token.trim()
      if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Enter the 64-character access token issued by your operator.')
      const user = await createApi(value).request('/me')
      setToken(''); onSignIn({token: value, user})
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }
  return <div className="signin"><section className="signin-story"><a className="brand" href="#"><img className="brand-logo" src="/glocomp-logo.png" alt="Glocomp"/><span className="brand-product">DeliverFlow</span></a><div><span className="eyebrow">DELIVERY OPERATIONS</span><h1>Every delivery.<br/>A clearer workflow.</h1><p>Request, review and schedule deliveries with one shared record from submission to approval.</p><div className="signin-steps"><span>01 <strong>Request</strong></span><span>02 <strong>Approve</strong></span><span>03 <strong>Schedule</strong></span></div></div><small>Normal Delivery · Project / Event Delivery</small></section><main className="signin-main"><form onSubmit={submit} className="signin-card"><img className="signin-logo" src="/glocomp-logo.png" alt="Glocomp"/><span className="signin-lock"><Icon name="lock" size={25}/></span><span className="eyebrow">WELCOME BACK</span><h2>Access your workspace</h2><p>Use your operator-issued access token. Your permissions come from your verified account.</p><Feedback error={error} notice={message}/><Field label="Access token"><input type="password" value={token} onChange={e => setToken(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck="false" placeholder="Paste your access token" required/></Field><button className="primary full" disabled={busy}>{busy ? 'Verifying account…' : 'Open workspace'}<Icon name="arrow" size={18}/></button><p className="hint">Local development access · Tokens remain in memory and clear when you sign out or refresh. Corporate sign-in is a planned integration.</p><BackendConnection/></form><small className="signin-footer">DeliverFlow · Glocomp Systems</small></main></div>
}

const titles = {import:'Import requests',notifications:'Request notifications',reports: 'Delivery Reports', business:'Business details',availability: 'Delivery Schedule', dashboard: 'Dashboard', records: 'Delivery records', normal: 'Normal delivery', project: 'Project / Event delivery', approvals: 'Approval queue', planning: 'Planning', resources: 'Resources', workflows: 'Rules & workflow', policies: 'Business policies', pricing: 'Delivery pricing', audit: 'Configuration audit', detail: 'Request details'}

function Workspace({session, onSignOut}) {
  const {user} = session, [screen, setScreen] = useState({name: 'dashboard'}), [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => { window.scrollTo(0, 0) }, [screen.name, screen.id])
  const api = useMemo(() => createApi(session.token, () => onSignOut('Your session has expired or been revoked. Sign in again.')), [session.token, onSignOut])
  const operational = isOperational(user.role), manager = isManager(user.role), requester = isRequester(user.role)
  const updates=useQuery(api,requester?'/request-updates':null)
  const events=useQuery(api,requester||operational?'/status-notifications':null)
  useEffect(()=>{if(!requester&&!operational)return;const timer=setInterval(events.reload,30000);return ()=>clearInterval(timer)},[requester,operational,events.reload])
  useEffect(()=>{if(!requester) return;const timer=setInterval(updates.reload,30000);return ()=>clearInterval(timer)},[requester,updates.reload])
  function navigate(name) { setScreen({name}); setMenuOpen(false) }
  function openDetail(id, flash) { setScreen({name: 'detail', id, from: screen.name === 'detail' ? screen.from : screen.name, flash}); setMenuOpen(false) }
  const groups = [{label: 'WORKSPACE', items: [['dashboard', 'grid', 'Dashboard'], ['records', 'list', requester ? 'My requests' : 'Delivery records']]}]
  if (requester || operational) groups[0].items.push(['availability', 'calendar', 'Delivery Schedule'])
  if (requester||operational) groups[0].items.push(['notifications','check','Request notifications'])
  if (requester) groups.push({label: 'REQUEST DELIVERY', items: [['normal', 'clock', 'Normal delivery'], ['project', 'truck', 'Project / Event'], ['import','list','Import requests']]})
  if (operational) groups.push({label: 'OPERATIONS', items: [['approvals', 'check', 'Approval queue'], ['planning', 'calendar', 'Planning'], ['resources', 'truck', 'Resources']]})
  if (manager) groups.push({label: 'MANAGEMENT', items: [['workflows', 'settings', 'Rules & workflow'], ['policies', 'check', 'Business policies'], ['pricing', 'list', 'Delivery pricing'], ['business','settings','Business details'], ['audit', 'clock', 'Configuration audit']]})
  if (manager) groups.find(group => group.label === 'MANAGEMENT').items.unshift(['reports', 'list', 'Delivery Reports'])
  if (user.role==='ADMIN') groups.splice(1,0,{label:'ADMINISTRATION',items:[['users','list','Users & access']]})
  const allowed = new Set(groups.flatMap(g => g.items.map(([name]) => name)))
  let page
  if (user.role === 'DRIVER') page = <div className="panel form-panel"><h1>Driver workspace</h1><p>Your driver account is verified. Driver delivery links, POD and rescheduling are being integrated by the driver team.</p></div>
  else if (screen.name === 'detail') page = <RequestDetail api={api} user={user} requestId={screen.id} flash={screen.flash} onBack={() => navigate(screen.from ?? 'records')}/>
  else if (!allowed.has(screen.name)) page = <div role="alert">This page is not available for your role.</div>
  else switch (screen.name) {
    case 'import': page=<RequestImport api={api} onOpen={openDetail}/>; break
    case 'notifications': page=<CompletionNotifications api={api} onOpen={openDetail} updates={updates} events={events}/>; break
    case 'users': page=<AdminUsers api={api} user={user} onAccessChanged={onSignOut}/>; break
    case 'reports': page = <ManagementReports api={api}/>; break
    case 'business': page=<BusinessConfiguration api={api}/>; break
    case 'availability': page = <DeliveryAvailability api={api} user={user} onRequest={initial => setScreen({name: 'normal', initial})}/>; break
    case 'dashboard': page = <Dashboard api={api} user={user} navigate={navigate} onOpen={openDetail}/>; break
    case 'records': page = <Records api={api} user={user} onOpen={openDetail}/>; break
    case 'normal': case 'project': page = <NewRequest api={api} initial={screen.initial} type={screen.name === 'normal' ? 'NORMAL' : 'PROJECT'} onCreated={id => {setScreen({name: 'detail', id, from: 'records', flash: 'Request submitted. The approval workflow has been created.'}); setMenuOpen(false)}}/>; break
    case 'approvals': page = <ApprovalQueue api={api} user={user} onOpen={openDetail}/>; break
    case 'planning': page = <Planning api={api} onOpen={openDetail}/>; break
    case 'resources': page = <Resources api={api} user={user}/>; break
    case 'workflows': case 'policies': page = <Configuration api={api} kind={screen.name}/>; break
    case 'pricing': page = <Pricing api={api}/>; break
    case 'audit': page = <ConfigurationAudit api={api}/>; break
  }
  return <div className="app-shell">{session.demo && <a className="demo-switch" href="/demo">Demo workspace · Test data only · Switch role</a>}<a className="skip-link" href="#main-content">Skip to content</a>{menuOpen && <button className="menu-backdrop" aria-label="Close navigation" onClick={() => setMenuOpen(false)}/>}
    <aside className={`sidebar ${menuOpen ? 'open' : ''}`}><button className="brand" onClick={() => navigate('dashboard')}><img className="brand-logo" src="/glocomp-logo.png" alt="Glocomp"/><span className="brand-product">DeliverFlow</span></button><nav aria-label="Main navigation">{(user.role === 'DRIVER' ? [] : groups).map(group => <div className="nav-group" key={group.label}><p>{group.label}</p>{group.items.map(([name, icon, text]) => <button key={name} className={screen.name === name ? 'active' : ''} aria-current={screen.name === name ? 'page' : undefined} onClick={() => navigate(name)}><Icon name={icon}/>{text}</button>)}</div>)}</nav><div className="sidebar-footer"><span className="live-dot"/>Local workspace<small>Connected to your backend</small></div></aside>
    <div className="workspace"><header className="topbar"><div className="topbar-title"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMenuOpen(true)}>☰</button><strong>{screen.name==='users'?'Users & access':titles[screen.name]}</strong></div><div className="account"><span className="account-role">{roleNames[user.role] ?? user.role}</span><span className="avatar">{user.full_name.slice(0, 1)}</span><div className="account-name"><strong>{user.full_name}</strong><small>{user.email}</small></div><button className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => onSignOut('Signed out successfully.')}><Icon name="logout"/></button></div></header><main id="main-content" className="content" key={`${screen.name}:${screen.id ?? ''}`}>{screen.name!=='notifications' && events.data?.length>0 && <div className="feedback notice" role="status">{statusTitles[events.data[0].event_type]} · {events.data[0].order_snapshot.request_number} · <button type="button" className="text-button" onClick={()=>navigate('notifications')}>View notifications →</button></div>}{requester && screen.name!=='notifications' && updates.data?.length>0 && <div className="feedback notice" role="status">{updates.data[0].amendment_type==='VEHICLE_BREAKDOWN'?'Vehicle breakdown':'Latest request amendment'} · {updates.data[0].order_snapshot.request_number} · {updates.data[0].actor_name} · <button type="button" className="text-button" onClick={()=>navigate('notifications')}>View request notifications →</button></div>}{page}</main><footer className="workspace-footer"><span>DeliverFlow · Glocomp Systems</span><span>Times shown in Malaysia time (UTC+08:00)</span></footer></div>
  </div>
}

export default function App() {
  const [session, setSession] = useState(null), [message, setMessage] = useState('')
  const [demoLoading,setDemoLoading]=useState(()=>new URLSearchParams(window.location.search).get('demo')==='1')
  useEffect(()=>{
    if(new URLSearchParams(window.location.search).get('demo')!=='1') return
    let active=true
    fetch('/demo/context',{signal:AbortSignal.timeout(10000)}).then(async response=>{
      if(!response.ok) throw new Error('Demo session expired. Open the demo role page again.')
      const data=await response.json()
      if(data.demo===true && data.token && data.user && active) setSession(data)
    }).catch(error=>{if(active)setMessage(error.message)}).finally(()=>{if(active)setDemoLoading(false)})
    return ()=>{active=false}
  },[])
  const signOut = useCallback(reason => {
    if(session?.demo) {
      fetch('/demo/logout',{method:'POST',headers:{'X-Demo-CSRF':session.csrf},signal:AbortSignal.timeout(5000)}).finally(()=>window.location.assign('/demo')).catch(()=>{})
      return
    }
    setSession(null);setMessage(reason)
  }, [session])
  if(demoLoading) return <main className="panel form-panel" role="status">Opening demo workspace…</main>
  if(!session && new URLSearchParams(window.location.search).get('demo')==='1') return <main className="panel form-panel"><p>{message || 'Choose a demo role to continue.'}</p><a href="/demo">Return to demo sign-in and role selection</a></main>
  return session ? <Workspace session={session} onSignOut={signOut}/> : <SignIn onSignIn={setSession} message={message}/>
}
