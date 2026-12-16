import { readFileSync, writeFileSync } from 'node:fs';

// Track the element stack so inherited and dependency versions are never candidates.
// Keep source offsets to avoid reformatting the POM.
export function projectVersion(xml) {
  const stack = [];
  let result;
  for (const token of xml.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<([^>]+)>/g)) {
    const tag = token[1];
    if (!tag) continue;
    if (tag.startsWith('/')) {
      if (stack.pop() !== tag.slice(1).trim()) throw new Error('Malformed POM');
    } else if (!tag.endsWith('/')) {
      stack.push(tag.split(/\s/)[0]);
      if (stack.join('/') !== 'project/version') continue;
      const start = token.index + token[0].length;
      const match = xml.slice(start).match(/^(\s*)([^<\s]+)\s*<\/version>/);
      if (!match || result) throw new Error('Invalid project version');
      result = { value: match[2], offset: start + match[1].length };
    }
  }
  if (!result || stack.length) throw new Error('Missing project version or invalid POM');
  return result;
}

export function getCurrentVersion(path) {
  return projectVersion(readFileSync(path, 'utf8')).value;
}

export function updatePomVersion(path, oldVersion, newVersion) {
  const xml = readFileSync(path, 'utf8');
  const { value, offset } = projectVersion(xml);
  if (value !== oldVersion || value === newVersion) throw new Error('Unexpected project version');
  writeFileSync(path, xml.slice(0, offset) + newVersion + xml.slice(offset + value.length));
  if (getCurrentVersion(path) !== newVersion) throw new Error('Failed to update project version');
}
