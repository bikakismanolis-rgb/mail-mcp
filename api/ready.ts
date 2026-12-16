import type { IncomingMessage,ServerResponse } from "node:http";
import { config as settings,run } from "../src/isolated.js";
export default async function ready(req:IncomingMessage,res:ServerResponse){
  res.setHeader("Cache-Control","no-store");
  if(process.env.VERCEL_ENV!=="preview"||process.env.CLOUD_PROVIDER!=="isolated"||req.method!=="GET"){
    res.writeHead(404);res.end();return;
  }
  try{
    settings();
    await run("read",{hash:"unmatchable"});
    res.writeHead(200);res.end("Ready");
  }catch(error){
    const e=error as {code?:string;message?:string};
    const safe=["28P01","42501","3D000","42883","08006","53300","XX000","ECONNREFUSED","ENOTFOUND",
      "ETIMEDOUT","CONNECT_TIMEOUT","ERR_TLS_CERT_ALTNAME_INVALID","UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "UNABLE_TO_GET_ISSUER_CERT_LOCALLY","SELF_SIGNED_CERT_IN_CHAIN","CERT_HAS_EXPIRED"];
    const reason=e?.message==="Database unavailable"?"configuration":
      safe.includes(e?.code??"")?e.code:"unavailable";
    res.writeHead(503);res.end(reason);
  }
}
