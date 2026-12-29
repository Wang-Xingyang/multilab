import path from 'path';
import { shQuote } from '../util/shell.js';

// sshd passes the whole command as one argv entry, which Linux caps at
// 128 KiB. Larger scripts keep the separate SFTP upload.
export const SSH_INLINE_SCRIPT_MAX_BYTES = 48 * 1024;

/**
 * Shell prefix that writes `script` to `dest` before the command that runs
 * it, so deploying and starting a script share one SSH exec channel.
 * The prefix ends with ` && ` so a failed write never runs a stale script.
 */
export function inlineScriptPrefix(script, dest) {
  const encoded = Buffer.from(String(script ?? ''), 'utf8').toString('base64');
  const target = shQuote(dest);
  const dir = path.posix.dirname(dest);
  const steps = [
    ...(dir === '/tmp' ? [] : [`mkdir -p ${shQuote(dir)}`]),
    `printf %s '${encoded}' | base64 -d > ${target}`,
    `chmod 755 ${target}`,
  ];
  return `${steps.join(' && ')} && `;
}
