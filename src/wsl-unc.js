// On Windows the Electron process runs on the host while the shell, the
// documents, the stores and the user's home are WSL's, so every fs call from
// main and every file the viewers load crosses that boundary. A file inside the
// distro is \\wsl.localhost\<distro>\home\... there. One on a Windows drive, which
// WSL mounts at /mnt/<letter>, goes by its own name, C:\...: Windows refuses it
// through \\wsl.localhost.

const DRIVE = /^\/mnt\/([a-z])(?=\/|$)/i;

// A POSIX path of WSL's, as the path Windows opens it by.
function windowsFromPosix(posixPath, distro) {
  const posix = String(posixPath || '');
  const drive = DRIVE.exec(posix);
  const rest = posix.slice(drive ? drive[0].length : 0).replace(/\//g, '\\');
  return drive ? `${drive[1].toUpperCase()}:${rest || '\\'}` : `\\\\wsl.localhost\\${distro}${rest}`;
}

// The file:// URL of an absolute POSIX path, its segments encoded already.
// `root`: file://wsl.localhost/<distro> on Windows, plain file:// elsewhere.
function fileUrl(root, encodedPath) {
  const drive = root === 'file://' ? null : DRIVE.exec(encodedPath);
  return drive ? `file:///${drive[1].toUpperCase()}:${encodedPath.slice(drive[0].length)}` : `${root}${encodedPath}`;
}

// And back: the path in WSL of such a URL of Windows', or null for any other.
function posixFromFileUrl(url) {
  const [, inside, letter, onDrive] = /^file:\/\/(?:wsl(?:\.localhost|\$)\/[^/]+(\/.*)|\/([a-z]):(\/.*))$/i.exec(String(url || '')) || [];
  if (inside) return decodeURIComponent(inside);
  return letter ? `/mnt/${letter.toLowerCase()}${decodeURIComponent(onDrive)}` : null;
}

module.exports = { fileUrl, posixFromFileUrl, windowsFromPosix };
