export function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function shellJoin(cmdArray) {
  return (cmdArray || []).map((arg) => {
    const text = String(arg);
    if (/^[A-Za-z0-9_./:=@%+-]+$/.test(text)) return text;
    return shQuote(text);
  }).join(' ');
}
