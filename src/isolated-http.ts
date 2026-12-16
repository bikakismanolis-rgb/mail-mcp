import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { authorization, client, config, connect, csrf, discovery, exchange, revoke } from "./isolated.js";
type Req=IncomingMessage & {body?:unknown};
const params=z.record(z.string(),z.string().max(4096));
export async function oauth(req:Req,res:ServerResponse,endpoint:"authorize"|"token"|"revoke"|"metadata"){
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Content-Type-Options","nosniff");
  function reply(status:number,body:unknown){
    res.writeHead(status,{"Content-Type":"application/json"});
    res.end(JSON.stringify(body));
  }
  if(process.env.CLOUD_PROVIDER!=="isolated"||process.env.CLOUD_ENABLED!=="true")return reply(404,{});
  try{
    const c=config();
    if(endpoint==="metadata")return reply(200,discovery(c));
    const q=new URL(req.url??"/",c.issuer).searchParams;
    if(endpoint==="authorize" && req.method==="GET"){
      const unlink=q.get("manage")==="1";
      if(!unlink)authorization(c,q);
      const nonce=randomBytes(32).toString("base64url");
      res.setHeader("Set-Cookie","__Host-mail="+nonce+"; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax");
      res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com");
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
      return res.end(`<!doctype html><html lang="el"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Mail MCP · Yahoo</title>
<style>body{background:#edf4f6;display:grid;min-height:100svh;place-items:center;margin:0;color:#163349;font:16px/1.5 system-ui}
main{width:min(86vw,410px);background:white;border-radius:20px;padding:clamp(16px,4vw,36px);box-shadow:0 12px 40px #13364912}
h1{font-size:24px}b{color:#006e66}input,button{box-sizing:border-box;border:1px solid #9cadb6;border-radius:10px;width:100%;padding:12px;margin:6px 0 14px;font:inherit}
button{color:white;background:#006e66;border:0;font-weight:600;cursor:pointer}button:last-child{background:#edf4f6;color:#163349;margin:0}</style>
<main><b>MAIL MCP</b><h1>${unlink?"Αποσύνδεση Yahoo":"Σύνδεση Yahoo με ChatGPT"}</h1>
<p>${unlink?"Με την επιβεβαίωση διαγράφονται η σύνδεση και ο αποθηκευμένος κωδικός.":"Το ChatGPT θα βλέπει τη διεύθυνση και τους φακέλους σου. Δεν διαθέτει εργαλεία ανάγνωσης, αλλαγής ή αποστολής μηνυμάτων σε αυτή τη σύνδεση."}</p>
<p>Θα ελέγξουμε τη λίστα φακέλων. Ο κωδικός εφαρμογής Yahoo έχει ευρύτερα δικαιώματα στο γραμματοκιβώτιο.${unlink?"":" Θα αποθηκευτεί κρυπτογραφημένος. Η άδεια ισχύει έως 30 ημέρες. Νέα σύνδεση αντικαθιστά την προηγούμενη."}</p>
<form method="post"><input type="hidden" name="check" value="${csrf(c,q,nonce)}">
<label>Διεύθυνση Yahoo<input name="email" type="email" autocomplete="username" required></label>
<label>Κωδικός εφαρμογής Yahoo<input type="password" name="pass" autocomplete="off" maxlength="32" required></label>
<button name="action" value="allow">${unlink?"Διαγραφή σύνδεσης":"Επιτρέπω πρόσβαση στους φακέλους"}</button>
<button name="action" value="deny" formnovalidate>Ακύρωση</button></form></main></html>`);
    }
    if(req.method!=="POST"||req.headers["content-type"]?.split(";")[0]!=="application/x-www-form-urlencoded")return reply(400,{error:"invalid_request"});
    const p=params.parse(req.body);
    if(endpoint==="token"){
      const result=await exchange(c,p);
      return result?reply(200,result):reply(400,{error:"invalid_grant"});
    }
    if(endpoint==="revoke"){
      if(!p.token || (p.client_id && p.client_id!==client))return reply(400,{error:"invalid_request"});
      await revoke(p.token);
      return reply(200,{});
    }
    const nonce=/(?:^|; *)__Host-mail=([\w-]{43})(?:;|$)/.exec(req.headers.cookie??"")?.[1];
    if(!nonce || req.headers.origin!==c.issuer || p.check!==csrf(c,q,nonce))return reply(403,{});
    if(!["allow","deny"].includes(p.action))return reply(400,{});
    if(q.get("manage")==="1"){
      if(p.action==="allow")await connect(c,p.email,p.pass,null);
      return reply(200,{removed:p.action==="allow"});
    }
    const {result,challenge}=authorization(c,q);
    if(p.action==="deny")result.searchParams.set("error","access_denied");
    else result.searchParams.set("code",await connect(c,p.email,p.pass,challenge));
    res.writeHead(303,{"Location":result.href});
    res.end();
  }catch{
    if(endpoint==="authorize" && req.method==="POST"){
      res.writeHead(400,{"Content-Type":"text/plain; charset=utf-8"});
      return res.end("Η σύνδεση δεν ολοκληρώθηκε. Έλεγξε τον κωδικό εφαρμογής Yahoo και δοκίμασε ξανά σε 10 λεπτά.");
    }
    return reply(400,{error:"invalid_request"});
  }
}