import { handleJoinProSync } from './handler.ts';

Deno.serve((req) => handleJoinProSync(req, (name) => Deno.env.get(name)));
