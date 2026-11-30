import {useState} from 'react'
import {Badge,Empty,Feedback,Field,PageHeading,QueryState,Refresh} from './components'
import {useAction,useQuery} from './hooks'
import {filterUsers,roleNames,timeLabel,userAccessSnapshot} from './model'

export default function AdminUsers({api,user,onAccessChanged}) {
  const query=useQuery(api,'/config/users','pages')
  const [filters,setFilters]=useState({search:'',role:'',status:''})
  const [selection,setSelection]=useState(null),[notice,setNotice]=useState('')
  const rows=filterUsers(query.data ?? [],filters)
  function open(mode,item=null) { setSelection({mode,item});setNotice('');window.scrollTo(0,0) }
  function saved(item,mode) {
    const previous=selection?.item
    setSelection(null);setNotice(mode==='create'?'User created. Sign-in access is issued separately.':'User updated. The change is recorded in history.');query.reload()
    if(String(item.id)===String(user.id) && (!item.is_active || (previous && item.role!==previous.role))) onAccessChanged('Your access changed. Sign in again with newly issued access.')
  }
  return <><PageHeading eyebrow="ADMINISTRATION" title="Users & access" action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Manage accounts, roles and access while keeping delivery and approval history.</PageHeading><Feedback notice={notice}/>
    {selection && (selection.mode==='history'?<UserHistory key={selection.item.id} api={api} item={selection.item} onClose={()=>setSelection(null)}/>:<UserEditor key={`${selection.mode}:${selection.item?.id ?? 'new'}`} api={api} selection={selection} onClose={()=>setSelection(null)} onSaved={saved}/>)}
    <section className="panel"><div className="panel-heading"><div><h2>User directory</h2><p>Drivers share the same account and contact details with Resources.</p></div><button className="primary" onClick={()=>open('create')}>Add user</button></div>
      <div className="filter-bar"><Field label="Search users"><input placeholder="Name, email or phone" value={filters.search} onChange={e=>setFilters({...filters,search:e.target.value})}/></Field><Field label="Role"><select value={filters.role} onChange={e=>setFilters({...filters,role:e.target.value})}><option value="">All roles</option>{Object.entries(roleNames).map(([value,title])=><option key={value} value={value}>{title}</option>)}</select></Field><Field label="Account status"><select value={filters.status} onChange={e=>setFilters({...filters,status:e.target.value})}><option value="">All accounts</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select></Field></div>
      <QueryState query={query}>{!rows.length?<Empty title="No matching users">Try another search or add a user.</Empty>:<div className="table-wrap"><table><thead><tr><th>Name</th><th>Email / phone</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>{rows.map(item=><tr key={item.id}><td><strong>{item.full_name}</strong>{String(item.id)===String(user.id) && <small className="cell-note">Your account</small>}</td><td>{item.email}<small className="cell-note">{item.phone_number ?? 'Phone not provided'}</small></td><td>{roleNames[item.role]}</td><td><Badge value={item.is_active?'ACTIVE':'DISABLED'}/></td><td><div className="inline-actions"><button className="text-button" aria-label={`Edit ${item.full_name}`} onClick={()=>open('profile',item)}>Edit</button><button className="text-button" aria-label={`Change role for ${item.full_name}`} onClick={()=>open('role',item)}>Change role</button><button className="text-button" aria-label={`${item.is_active?'Deactivate':'Reactivate'} ${item.full_name}`} onClick={()=>open('status',item)}>{item.is_active?'Deactivate':'Reactivate'}</button><button className="text-button" aria-label={`History for ${item.full_name}`} onClick={()=>open('history',item)}>History</button></div></td></tr>)}</tbody></table></div>}</QueryState>
      <div className="panel-padding"><p className="hint">Accounts are deactivated rather than deleted. Role changes and deactivation end existing access sessions. At least one active Admin must remain.</p></div>
    </section></>
}

