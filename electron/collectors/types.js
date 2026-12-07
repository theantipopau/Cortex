'use strict';

/**
 * @typedef {'ok' | 'degraded' | 'no-data'} Health
 */

/**
 * @typedef {Object} Snapshot
 * @property {string} source
 * @property {Health} health
 * @property {number} at
 * @property {unknown} data
 */

/**
 * @typedef {Object} Collector
 * @property {string} id
 * @property {(emit: (s: Snapshot) => void) => Promise<() => void>} start
 */

module.exports = {};
