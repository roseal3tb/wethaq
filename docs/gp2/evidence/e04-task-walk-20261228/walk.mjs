// One machine walk of the six E-04 tasks through the portal screens, for data prepared with evaluation/gf/e04-prep.mjs.
// It checks that the data and the screens work and counts the shortest path. It is not a usability result.
//   PASS=... [WEB=...] [OUT=folder] [CHROMIUM=path] [ONLY=T1,T4] node walk.mjs <nn> <T2 request> <T3 shipment> <T4 request> <T5 need> <T6 discrepancy>
// The tasks run at the same moment unless ONLY names one; a session never does that (see README.md).
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/')('@playwright/test');
const OUT=process.env.OUT ?? '.';
const WEB=process.env.WEB??'http://localhost:8180', PASS=process.env.PASS;
const [k,RA2,SH1,RA1,PN,DSC]=process.argv.slice(2); const S=`UX${k}-S`;
const b=await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}); 
const later=new Date(Date.now()+30*864e5).toISOString().slice(0,10);
async function task(name,portal,email,fn){
  const page=await (await b.newContext({viewport:{width:1440,height:900}})).newPage(); page.setDefaultTimeout(9000);
  const steps=[]; const st=t=>steps.push(t);
  try{
    await page.goto(`${WEB}/portal/${portal}/login`); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(PASS); await page.getByRole('button',{name:'Sign in'}).click();
    await page.waitForURL(u=>!u.pathname.endsWith('login')); await page.getByRole('navigation').first().waitFor();
    const t0=Date.now(); const r=await fn(page,st); await page.screenshot({path:`${OUT}/${name}.png`,fullPage:true});
    console.log('OK  ',name,steps.length,'steps',Date.now()-t0,'ms',steps.join(' > '),r??'');
  }catch(e){ await page.screenshot({path:`${OUT}/${name}-fail.png`,fullPage:true}); console.log('FAIL',name,steps.join(' > '),e.message.split('\n').slice(0,3).join(' | ')); }
  await page.context().close();
}
const nav=(p,n)=>p.getByRole('navigation').getByRole('link',{name:n}).first().click();
const ok=async p=>{const c=p.getByTestId('operation-status').last(); await c.getByText('Confirmed on ledger',{exact:true}).waitFor({timeout:30000});};
const jobs={
T1:()=>task('T1','unit','unita@wethaq.demo',async(p,st)=>{ await nav(p,/New request/); st('New request'); await p.getByLabel('Part',{exact:true}).selectOption(`UX${k}-A`); st('part'); await p.getByLabel('Quantity',{exact:true}).fill('3'); st('quantity');
  await p.getByLabel('Reason code').selectOption('SCHEDULED_MAINTENANCE'); await p.getByLabel('Details').fill('Scheduled maintenance of three pumps'); st('reason code+details'); await p.getByRole('button',{name:'Submit request'}).click(); st('Submit'); await ok(p);}),
T2:()=>task('T2','ops','management@wethaq.demo',async(p,st)=>{ await nav(p,/Approvals/); st('Approvals'); await p.getByRole('row',{name:new RegExp(RA2)}).getByRole('link',{name:'Review'}).click(); st('request'); await p.getByLabel(/I have read the warning/).check(); await p.getByLabel(/Reason for approving/).fill('Third generator, confirmed with the unit'); st('warning+reason'); await p.getByRole('button',{name:'Approve',exact:true}).click(); st('Approve'); await ok(p);}),
T3:()=>task('T3','unit','unita@wethaq.demo',async(p,st)=>{ await nav(p,/Shipments/); st('Shipments'); await p.getByRole('link',{name:new RegExp(SH1)}).first().click(); st('shipment'); await p.getByLabel('Accepted',{exact:true}).fill('1'); await p.getByLabel(/Final count/).check(); st('quantity+final'); await p.getByLabel(/^Accepted serial/).fill(`${S}-1`); await p.getByLabel(/^Listed but missing/).fill(`${S}-2`); await p.getByLabel(/arrived but are not/).fill(`${S}-X9`); await p.getByLabel(/Note on damage/).fill('X9 came in place of S-2'); st('serials+note'); await p.getByRole('button',{name:'Record receipt'}).click(); st('Record receipt'); await ok(p);}),
T4:()=>task('T4','ops','dispatcher@wethaq.demo',async(p,st)=>{ await nav(p,/Fulfil/); st('Fulfilment'); await p.getByRole('link',{name:`Dispatch ${RA1}`}).click(); st('dispatch screen'); const q=await p.getByLabel('Quantity to dispatch').inputValue(); await p.getByRole('button',{name:'Dispatch',exact:true}).click(); st('Dispatch'); await ok(p); await p.screenshot({path:`${OUT}/T4-dispatched.png`,fullPage:true}); const hasCarrier=await p.getByText(/carrier/i).count();
  return `prefilled qty ${q}, word carrier on dispatch screen: ${hasCarrier}`;}),
T5:()=>task('T5','ops','procurement@wethaq.demo',async(p,st)=>{ await nav(p,/needs/i); st('Needs'); await p.getByRole('link',{name:new RegExp(PN)}).first().click(); st('need'); const q=await p.getByLabel('Quantity',{exact:true}).inputValue(); await p.getByLabel('Supplier',{exact:true}).selectOption('SUP-1'); await p.getByLabel('Expected delivery').fill(later); st('supplier+date'); await p.getByRole('button',{name:'Issue order'}).click(); st('Issue'); await ok(p); return `prefilled qty ${q}`;}),
T6:()=>task('T6','ops','management@wethaq.demo',async(p,st)=>{ await nav(p,/Discrepancies/); st('Discrepancies'); await p.getByRole('link',{name:new RegExp(DSC)}).first().click(); st('discrepancy'); await p.locator('input[name=rs][value='+(process.env.T6||'Settle')+']').check(); const cb=p.getByLabel(new RegExp(`${S}-3`)); if(await cb.count()) await cb.first().check(); await p.getByLabel('Decision note').fill('Declared lost after a search'); st('resolution+note'); await p.getByRole('button',{name:'Resolve',exact:true}).click(); st('Resolve'); await ok(p);}),
};
await Promise.all((process.env.ONLY?.split(',')??Object.keys(jobs)).map(j=>jobs[j]())); await b.close();
