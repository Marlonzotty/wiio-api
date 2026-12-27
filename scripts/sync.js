// One-shot sync to stdout: useful for pushing Wiio data somewhere else
// (the Vital Hub panel, a file, a cron job). Read-only.
import { createService } from '../src/server.js';

const service = createService();
const data = await service.sync();
process.stdout.write(JSON.stringify(data, null, 2));
