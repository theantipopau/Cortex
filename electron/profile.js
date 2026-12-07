'use strict';
const { DEFAULT_USER_NAME } = require('./workers');

const MAX_NAME = 50;

function validName(value) {
  const raw = String(value == null ? '' : value);
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name || name.length > MAX_NAME) return null;
  return name;
}

/** Persisted display name used in the Cortex prompt. New installs start neutral. */
function createUserProfile({ store }) {
  let current = validName((store.get() || {}).userName) || DEFAULT_USER_NAME;
  const info = () => ({ userName: current });
  return {
    info,
    name: () => current,
    setUserName(value) {
      const name = validName(value);
      if (!name) throw new Error(`Name must be 1-${MAX_NAME} characters`);
      store.set({ ...(store.get() || {}), userName: name });
      current = name;
      return info();
    },
  };
}

module.exports = { createUserProfile, validName, MAX_NAME, DEFAULT_USER_NAME };