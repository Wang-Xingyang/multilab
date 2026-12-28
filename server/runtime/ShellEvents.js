/**
 * Shell lifecycle sideband protocol shared by the generated bash rcfile and
 * the local/SSH runtime providers. The shell writes one event per line:
 *
 *   start        a foreground command cycle is about to execute
 *   prompt       the shell is back at an interactive prompt
 *   prompt-text  base64 of the rendered prompt text currently displayed
 *
 * Events are level signals from the shell, not acks for input keystrokes.
 * Prompt events are emitted on every prompt after the initial one (including
 * empty prompts), so the server can always converge back to idle. Prompt text
 * is display metadata only: the server can repaint the prompt after an
 * interactive command without writing anything into the shell PTY.
 */
export const SHELL_EVENT_START = 'start';
export const SHELL_EVENT_PROMPT = 'prompt';
export const SHELL_EVENT_PROMPT_TEXT = 'prompt-text';
const PROMPT_TEXT_PREFIX = `${SHELL_EVENT_PROMPT_TEXT} `;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/** Parse chunked sideband text into ordered lifecycle events. */
export function createShellEventParser(onEvent) {
  if (typeof onEvent !== 'function') {
    throw new TypeError('createShellEventParser: onEvent must be a function');
  }
  let buffer = '';
  let skippingLine = false;
  const emitLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line) return;
    if (line === SHELL_EVENT_START) onEvent({ type: SHELL_EVENT_START });
    else if (line === SHELL_EVENT_PROMPT) onEvent({ type: SHELL_EVENT_PROMPT });
    else if (line.startsWith(PROMPT_TEXT_PREFIX)) {
      const encoded = line.slice(PROMPT_TEXT_PREFIX.length);
      if (!encoded || encoded.length > 4096 || !BASE64_PATTERN.test(encoded)) return;
      const text = Buffer.from(encoded, 'base64').toString('utf8');
      if (text) onEvent({ type: SHELL_EVENT_PROMPT_TEXT, text });
    }
  };
  return {
    push(chunk) {
      if (chunk === null || chunk === undefined) return;
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (skippingLine) {
        const newline = text.indexOf('\n');
        if (newline === -1) return;
        skippingLine = false;
        buffer = text.slice(newline + 1);
      } else {
        buffer += text;
      }
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        emitLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
      // Bound an unterminated line: drop it through its newline instead of
      // letting it grow, and keep later complete event lines intact.
      if (buffer.length > 4096) {
        buffer = '';
        skippingLine = true;
      }
    },
    reset() {
      buffer = '';
      skippingLine = false;
    },
  };
}
