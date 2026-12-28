export const LANG_BY_EXT = {
  '.c': 'c', '.h': 'c',
  '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp',
  '.py': 'python', '.pyw': 'python',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.tsx': 'typescript',
  '.sh': 'shell', '.bash': 'shell', '.zsh': 'shell',
  '.rs': 'rust', '.go': 'go', '.java': 'java',
  '.v': 'systemverilog', '.sv': 'systemverilog', '.vh': 'systemverilog', '.svh': 'systemverilog',
  '.sql': 'sql', '.r': 'r', '.jl': 'julia', '.lua': 'lua', '.rb': 'ruby',
  '.php': 'php', '.cs': 'csharp', '.swift': 'swift', '.kt': 'kotlin', '.kts': 'kotlin',
  '.scala': 'scala', '.pl': 'perl', '.pm': 'perl', '.ps1': 'powershell', '.tcl': 'tcl',
  '.dart': 'dart', '.fs': 'fsharp', '.fsx': 'fsharp', '.clj': 'clojure', '.cljs': 'clojure',
  '.ex': 'elixir', '.exs': 'elixir', '.pas': 'pascal', '.vb': 'vb',
  '.html': 'html', '.htm': 'html', '.css': 'css', '.scss': 'scss', '.less': 'less',
  '.xml': 'xml', '.ini': 'ini', '.md': 'markdown', '.markdown': 'markdown', '.json': 'json',
  '.ipynb': 'json',
};

export function languageForFileName(name, fallback = 'plaintext') {
  const base = String(name || '').split('/').pop() || '';
  const index = base.lastIndexOf('.');
  const ext = index >= 0 ? base.slice(index).toLowerCase() : '';
  return LANG_BY_EXT[ext] || fallback || 'plaintext';
}
