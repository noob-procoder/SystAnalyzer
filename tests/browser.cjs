const {chromium} = require(process.env.ATLAS_PLAYWRIGHT || "playwright");
const {spawn} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
async function main(){
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"atlas-browser-"));
const server=spawn("python",["-u","app.py","--port","0","--db",path.join(tmp,"ui.sqlite3")],{cwd:path.resolve(__dirname,".."),windowsHide:true});
let browser;
try{
const url=await new Promise((resolve,reject)=>{server.stdout.once("data",d=>{const m=String(d).match(/http:\/\/127\.0\.0\.1:\d+/);m?resolve(m[0]):reject(Error(String(d)))});server.once("error",reject);server.once("exit",code=>reject(Error("Server exited "+code)))});
browser=await chromium.launch({headless:true,...(process.env.ATLAS_BROWSER?{executablePath:process.env.ATLAS_BROWSER}:{})});
const page=await browser.newPage({viewport:{width:1440,height:960}});
const errors=[];page.on("pageerror",e=>errors.push(e.message));page.setDefaultTimeout(8000);
await page.goto(url);
const btn=(name,scope=page)=>scope.getByRole("button",{name,exact:true});
const dialog=page.locator("dialog[open]");
async function save(name){await btn(name,dialog).click();await dialog.waitFor({state:"hidden"})}
async function visit(hash){await page.goto(url+"/#"+hash);await page.waitForSelector("main.content")}
async function role(name){await page.locator("button.profile").click();await dialog.getByLabel("Persona").selectOption(name);await save("Switch persona")}
await page.getByRole("heading",{name:"Infrastructure overview"}).waitFor();
assert.equal(await page.locator(".graphnode").count(),6);
await btn("Propose step").click();await dialog.getByLabel("Deployment unit").selectOption("route");
await dialog.getByLabel("Step title").fill("Align the workload route");
await dialog.getByLabel("Evidence and planned change").fill("Restore the approved BGP propagation setting.");
await dialog.locator('input[type=file]').setInputFiles({name:"change.txt",mimeType:"text/plain",buffer:Buffer.from("network review")});
await save("Save proposal");await btn("Align the workload route").click();await save("Submit for validation");
await role("Alex Morgan");await visit("reviews");await btn("Align the workload route").click();
await dialog.getByLabel("Review rationale").fill("Route requirements checked.");await save("Record decision");
await role("Maya Chen");await visit("planner");await btn("Align the workload route").click();
await dialog.getByLabel("Pipeline run or deployment reference").fill("pipeline-204");await save("Record deployment");
await visit("overview");await btn("Sync inventory").click();await dialog.getByRole("button",{name:/Import inventory JSON/}).click();
const editor=dialog.getByLabel("Inventory JSON",{exact:true});
const inventory=JSON.parse(await editor.inputValue());
inventory.observedAt=new Date().toISOString();inventory.resources.find(r=>r.binding.includes("/routeTables/")).properties["properties.disableBgpRoutePropagation"]=true;
await editor.fill(JSON.stringify(inventory));await save("Import and validate");
assert.match(await page.locator(".metrics").innerText(),/5 of 6 units verified/);
await visit("planner");await btn("Align the workload route").click();await btn("Submission evidence",dialog).click();
await dialog.getByRole("heading",{name:"Historical comparison"}).waitFor();assert.match(await dialog.innerText(),/Route table · Drift/);await btn("Close dialog",dialog).click();
await visit("blueprint");await btn("Edit blueprint").click();const draft=dialog.getByLabel("Blueprint JSON",{exact:true});const design=JSON.parse(await draft.inputValue());design.name="Engineering rollout";await draft.fill(JSON.stringify(design));await save("Save blueprint draft");await role("Alex Morgan");await btn("Review draft").click();await save("Publish baseline");
await visit("topology");await btn("Observed").click();assert.equal(await page.locator(".graphnode").count(),5);
await page.setViewportSize({width:390,height:844});await page.reload();await btn("Open menu").click();await page.locator("nav").getByRole("link",{name:"Deployment units"}).click();await page.getByLabel("Search units").fill("Traffic");await btn("Traffic routing").click();await dialog.getByRole("heading",{name:"Traffic routing"}).waitFor();
assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
assert.deepEqual(errors,[]);console.log("Browser workflow passed: proposal, attachment, review, deploy, verify, history, baseline publication, observed map and mobile navigation.");
}finally{if(browser)await browser.close();server.kill()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
