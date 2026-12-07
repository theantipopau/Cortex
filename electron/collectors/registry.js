'use strict';

/**
 * @typedef {import('./types.js').Collector} Collector
 * @typedef {import('./types.js').Snapshot} Snapshot
 */

/**
 * @param {Collector[]} collectors
 * @param {(s: Snapshot) => void} emit
 * @returns {{ startAll: () => Promise<void>, stopAll: () => void }}
 */
function createRegistry(collectors, emit) {
  const stops = [];

  async function startOne(collector) {
    try {
      const stop = await collector.start(emit);
      stops.push(stop);
    } catch (err) {
      emit({
        source: collector.id,
        health: 'no-data',
        at: Date.now(),
        data: { error: err && err.message ? String(err.message) : String(err) },
      });
    }
  }

  return {
    async startAll() {
      await Promise.all(collectors.map(startOne));
    },
    stopAll() {
      while (stops.length) {
        const stop = stops.pop();
        try {
          stop();
        } catch {
          // one failing stop must not prevent the others from running
        }
      }
    },
  };
}

module.exports = { createRegistry };
