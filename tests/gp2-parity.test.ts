import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListToolbar } from '../src/gp2/components';
import { requestClosed, needClosed, orderClosed, shipmentClosed, discrepancyClosed, assignmentClosed, openClosed, filterList, truncationNote } from '../src/gp2/listFilters';
import type { PortalUser, PortalEvent } from '../src/gp2/api';
import { loadNotices, saveNotices, clearNotices, receiveNotice, mapNotice, markNoticesRead, noticeKey } from '../src/gp2/notices';

const user = (id: string, portal: PortalUser['portal'] = 'unit', roles = ['Requester']): PortalUser => ({ id, portal, roles, name: id, email: id, scope: { unit: 'LOC-DS' } });
const event = (id: number, props: Partial<PortalEvent> = {}): PortalEvent => ({ id, kind: 'operation', operationId: 'op-1', state: 'committed', ...props });
const storage = () => {
  const values = new Map<string,string>();
  return { get length() { return values.size; }, key: (i: number) => [...values.keys()][i] ?? null, getItem: (k: string) => values.get(k) ?? null, setItem: (k: string,v: string) => { values.set(k,v); }, removeItem: (k: string) => { values.delete(k); } };
};

describe('Presentation list controls', () => {
  it('classifies existing terminal and active request and need states', () => {
    for (const status of ['Rejected','Cancelled','Closed – Fulfilled','Closed – Settled']) expect(requestClosed({status})).toBe(true);
    for (const status of ['Submitted','Reserved','Partially Received','Awaiting Procurement']) expect(requestClosed({status})).toBe(false);
    for (const status of ['Rejected','Closed – Covered','Closed – Partially Fulfilled','Closed – Purchase Rejected']) expect(needClosed({status})).toBe(true);
    for (const status of ['Raised','Approved','Partially Ordered','Ordered']) expect(needClosed({status})).toBe(false);
  });
  it('uses the existing remaining quantities and carrier state for other lists', () => {
    expect(orderClosed({open:0})).toBe(true); expect(orderClosed({open:1})).toBe(false);
    expect(discrepancyClosed({open:0})).toBe(true); expect(discrepancyClosed({open:1})).toBe(false);
    expect(shipmentClosed({awaiting:0,status:'Received'})).toBe(true);
    expect(shipmentClosed({awaiting:1,status:'Partially Received'})).toBe(false);
    expect(shipmentClosed({awaiting:null,status:'Cancelled'})).toBe(true);
    expect(shipmentClosed({awaiting:null,status:'In Transit'})).toBe(false);
    expect(assignmentClosed({deliveryConfirmed:true,received:false})).toBe(true);
    expect(assignmentClosed({deliveryConfirmed:false,received:true})).toBe(true);
    expect(assignmentClosed({deliveryConfirmed:false,received:false})).toBe(false);
  });
  it('searches loaded rows, filters, sorts both directions without mutating source; FIFO stays in server order', () => {
    const rows = [{id:'PN-1', status:'Raised', date:1},{id:'PN-2',status:'Closed – Covered',date:2},{id:'PN-3',status:'Approved',date:3}];
    const cfg = { search: (r: typeof rows[number]) => [r.id,r.status], orderBy: (r: typeof rows[number]) => r.date, filters: openClosed(needClosed) };
    expect(filterList(rows,cfg,' pn ','Open','Newest').map(r=>r.id)).toEqual(['PN-3','PN-1']);
    expect(filterList(rows,cfg,'','All','Oldest').map(r=>r.id)).toEqual(['PN-1','PN-2','PN-3']);
    expect(filterList(rows,cfg,'PN-2','Closed','FIFO')).toEqual([rows[1]]);
    expect(rows.map(r=>r.id)).toEqual(['PN-1','PN-2','PN-3']);
  });
  it('does not render status filter for catalog and visibly explains truncation', () => {
    const props = { search:'', setSearch:()=>{}, filter:'Open', setFilter:()=>{}, orders:['Newest','Oldest'] as const, order:'Newest' as const, setOrder:()=>{}, count:200, truncated:true };
    const html = renderToStaticMarkup(React.createElement(ListToolbar,{...props,orders:[...props.orders]}));
    expect(html).not.toContain('aria-pressed');
    expect(html).toContain(truncationNote(200)); expect(html).toContain('type="search"');
    const full = renderToStaticMarkup(React.createElement(ListToolbar,{...props,orders:[...props.orders],filters:['Open','All'],truncated:false}));
    expect(full).toContain('aria-pressed="true"'); expect(full).not.toContain('older records');
  });
});

describe('SSE notice bell', () => {
  it('maps only the current DTO, not assignments or unknown event types', () => {
    const a=user('A');
    expect(mapNotice(a,event(1))?.message).toBe('Your operation was committed');
    expect(mapNotice(a,event(2,{state:'rejected',rule:'SOD_VIOLATION'}))?.message).toContain('SOD_VIOLATION');
    expect(mapNotice(a,event(3,{kind:'projection'}))).toBeNull();
    expect(mapNotice(a,event(4,{kind:'new-assignment'}))).toBeNull();
    expect(mapNotice(a,event(8,{state:'toString' as PortalEvent['state']}))).toBeNull();
    expect(mapNotice(a,event(9,{state:'__proto__' as PortalEvent['state']}))).toBeNull();
    expect(mapNotice(a,event(10,{state:'pending' as PortalEvent['state']}))).toBeNull();
    expect(mapNotice(a,event(5,{kind:'reconciliation'}))).toBeNull();
    expect(mapNotice(user('W','ops',['Warehouse']),event(6,{kind:'reconciliation'}))).toBeNull();
    expect(mapNotice(user('M','ops',['Management']),event(7,{kind:'reconciliation'}))?.href).toBe('/portal/ops/reconciliation');
  });
  it('persists last SSE ID, ignores replay, caps at 20 and clears unread count', () => {
    const st=storage(), a=user('A'); let state=loadNotices(st,a);
    state=receiveNotice(state,a,event(1)); saveNotices(st,a,state);
    state=receiveNotice(loadNotices(st,a),a,event(1)); expect(state.items).toHaveLength(1);
    for(let i=2;i<=22;i++) state=receiveNotice(state,a,event(i));
    expect(state.lastId).toBe(22); expect(state.items).toHaveLength(20);
    expect(markNoticesRead(state).items.filter(n=>!n.read)).toHaveLength(0);
  });
  it('clears a signed-out user before another user, isolates portals and invalidates role changes', () => {
    const st=storage(), a=user('A'), b=user('B');
    saveNotices(st,a,receiveNotice(loadNotices(st,a),a,event(1)));
    clearNotices(st,'unit'); expect(loadNotices(st,b).items).toEqual([]); expect(st.getItem(noticeKey(a))).toBeNull();
    saveNotices(st,a,receiveNotice(loadNotices(st,a),a,event(2)));
    expect(loadNotices(st,b).items).toEqual([]); expect(st.getItem(noticeKey(a))).toBeNull();
    const m=user('M','ops',['Management']); saveNotices(st,m,receiveNotice(loadNotices(st,m),m,event(3,{kind:'reconciliation'})));
    expect(loadNotices(st,b).items).toEqual([]);
    expect(loadNotices(st,user('M','ops',['Warehouse'])).items).toEqual([]);
  });
});
