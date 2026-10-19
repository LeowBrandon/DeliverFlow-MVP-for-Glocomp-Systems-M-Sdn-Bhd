import { cloneElement, useId } from 'react'
import { label } from './model'

export function Icon({name, size = 19}) {
  const paths = {grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z', truck: 'M2 6h12v12H2z M14 10h4l4 4v4h-8 M5 18a2 2 0 1 0 4 0 M16 18a2 2 0 1 0 4 0', list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01', check: 'm4 12 5 5L20 6', calendar: 'M4 5h16v16H4z M8 2v6 M16 2v6 M4 10h16', settings: 'M4 7h16 M4 17h16 M8 4v6 M16 14v6', arrow: 'M5 12h14 m-5-5 5 5-5 5', logout: 'M9 4H4v16h5 M10 12h11 m-4-4 4 4-4 4', plus: 'M12 5v14 M5 12h14', refresh: 'M20 7v5h-5 M4 17v-5h5 M5 8a8 8 0 0 1 13-2l2 3 M4 15l2 3a8 8 0 0 0 13-2', lock: 'M6 10h12v11H6z M8 10V6a4 4 0 0 1 8 0v4', clock: 'M12 7v5l3 2 M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20'}
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.list}/></svg>
}
export function Badge({value}) { return <span className={`badge status-${String(value).toLowerCase()}`}>{label(value)}</span> }
export function Feedback({error, notice}) { return <>{error && <div className="alert error" role="alert">{error}</div>}{notice && <div className="alert success" role="status">{notice}</div>}</> }
export function QueryState({query, children}) {
  if (query.loading) return <div className="empty" role="status"><span className="spinner"/> Loading records…</div>
  if (query.error) return <div className="empty"><Feedback error={query.error}/><button className="secondary" onClick={query.reload}>Try again</button></div>
  return children
}
export function Empty({title = 'No records yet', children}) { return <div className="empty"><span className="empty-icon"><Icon name="list" size={25}/></span><h3>{title}</h3><p>{children}</p></div> }
export function PageHeading({eyebrow, title, children, action}) { return <div className="page-heading"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1>{children && <p>{children}</p>}</div>{action}</div> }
export function Field({label: title, children, hint, wide = false}) {
  const generatedId = useId()
  const id = children.props.id ?? generatedId
  return <div className={`field${wide ? ' wide' : ''}`}><label htmlFor={id}>{title}</label>{cloneElement(children, {id, 'aria-describedby': hint ? `${id}-hint` : undefined})}{hint && <small id={`${id}-hint`}>{hint}</small>}</div>
}
export function Refresh({onClick, disabled}) { return <button type="button" className="secondary compact" onClick={onClick} disabled={disabled}><Icon name="refresh" size={16}/>Refresh</button> }
