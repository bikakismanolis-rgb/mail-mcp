import type { IncomingMessage, ServerResponse } from "node:http";
import { oauth } from "../src/isolated-http.js";
export const config = { maxDuration: 60 };
export default function handler(req: IncomingMessage,res: ServerResponse){
  return oauth(req,res,"authorize");
}
