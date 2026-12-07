'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const idFor = (p) => crypto.createHash('sha1').update(p.toLowerCase()).digest('hex').slice(0, 8);

function createProjectStore(file) {
  const read = () => {
    try {
      const l = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(l) ? l : [];
    } catch {
      return [];
    }
  };
  const write = (list) => {
    const tmp = `${file}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
    fs.renameSync(tmp, file);
  };
  return {
    list: read,
    get: (id) => read().find((p) => p.id === id) || null,
    add(dirPath) {
      let isDir = false;
      try { isDir = fs.statSync(dirPath).isDirectory(); } catch { /* falls through */ }
      if (!isDir) throw new Error('not a directory');
      const full = path.resolve(dirPath);
      const id = idFor(full);
      const list = read();
      const existing = list.find((p) => p.id === id);
      if (existing) return existing;
      const project = { id, name: path.basename(full), path: full };
      write([...list, project]);
      return project;
    },
  };
}

module.exports = { createProjectStore };
