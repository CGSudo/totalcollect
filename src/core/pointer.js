const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function pointerHtml(targetRelPath, { binPath = [] } = {}) {
  const location = escapeHtml(binPath.join(' - ') || 'Root');
  const href = './' + targetRelPath.split('/').map(encodeURIComponent).join('/');
  return '<!doctype html>\n<html lang="en"><meta charset="utf-8"><title>Collected media</title>\n'
    + '<p>This file lives in ' + location + '.</p>\n'
    + '<p><a href="' + escapeHtml(href) + '">Open collected file</a></p>\n</html>\n';
}