function UserEditor({api,selection,onClose,onSaved}) {
  const {mode,item}=selection,action=useAction()
  const [role,setRole]=useState(item?.role ?? 'SALES')
  const title=mode==='create'?'Add user':mode==='profile'?'Edit user details':mode==='role'?'Change user role':`${item.is_active?'Deactivate':'Reactivate'} user`
  async function save(e) {
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    await action.run(async()=>{
      let body,path='/config/users',method='POST'
      if(mode==='create' || mode==='profile') body={full_name:form.get('full_name').trim(),email:form.get('email').trim(),phone_number:form.get('phone_number').trim() || null,...(mode==='create'?{role}:{expected:userAccessSnapshot(item)})}
      else body={expected:userAccessSnapshot(item),reason:form.get('reason').trim(),...(mode==='role'?{role}:{is_active:!item.is_active})}
      if(mode!=='create') {path+=`/${item.id}${mode==='profile'?'':`/${mode}`}`;method=mode==='profile'?'PUT':'PATCH'}
      const saved=await api.request(path,{method,body});onSaved(saved,mode)
    })
  }
  return <form className="panel form-panel" onSubmit={save}><div className="panel-heading flush"><div><h2>{title}</h2>{item && <p>{item.full_name} · {item.email}</p>}</div><button type="button" className="text-button" onClick={onClose}>Cancel</button></div><Feedback {...action}/>
    {(mode==='create' || mode==='profile') && <div className="form-grid"><Field label="Full name *"><input name="full_name" required maxLength={150} defaultValue={item?.full_name ?? ''}/></Field><Field label="Email *"><input name="email" type="email" required maxLength={255} defaultValue={item?.email ?? ''}/></Field><Field label={`Phone number${role==='DRIVER'?' *':' (optional)'}`} hint="Country code or Malaysian local number, e.g. +60123456789."><input name="phone_number" type="tel" required={role==='DRIVER'} maxLength={30} defaultValue={item?.phone_number ?? ''}/></Field></div>}
    {(mode==='create' || mode==='role') && <Field label="User role *"><select value={role} onChange={e=>setRole(e.target.value)}>{Object.entries(roleNames).map(([value,title])=><option key={value} value={value}>{title}</option>)}</select></Field>}
    {mode==='role' && <p className="hint">Changing roles ends existing access sessions. Assigned drivers must have their active bookings reassigned first. Before selecting Driver, save a phone number in Edit user details.</p>}
    {mode==='status' && <p className="hint">{item.is_active?'Deactivation blocks access and preserves every request, approval and delivery record. Drivers with active bookings must be reassigned first.':'Reactivation restores eligibility for access. Previously revoked access tokens stay revoked; new access must be issued separately.'}</p>}
    {['role','status'].includes(mode) && <Field label="Reason *"><textarea name="reason" required maxLength={1000} rows={2}/></Field>}
    <div className="form-footer"><span>All changes are recorded.</span><button className={mode==='status' && item.is_active?'danger':'primary'} disabled={action.busy}>{action.busy?'Saving…':mode==='create'?'Create user':'Save changes'}</button></div>
  </form>
}

function UserHistory({api,item,onClose}) {
  const query=useQuery(api,`/config/users/${item.id}/history`)
  return <section className="panel form-panel"><div className="panel-heading flush"><div><h2>User history</h2><p>{item.full_name} · Latest 100 changes, including driver updates from Resources.</p></div><button className="text-button" onClick={onClose}>Close history</button></div><QueryState query={query}>{!query.data?.length?<Empty>No recorded changes yet.</Empty>:<div className="table-wrap"><table><thead><tr><th>When (MYT)</th><th>Changed by</th><th>Details</th></tr></thead><tbody>{query.data.map(record=><tr key={record.id}><td>{timeLabel(record.created_at)}</td><td>{record.actor_name}</td><td>{!record.before_value && <p>Account created</p>}{['full_name','email','phone_number','role','is_active'].filter(key=>record.after_value[key]!==undefined && record.before_value?.[key]!==record.after_value[key]).map(key=><p key={key}>{({full_name:'Name',email:'Email',phone_number:'Phone',role:'Role',is_active:'Status'})[key]}: {display(record.before_value?.[key],key)} → {display(record.after_value[key],key)}</p>)}{record.after_value.reason && <p>Reason: {record.after_value.reason}</p>}</td></tr>)}</tbody></table></div>}</QueryState></section>
}
function display(value,key) { return value==null?'Not provided':key==='is_active'?value?'Active':'Inactive':key==='role'?roleNames[value] ?? value:String(value) }
