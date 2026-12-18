// Presentation parity: real scoped API reads, genuine operation SSE only, screenshots at desktop and 320px.
// Run against a seeded GP2 test environment, DEMO_ROLE_SWITCH=false. No changes to E-04/E-06 protocols.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const PASSWORD=process.env.GP2_PASSWORD || 'demo';
const PART=process.env.GP2_PART || '';
async function login(page:Page,portal:string,email:string) {
  await page.goto(`/portal/${portal}/login`);
  await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button',{name:'Sign in'}).click();
  await expect(page.getByRole('heading',{name:'Overview'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Signed-in organization'})).toBeVisible();
}
async function capture(page:Page,info:TestInfo,name:string) {
  for(const width of [1440,320]) {
    await page.setViewportSize({width,height:width===320?640:900});
    await page.waitForTimeout(200);
    for (const theme of ['dark','light']) {
      await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
      const result=await new AxeBuilder({page}).include('.gp2-root').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
      expect(result.violations.map(v=>({id:v.id,target:v.nodes[0]?.target})), `${name} ${width}px ${theme}`).toEqual([]);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth), `${name} ${width}px ${theme}`).toBeLessThanOrEqual(1);
    }
    const path=info.outputPath(`${name}-${width}.png`);
    await page.screenshot({path,fullPage:true});
    await info.attach(`${name}-${width}`,{path,contentType:'image/png'});
  }
  await page.setViewportSize({width:1440,height:900});
}
test('party profiles, scoped directories, catalog and filtered links',async({page},info)=>{
  test.setTimeout(240_000);
  await login(page,'ops','dispatcher@wethaq.demo');
  await expect(page.getByRole('region',{name:'Signed-in organization'})).toContainText('Operations');
  await capture(page,info,'ops-overview');
  await page.getByRole('link',{name:'Suppliers',exact:true}).click();
  await expect(page.getByRole('table')).toContainText('SUP-1');
  await capture(page,info,'suppliers');
  await page.getByRole('link',{name:'SUP-1',exact:true}).click();
  await expect(page).toHaveURL(/purchase-orders\?supplierId=SUP-1/);
  await expect(page.getByText('Supplier: SUP-1')).toBeVisible();
  await page.getByRole('link',{name:'Carriers',exact:true}).click();
  await expect(page.getByRole('table')).toContainText('CAR-1');
  await capture(page,info,'carriers');
  await page.getByRole('link',{name:'CAR-1',exact:true}).click();
  await expect(page).toHaveURL(/shipments\?carrierId=CAR-1/);
  await page.getByRole('link',{name:'Parts catalog'}).click();
  await expect(page.getByRole('table')).toContainText('SP-001');
  await expect(page.getByRole('button',{name:'Open',exact:true})).toHaveCount(0);
  await page.getByRole('searchbox',{name:'Search'}).fill('SP-001');
  await expect(page.getByRole('table').getByRole('row')).toHaveCount(2);
  await capture(page,info,'catalog');
  await page.getByRole('button',{name:'Sign out'}).click();
  await login(page,'supplier','supplier1@wethaq.demo');
  await expect(page.getByRole('region',{name:'Signed-in organization'})).toContainText('SUP-1');
  await capture(page,info,'supplier-overview');
  await login(page,'delivery','carrier1@wethaq.demo');
  await expect(page.getByRole('region',{name:'Signed-in organization'})).toContainText('CAR-1');
  await capture(page,info,'delivery-overview');
  await login(page,'unit','unita@wethaq.demo');
  await expect(page.getByRole('region',{name:'Signed-in organization'})).toContainText('LOC-DS');
  await capture(page,info,'unit-overview');
});
test('genuine operation notice, detail, read mark and next user isolation',async({page},info)=>{
  test.setTimeout(120_000);
  test.skip(!PART,'GP2_PART must be authorized for LOC-DS');
  await login(page,'unit','unita@wethaq.demo');
  await expect(page.getByRole('button',{name:'Notifications, 0 unread'})).toBeVisible();
  await page.getByRole('link',{name:'New request'}).first().click();
  await page.getByRole('combobox',{name:'Part',exact:true}).selectOption(PART);
  await page.getByLabel('Quantity').fill('1');
  await page.getByLabel('Reason code').selectOption('SCHEDULED_MAINTENANCE');
  await page.getByLabel('Details').fill('Synthetic parity notification test request');
  await page.getByRole('button',{name:'Submit request'}).click();
  await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger',{timeout:30000});
  await expect(page.getByRole('button',{name:'Notifications, 1 unread'})).toBeVisible({timeout:15000});
  await page.getByRole('button',{name:'Notifications, 1 unread'}).click();
  await expect(page.getByRole('link',{name:/Your operation was committed/})).toBeVisible();
  await capture(page,info,'notifications');
  await page.getByRole('button',{name:'Mark all read'}).click();
  await expect(page.getByRole('button',{name:'Notifications, 0 unread'})).toBeVisible();
  await page.getByRole('link',{name:/Your operation was committed/}).click();
  await expect(page.getByRole('heading',{name:'Operation detail'})).toBeVisible();
  await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger');
  await capture(page,info,'operation-detail');
  await page.getByRole('button',{name:'Sign out'}).click();
  await login(page,'unit','unit@wethaq.demo');
  await page.getByRole('button',{name:'Notifications, 0 unread'}).click();
  await expect(page.getByText('No notifications yet.')).toBeVisible();
});

test('each changed list has labelled controls and responsive screenshots', async ({page},info)=>{
  test.setTimeout(300_000);
  const groups:[string,string,string[]][]=[
    ['ops','management@wethaq.demo',['approvals','cancellations','fulfilment','shipments','purchase-needs','purchase-orders','inbound','discrepancies']],
    ['unit','unita@wethaq.demo',['requests','shipments','discrepancies']],
    ['supplier','supplier1@wethaq.demo',['purchase-orders','shipments']],
    ['delivery','carrier1@wethaq.demo',['assignments']]
  ];
  for(const [portal,email,paths] of groups){
    await login(page,portal,email);
    for(const path of paths){
      await page.goto(`/portal/${portal}/${path}`);
      await expect(page.getByRole('searchbox',{name:'Search'})).toBeVisible();
      await expect(page.getByRole('combobox',{name:'Sort',exact:true})).toBeVisible();
      await capture(page,info,`${portal}-${path}`);
    }
  }
});

test('unit timeline lists two linked purchase orders and supplier dates', async ({page},info)=>{
  test.setTimeout(120_000);
  const requestId=process.env.GP2_PARITY_REQUEST;
  test.skip(!requestId,'GP2_PARITY_REQUEST must identify a waiting request with two linked purchase orders');
  await login(page,'unit','unita@wethaq.demo');
  await page.goto(`/portal/unit/requests/${requestId}`);
  const linked=page.locator('.gp2-linked-orders');
  await expect(linked).toBeVisible();
  await expect(linked.getByRole('listitem')).toHaveCount(2);
  await expect(linked).toContainText('No date yet');
  await expect(linked).toContainText('Expected:');
  await capture(page,info,'linked-orders');
});
