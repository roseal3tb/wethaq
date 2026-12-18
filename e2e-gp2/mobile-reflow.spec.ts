// Focused regression for the mobile widths detected in the full role sweep.
import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const PASS=process.env.GP2_PASSWORD||'demo';
for (const [portal,email,routes] of [
  ['ops','dispatcher@wethaq.demo',['fulfilment','suppliers','carriers','catalog']],
  ['ops','procurement@wethaq.demo',['discrepancies','suppliers','purchase-orders']],
  ['ops','management@wethaq.demo',['approvals','discrepancies','fulfilment','suppliers','policies','settings']],
  ['supplier','supplier1@wethaq.demo',['purchase-orders','shipments']],
] as const){
  test(`Mobile reflow and controls as ${email}`,async({page},info)=>{
    test.setTimeout(180000);
    await page.goto('/portal/'+portal+'/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button',{name:'Sign in'}).click();
    await expect(page.getByRole('heading',{name:'Overview'})).toBeVisible();
    for(const route of routes){
      await page.setViewportSize({width:1440,height:900});
      await page.goto('/portal/'+portal+'/'+route);
      await expect(page.getByRole('heading',{level:1})).toBeVisible();
      if(!['policies','settings','suppliers','carriers'].includes(route)) await expect(page.getByRole('searchbox')).toBeVisible();
      await page.waitForFunction(()=>!document.querySelector('.gp2-root [aria-busy="true"]'));
      for(const theme of ['light','dark']){
        await page.evaluate(t=>{localStorage.setItem('wethaq.theme',t);document.documentElement.dataset.theme=t},theme);
        await page.setViewportSize({width:320,height:640});
        // The viewport update and all CSS/media queries must have completed before inspecting layout.
        await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),route+' '+theme).toBeLessThanOrEqual(1);
        expect(await page.locator('.main-area').evaluate(e=>Math.round(e.getBoundingClientRect().left)),route+' main-area offset').toBe(0);
        const violations=await new AxeBuilder({page}).include('.gp2-root').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
        expect(violations.violations.map(v=>({id:v.id,target:v.nodes[0]?.target})),route+' '+theme).toEqual([]);
        const region=page.getByRole('region').filter({has:page.getByRole('table')}).first();
        if(await region.count()){
          const d=await region.evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth}));
          if(d.scroll>d.width){await region.focus();await page.keyboard.press('ArrowRight');await expect.poll(()=>region.evaluate(e=>e.scrollLeft)).toBeGreaterThan(0);}
        }
        await page.screenshot({path:info.outputPath(route+'-320-'+theme+'.png'),fullPage:true});
        await page.setViewportSize({width:1440,height:900});
      }
    }
  });
}
