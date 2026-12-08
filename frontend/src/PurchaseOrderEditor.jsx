import {useState} from 'react'
import {Field} from './components'
import {purchaseOrders} from './model'

export default function PurchaseOrderEditor({initial}) {
  const [state,setState]=useState(()=>{
    const values=purchaseOrders(initial),rows=(values.length?values:['']).map((value,id)=>({id,value}))
    return {rows,nextId:rows.length}
  })
  function remove(id) {
    setState(previous=>{
      const rows=previous.rows.filter(row=>row.id!==id)
      return rows.length?{...previous,rows}:{rows:[{id:previous.nextId,value:''}],nextId:previous.nextId+1}
    })
  }
  return <fieldset className="purchase-order-editor field wide"><legend>Glocomp Purchase Order No. (optional)</legend>
    <p className="hint">Glocomp’s purchase orders issued to suppliers. Add each PO separately; duplicate numbers are removed when saved.</p>
    {state.rows.map((row,index)=><div className="purchase-order-row" key={row.id}>
      <Field label={`Purchase order ${index+1}`}><input name="po_numbers" defaultValue={row.value} maxLength={100} placeholder="e.g. PO 1062513"/></Field>
      <button type="button" className="secondary compact" aria-label={`Remove purchase order ${index+1}`} onClick={()=>remove(row.id)}>Remove</button>
    </div>)}
    <button type="button" className="secondary compact" disabled={state.rows.length>=50} onClick={()=>setState(previous=>({rows:[...previous.rows,{id:previous.nextId,value:''}],nextId:previous.nextId+1}))}>＋ Add PO</button>
  </fieldset>
}
