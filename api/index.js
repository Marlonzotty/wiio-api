// Vercel entry point: every request is handled by the same router.
import { handle } from '../src/server.js';

export default function handler(req, res) {
  return handle(req, res);
}
