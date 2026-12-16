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
  }catch{res.writeHead(503);res.end("Unavailable");}
}
