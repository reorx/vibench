// Command lines go to the device page (monitor.state's busyCommand): what a parameter named like a secret holds stays here.

const NAME = String.raw`[\w-]*(?:token|password|passwd|passphrase|secret|credentials?|key)`;
const VALUE = String.raw`(?:"[^"]*"|'[^']*'|\S+)`;
/** `--token=x`, `-key=x` and `API_KEY=x` before a command that a shell runs. */
const ASSIGNED = new RegExp(`(${NAME}=)${VALUE}`, 'gi');
/** `--token x`: another long option after it means it has no value. */
const FOLLOWED = new RegExp(String.raw`((?<!\S)["']?--?${NAME}\s+)(?!--)${VALUE}`, 'gi');

/** The command line with the values of `--token`, `--password`, `--key` and the like as `***`. */
export function maskSecrets(command: string): string {
  return command.replace(ASSIGNED, '$1***').replace(FOLLOWED, '$1***');
}
