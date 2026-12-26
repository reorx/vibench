// A root test command in the current directory instead of this checkout, for scripts/test/remote-test.test.ts.
// A closed test machine is asked again every 100 ms, not every minute.
import { start } from '../../test-run.ts';

const [command, ...extra] = process.argv.slice(2);
process.exitCode = await start(command, extra, { root: process.cwd(), lockDir: null, pollMs: 100 });
