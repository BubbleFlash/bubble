/* global document, window, requestAnimationFrame, innerHeight, ResizeObserver, Element, getComputedStyle */
/* eslint no-console: "off" */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import { build, preview } from "vite";

const out = resolve("test-results", "feed-return", new Date().toISOString().replaceAll(/[:.]/g, "-"));
await mkdir(out, { recursive: true });
console.log(out);
const probe = {
  name: "feed-return-probe",
  enforce: "pre",
  transform(source, id) {
    const file = id.replaceAll("\\", "/");
    if (!file.endsWith("/components/FeedWindow.tsx")) return;
    const change = (a,b) => { assert.ok(source.includes(a), a); source = source.replace(a,b); };
    change("let totalDelta = 0;", `let totalDelta = 0;
      const probe = (window as any).feedReturn;
      const topAnchor = start >= 0 ? geometry.indexAt(start) : -1;
    `);
    change("const delta = geometry.measure(index, height);", `const before = geometry.height(index);
        const delta = geometry.measure(index, height);
        probe.heights.push({ time: performance.now(), id: geometry.ids[index], index, before, height, delta, topAnchor, anchor, start });
    `);
    return source;
  },
};
const root = resolve("apps/web");
const outDir = resolve(out,"build");
await build({ root, logLevel:"error", plugins:[probe], build:{outDir} });
const previewServer = await preview({root, build:{outDir}, preview:{host:"127.0.0.1",port:0}});
const origin = "http://127.0.0.1:" + previewServer.httpServer.address().port;
const format = [
  { width:500,height:1400,color:"#188b62" }, { width:1100,height:350,color:"#f59b43" },
  { width:600,height:850,color:"#5ca2df" }, { width:1200,height:550,color:"#d449b0" },
];
for (const pic of format) pic.bytes = await sharp({create:{width:pic.width,height:pic.height,channels:3,background:pic.color}}).png().toBuffer();
const at = "2026-11-28T08:00:00Z";
const author = {id:"author",username:"tester",avatarUrl:null,plus:false};
const idOf = (index,slot) => (index*16+slot+1).toString(16).padStart(32,"0");
const cases = process.argv[2]?.split(",") ?? ["current"];
let browser;
try {
  browser = await chromium.launch({channel:"chrome", headless:process.env.BUBBLE_RETURN_HEADED !== "1"});
  for(const entry of cases) {
    const [variant, profile="desktop"] = entry.split(":");
    assert.equal(variant, "current", "Use current or current:mobile with the product implementation");
    const mobile = profile === "mobile";
    const holdEmbed = !mobile && process.env.BUBBLE_RETURN_HOLD_EMBED === "1";
    const returnStarted = Promise.withResolvers();
    const viewport = mobile ? {width:390,height:850} : {width:1280,height:850};
    const context = await browser.newContext({viewport, hasTouch:mobile, isMobile:mobile, deviceScaleFactor:mobile?2:1, serviceWorkers:"block"});
    const page = await context.newPage();
    const images = new Map();
    const posts = Array.from({length:240},(_,index) => {
      const photoCount = index % 8 === 5 ? 5 : [0,1,2,6].includes(index % 8) ? 1 : 0;
      const imageUrls = Array.from({length:photoCount},(_,slot) => {
        const pic = format[(index + slot) % format.length];
        const hash = idOf(index,slot);
        const manifest = index % 3 !== 0 ? "" : `-p0-${pic.width}-${pic.height}`;
        const url = `/uploads/${hash}${manifest}.png`;
        images.set(url,{...pic,index,slot});
        return url;
      });
      const hasVideo = index % 8 === 3 || index % 8 === 6;
      const imageDimensions = index % 3 === 1 ? Object.fromEntries(imageUrls.map(url => {
        const { width, height } = images.get(url);
        return [url, { width, height }];
      })) : undefined;
      return {id:`ret-${index}`, author, imageUrls, imageUrl:null, imageDimensions, createdAt:at,
        content:`Запись ${index}\n` + (index % 4 === 2 ? "Длинный текст с переносами. ".repeat(48) + "\n" : "") +
          (hasVideo ? `https://youtu.be/${holdEmbed && index === 35 ? "abcdefghijk" : "dQw4w9WgXcQ"}` : ""),
        likeCount:0,likedByMe:false,commentCount:0,repostCount:0,musicAttachments:[],community:null};
    });
    const network = [];
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.hostname === "www.youtube-nocookie.com") {
        if (holdEmbed && url.pathname.endsWith("/abcdefghijk")) await returnStarted.promise;
        await wait(430);
        return route.fulfill({ contentType:"text/html", body:'<body style="margin:0;background:#1f2429;color:white">YouTube test frame</body>' });
      }
      if (url.origin !== origin) return route.abort();
      const pic = images.get(url.pathname);
      if (pic) {
        await wait(250 + pic.index % 5 * 90);
        return route.fulfill({ contentType:"image/png", body:pic.bytes, headers:{"Cache-Control":"no-store"} });
      }
      const path=url.pathname;
      if (!path.startsWith("/api/")) return route.continue();
      let json;
      if (path === "/api/auth/refresh") json={accessToken:"fixture",user:{...author, bio:"", avatarUrl:null, emailVerified:true, role:"user", createdAt:at}};
      else if (path === "/api/posts") json={items:posts,nextCursor:null};
      else if (path === "/api/moderation/notices") json={warnings:[],publishing:null};
      else if (path === "/api/link-preview") json={preview:null};
      else if (/unread/.test(path)) json={count:0};
      else if (path === "/api/server-fundraiser") json={title:"Сбор", current:1,target:3,updatedAt:at};
      else if (path === "/api/profile-presence") json={online:[]};
      else json=[];
      return route.fulfill({json});
    });
    page.on("response",response => {
      if (/\/uploads\/|youtube-nocookie/.test(response.url())) network.push({url:response.url(),status:response.status(),receivedAt:Date.now()});
    });
    await page.addInitScript(variant => {
      const p=window.feedReturn={variant, frames:[],heights:[],writes:[],sizes:[],direction:0,lastInput:-Infinity,phase:"setup",mounts:[]};
      const elemScrollTo=Element.prototype.scrollTo;
      const elemScrollBy=Element.prototype.scrollBy;
      for(const [name,base] of [["scrollTo",elemScrollTo],["scrollBy",elemScrollBy]]) {
        Element.prototype[name]=function(...args) {
          const before=this.scrollTop;
          const result=base.apply(this,args);
          if(this===document.scrollingElement) p.writes.push({time:performance.now(), phase:p.phase,name,before,after:this.scrollTop, requested:args[0]?.top});
          return result;
        };
      }
      window.addEventListener("wheel",e=>{ if(e.deltaY){p.direction=Math.sign(e.deltaY);p.lastInput=performance.now();} },{passive:true,capture:true});
      const media=new ResizeObserver(entries=>{
        for(const entry of entries) p.sizes.push({time:performance.now(),phase:p.phase, id:entry.target.closest("[data-feed-row]")?.dataset.feedRow,
          type:entry.target.classList.contains("link-preview--video") ? "VIDEO_SLOT" : entry.target.tagName, height:entry.contentRect.height});
      });
      const seen = new WeakSet();
      let touchY;
      window.addEventListener("touchstart",e=>{touchY=e.touches[0]?.clientY;},{passive:true,capture:true});
      window.addEventListener("touchmove",e=>{
        const y=e.touches[0]?.clientY;
        if(touchY!==undefined && y!==undefined && Math.abs(y-touchY)>0.5){p.direction=Math.sign(touchY-y);p.lastInput=performance.now();}
        touchY=y;
      },{passive:true,capture:true});
      function frame(time) {
        if(p.phase!=="setup") {
          const rows=[...document.querySelectorAll(".feed-window-row")];
          const top=document.querySelector(".feed-tabs")?.getBoundingClientRect().bottom ?? 0;
          const dock=document.querySelector(".bottom-nav")?.getBoundingClientRect();
          const bottom=dock?.height ? dock.top : innerHeight;
          const visible=[];
          for(const row of rows) {
            if(!seen.has(row)){
              seen.add(row);p.mounts.push({time, phase:p.phase,id:row.dataset.feedRow});
            }
            const rect=row.getBoundingClientRect();
            if(rect.bottom>top && rect.top<bottom) visible.push({id:row.dataset.feedRow,y:rect.top,h:rect.height});
          }
          p.frames.push({time, sampledAt:performance.now(), phase:p.phase,y:window.scrollY, scrollHeight:document.scrollingElement.scrollHeight,mounted:rows.length,top,bottom,visible});
          for(const node of document.querySelectorAll(".image-gallery, .link-preview--video, .link-preview--video iframe")) {
            if(seen.has(node)) continue;
            seen.add(node); media.observe(node);
          }
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    },variant);
    const cdp=await context.newCDPSession(page);
    const pacedTouch = mobile && process.env.BUBBLE_RETURN_TOUCH === "1";
    async function swipe(direction, steps, cadence) {
      const finger = type => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 65, y }] });
      let y = direction > 0 ? 730 : 165;
      await finger("touchStart");
      for (let step = 0; step < steps; step++) {
        y -= direction * 480 / steps;
        await finger("touchMove");
        await wait(cadence);
      }
      await finger("touchEnd");
    }
    if(mobile) await cdp.send("Emulation.setCPUThrottlingRate",{rate:4});
    await page.goto(origin);
    await page.locator(".feed-window").waitFor();
    await page.waitForFunction(()=>+document.querySelector(".feed-window").dataset.feedCount===240);
    await page.evaluate(async()=>{ await document.fonts.ready; window.feedReturn.phase="down"; });
    const align = process.env.BUBBLE_RETURN_ALIGN === "1";
    let downInput="CDP fast wheel";
    if(!mobile) {
      await page.mouse.click(viewport.width/2,360,{button:"middle"});
      await page.mouse.move(viewport.width/2,align ? 638 : 790);
      const native=await page.waitForFunction(()=>window.scrollY>1000,null,{timeout:1600}).then(()=>true,()=>false);
      if(native) {
        downInput="Chrome middle-button autoscroll";
        if (align) await page.waitForFunction(() => {
          const row = document.querySelector('[data-feed-row="ret-40"]');
          return row && row.getBoundingClientRect().top < 480;
        },null,{timeout:24000});
        else await page.waitForFunction(()=>window.scrollY>=18000,null,{timeout:16000});
        await page.mouse.click(viewport.width/2,align ? 638 : 790,{button:"middle"});
      } else {
        await page.keyboard.press("Escape");
      }
    }
    if (pacedTouch) {
      downInput = "CDP touch swipes with fling";
      for (let i = 0; i < 16 && await page.evaluate(() => window.scrollY < 15000); i++) {
        await swipe(1, 5, 6);
        await wait(680);
      }
    } else if(downInput.startsWith("CDP")) await cdp.send("Input.synthesizeScrollGesture",{
      x:viewport.width/2,y:440,yDistance:-18000,speed:9500,preventFling:true,gestureSourceType:"mouse"
    });
    await page.evaluate(()=>{window.feedReturn.phase="turn";});
    await wait(180);
    if (align && !mobile) {
      const target = page.locator('[data-feed-row="ret-40"]');
      await target.waitFor({state:"attached"});
      await target.evaluate(row => window.scrollBy(0,row.getBoundingClientRect().top-190));
      await wait(100);
    }
    const start=await page.evaluate(()=>window.scrollY);
    assert.ok(start>12000,`Fast travel ${start}`);
    const shots=[];
    const frame=({data,metadata,sessionId})=>{
      shots.push({data,metadata});
      void cdp.send("Page.screencastFrameAck",{sessionId}).catch(()=>{});
    };
    cdp.on("Page.screencastFrame",frame);
    await cdp.send("Page.startScreencast",{format:"jpeg",quality:48,maxWidth:viewport.width>600?620:390,maxHeight:600});
    await page.evaluate(()=>{window.feedReturn.phase="up";});
    returnStarted.resolve();
    if (pacedTouch) {
      for (let i = 0; i < 8; i++) {
        await swipe(-1, 20, 30);
        await wait(110);
      }
    } else await cdp.send("Input.synthesizeScrollGesture",{
      x:viewport.width/2,y:430,yDistance:4100,speed:500,preventFling:true,gestureSourceType:"mouse"
    });
    await page.evaluate(()=>{window.feedReturn.phase="settle";});
    await wait(380);
    await cdp.send("Page.stopScreencast");
    const results=await page.evaluate(()=>({...window.feedReturn,end:window.scrollY,timeOrigin:performance.timeOrigin,nativeAnchoring:getComputedStyle(document.scrollingElement).overflowAnchor}));
    await writeFile(resolve(out,entry.replace(":","-")+".json"),JSON.stringify({downInput,start, profile, viewport, network, holdEmbed,...results},null,2));
    await writeFile(resolve(out,entry.replace(":","-")+".screencast.json"),JSON.stringify(shots));
    console.log(entry,downInput,start,results.end,results.frames.length,shots.length);
    assert.ok(start-results.end > (pacedTouch ? 2000 : 3000), `Reverse travel ${start} → ${results.end}`);
    await context.close();
  }
} finally {
  await browser?.close();
  await previewServer.close();
}
