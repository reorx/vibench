// Runs fs.replace in a process of its own, for fs-replace.test.ts: with a limit on the size of the files it may write.
// Prints what it failed with.
//
//   bun test/support/fs-replace-command.ts '<payload as JSON>'
import { fsReplace } from '../../src/commands/fs.ts';

try {
  fsReplace(JSON.parse(process.argv[2]!));
  console.log('replaced');
} catch (error) {
  console.log((error as Error).message);
}
