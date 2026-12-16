import type { IncomingMessage, ServerResponse } from "node:http";
import { handleMcp } from "../src/http.js";

export const config = { maxDuration: 120 };

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (["supabase","isolated"].includes(process.env.CLOUD_PROVIDER ?? "")) {
    res.writeHead(404);
    return res.end();
  }
  return handleMcp(req, res);
}
