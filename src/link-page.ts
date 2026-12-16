export function page(nonce: string, config: { issuer: string; key: string; client: string; callback: string }) {
  return `<!doctype html><html lang="el"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Σύνδεση Yahoo · Mail MCP</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#eff4f7;color:#132b44;font:16px/1.5 system-ui;display:grid;min-height:100svh;place-items:center}
main{width:min(440px,93vw);background:white;border:1px solid #d6e0e8;padding:clamp(20px,5vw,36px);border-radius:22px;box-shadow:0 12px 55px #18324910}
strong{color:#006e66;letter-spacing:1px}h1{font-size:26px;line-height:1.2}p{color:#415972;overflow-wrap:anywhere}
input,button{width:100%;font:inherit;border-radius:10px;padding:12px;margin:6px 0;border:1px solid #98acbc}
button{color:white;background:#006e66;border:0;cursor:pointer;font-weight:600}button:disabled{opacity:.5}
.alt{background:#edf3f7;color:#19354b}#notice{color:#874211}#notice:empty{display:none}
</style><main><strong>MAIL MCP</strong><h1>Σύνδεση Yahoo</h1>
<p>Το ChatGPT θα βλέπει τη διεύθυνσή σου και τη λίστα φακέλων. Δεν θα μπορεί να ανοίγει, να αλλάζει ή να στέλνει μηνύματα.</p>
<form id="start"><label>Διεύθυνση Yahoo<input id="email" type="email" autocomplete="email" required></label>
<button>Στείλε μου κωδικό σύνδεσης</button></form>
<form id="verify" hidden><label>Κωδικός που έλαβες στο email<input id="otp" inputmode="numeric" autocomplete="one-time-code" required></label><button>Επαλήθευση</button></form>
<form id="save" hidden><p>Δημιούργησε κωδικό εφαρμογής στις ρυθμίσεις ασφαλείας του Yahoo. Θα ελέγξουμε τους φακέλους και θα τον αποθηκεύσουμε κρυπτογραφημένο μέχρι να αποσυνδεθείς.</p>
<label>Κωδικός εφαρμογής Yahoo (16 χαρακτήρες)<input type="password" id="pass" autocomplete="off" required maxlength="64"></label><button>Έλεγχος και αποθήκευση</button></form>
<section id="ready" hidden><p id="status"></p><div id="consent" hidden><p id="scope"></p><button id="yes">Επιτρέπω την πρόσβαση</button><button id="no" class="alt">Απόρριψη</button></div>
<button id="remove" class="alt">Αποσύνδεση και διαγραφή κωδικού</button></section>
<p role="status" id="notice"></p></main>
<script nonce="${nonce}">
const cfg=${JSON.stringify(config).replaceAll("<","\\u003c")};
const el=id=>document.getElementById(id);
const aid=new URLSearchParams(location.search).get("authorization_id");
let token="", email="", next="";
const path="/oauth/authorizations/"+encodeURIComponent(aid);
function show(id){for(const k of ["start","verify","save","ready"])el(k).hidden=k!==id}
async function request(path,body){
 const api=path==="/api/link";
 const headers={"Content-Type":"application/json"};
 if(!api)headers.apikey=cfg.key;
 if(token)headers.Authorization="Bearer "+token;
 const res=await fetch(api?path:cfg.issuer+path,{method:body?"POST":"GET",headers,
 body:body?JSON.stringify(body):undefined,redirect:"error",cache:"no-store"});
 if(!res.ok)throw Error(res.status===422&&api?"Έλεγξε τον κωδικό εφαρμογής Yahoo.":"Η ενέργεια απέτυχε. Έλεγξε τα στοιχεία σου ή δοκίμασε ξανά.");
 return res.json()
}
function bind(id,fn){
 const node=el(id);
 node.addEventListener(node.tagName==="FORM"?"submit":"click",async e=>{
 e.preventDefault();el("notice").textContent="";
 const buttons=document.querySelectorAll("button");buttons.forEach(b=>b.disabled=true);
 try{await fn()}catch(err){el("notice").textContent=err.message}
 finally{buttons.forEach(b=>b.disabled=false)}
 })
}
function redirect(url){
 const u=new URL(url);
 if(u.origin+u.pathname!==cfg.callback||u.username||u.password||u.hash)throw Error("Μη έγκυρη επιστροφή.");
 location.replace(u.href)
}
async function ready(info){
 show("ready");el("status").textContent=email+" · "+info;
 if(!aid)return;
 if(!/^[a-zA-Z0-9_-]{1,160}$/.test(aid))throw Error("Άκυρο αίτημα σύνδεσης.");
 const d=await request(path);
 if(d.redirect_url){redirect(d.redirect_url);return}
 if(d.client.id!==cfg.client||d.redirect_uri!==cfg.callback||d.authorization_id!==aid)
 throw Error("Μη εγκεκριμένη εφαρμογή.");
 el("scope").textContent=d.client.name+" ζητά πρόσβαση στους φακέλους και στοιχεία ταυτότητας ("+d.scope+").";
 el("consent").hidden=false
}
bind("start",async()=>{email=el("email").value.trim();
 await request("/otp",{email,create_user:false});show("verify")});
bind("verify",async()=>{
 const auth=await request("/verify",{email,token:el("otp").value.trim(),type:"email"});
 el("otp").value="";token=auth.access_token;
 const s=await request("/api/link",{action:"status"});
 if(s.linked)await ready("Συνδεδεμένο");else show("save")
});
bind("save",async()=>{
 const password=el("pass").value;el("pass").value="";
 const r=await request("/api/link",{action:"create",password});
 await ready("Φάκελοι "+r.count+" · INBOX "+(r.inbox?"ναι":"όχι"))
});
for(const [id,action] of [["yes","approve"],["no","deny"]])
 bind(id,async()=>redirect((await request(path+"/consent",{action})).redirect_url));
bind("remove",async()=>{
 if(!confirm("Να διαγραφεί ο αποθηκευμένος κωδικός εφαρμογής Yahoo;"))return;
 const result=await request("/api/link",{action:"remove"});
 token="";show("start");el("consent").hidden=true;
 el("notice").textContent=result.revoked?"Αποσυνδέθηκες.":"Ο κωδικός διαγράφηκε. Δεν επιβεβαιώθηκε η ανάκληση OAuth."
});
</script></html>`;
}
