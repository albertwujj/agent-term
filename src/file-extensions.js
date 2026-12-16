// Every extension the terminal knows as a file's. The symbol matchers leave a
// name ending in one alone (renderer.js), and a path a CLI wraps across rows
// is joined once its last row ends in one (viewer-history.js).
const FILE_EXTENSION_NAMES = [
  'js', 'ts', 'jsx', 'tsx', 'mjs', 'cjs', 'py', 'pyc', 'pyi', 'rb', 'rs', 'go',
  'java', 'class', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'swift', 'kt', 'scala',
  'php', 'pl', 'sh', 'bash', 'zsh', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini',
  'cfg', 'md', 'txt', 'rst', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  'sql', 'r', 'd', 'f', 'f90', 'm', 'mm', 'lua', 'tcl', 'v', 'sv', 'vhd',
  'vhdl', 'zig', 'nim', 'cr', 'ex', 'exs', 'erl', 'hrl', 'hs', 'ml', 'mli',
  'fs', 'fsi', 'clj', 'cljs', 'elm', 'dart', 'jl', 'groovy', 'gradle', 'cmake',
  'coffee', 'vue', 'svelte', 'astro', 'wasm', 'proto', 'csv', 'tsv', 'env',
  'conf', 'graphql', 'gql', 'avro', 'parquet', 'pdf', 'doc', 'docx', 'xls',
  'xlsx', 'ppt', 'pptx', 'rtf', 'tex', 'epub', 'png', 'jpg', 'jpeg', 'gif',
  'svg', 'ico', 'webp', 'bmp', 'tiff', 'tif', 'mp3', 'mp4', 'wav', 'avi', 'mov',
  'mkv', 'flac', 'ogg', 'webm', 'zip', 'tar', 'gz', 'bz2', 'xz', 'rar', '7z',
  'tgz', 'zst', 'so', 'dll', 'dylib', 'a', 'o', 'obj', 'lib', 'exe', 'bin',
  'dmg', 'iso', 'deb', 'rpm', 'msi', 'whl', 'egg', 'gem', 'jar', 'war', 'pdb',
  'map', 'log', 'lock', 'bak', 'tmp', 'old', 'orig',
];

module.exports = { FILE_EXTENSION_NAMES };
