/** Only peers that sent downloadFailed understand the suffix. */
export function versionMismatchReason(version: number, allowed = false): string {
  return `server speaks protocol version ${version}${allowed ? '; claude_proxy allowed' : ''}`;
}

export function parseVersionMismatch(reason: string) {
  const match = /^server speaks protocol version ([1-9][0-9]*)(; claude_proxy allowed)?$/.exec(reason);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return undefined;
  return { version: Number(match[1]), allowed: !!match[2] };
}
