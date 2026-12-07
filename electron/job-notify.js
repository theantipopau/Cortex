'use strict';
const FINAL = new Set(['done', 'no_changes', 'no_output', 'error', 'timeout', 'cancelled']);

// Returns a runner.onUpdate listener that shows one OS notification per job when it reaches a final state.
function createJobNotifier({ Notification, labelOf = (id) => id, onClick = () => {} }) {
  const seen = new Set();
  return (job) => {
    if (!FINAL.has(job.state) || seen.has(job.id)) return;
    seen.add(job.id);
    try {
      if (!Notification || !Notification.isSupported()) return;
      const n = new Notification({ title: `${labelOf(job.worker)} job ${job.state}`, body: String(job.task).slice(0, 80), icon: require('node:path').join(__dirname, 'assets', 'cortex.ico') });
      n.on('click', () => onClick(job.id));
      n.show();
    } catch { /* notifications are best effort */ }
  };
}

module.exports = { createJobNotifier };
